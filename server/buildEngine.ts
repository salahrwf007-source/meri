import AdmZip from 'adm-zip';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AndroidPlatformConfig,
  ApplePlatformConfig,
  BuildDiagnostic,
  BuildExecutionOptions,
  BuildLogEntry,
  BuildMode,
  BuildRecord,
  BuildStatus,
  PlatformId,
  WindowsPlatformConfig,
} from '../src/shared/types.ts';
import { analyzeBuildLogsForDiagnostics } from './diagnostics.ts';
import {
  getBuildById,
  getDefaultDirectories,
  getProjectById,
  getProjectConfig,
  getSettings,
  insertArtifact,
  insertBuild,
  listBuilds,
  updateBuildProgress,
} from './db.ts';
import {
  createBuildPlan,
  getDefaultPlatformConfig,
  prepareAndroidFilesWithReport,
  prepareAppleFiles,
  prepareWindowsFiles,
} from './platformAdapters.ts';
import { resolveEffectiveAndroidToolchain } from './dependencyManager.ts';
import {
  cleanManagedBuildWorkspace,
  resolveGoogleServicesJson,
  syncManagedBuildWorkspace,
} from './projectManager.ts';
import {
  maskSensitiveOutput,
  resolveConfinedPath,
  resolveCrossPlatformCommand,
  sanitizeSlug,
  validateSpawnExecutable,
} from './security.ts';

export const buildEvents = new EventEmitter();
buildEvents.setMaxListeners(50);

interface ActiveBuildHandle {
  child: ChildProcess | null;
  cancelled: boolean;
}

const activeBuilds = new Map<string, ActiveBuildHandle>();

function emitBuildUpdate(buildId: string, payload: Record<string, unknown>): void {
  buildEvents.emit(`build:${buildId}`, payload);
  buildEvents.emit('build:any', { buildId, ...payload });
}

function appendLogLine(logPath: string, entry: BuildLogEntry, secrets: string[] = []): void {
  const safeMsg = maskSensitiveOutput(entry.message, secrets);
  const serialized = JSON.stringify({ ...entry, message: safeMsg }) + '\n';
  fs.appendFileSync(logPath, serialized, 'utf8');
  emitBuildUpdate(path.basename(logPath, '.jsonl'), {
    type: 'log',
    entry: { ...entry, message: safeMsg },
  });
}

function runSpawnedCommand(
  buildId: string,
  logPath: string,
  stage: BuildStatus,
  executable: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  secrets: string[]
): Promise<{ exitCode: number; combinedOutput: string }> {
  return new Promise((resolve, reject) => {
    const validatedExe = validateSpawnExecutable(executable);
    const resolvedCmd = resolveCrossPlatformCommand(validatedExe, args);
    const handle = activeBuilds.get(buildId);
    if (handle?.cancelled) {
      reject(new Error('Build cancelled by user.'));
      return;
    }

    appendLogLine(
      logPath,
      {
        timestamp: new Date().toISOString(),
        stream: 'system',
        stage,
        message: `> ${validatedExe} ${args.join(' ')} (cwd: ${cwd})`,
      },
      secrets
    );

    const child = spawn(resolvedCmd.command, resolvedCmd.args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
    });

    if (handle) {
      handle.child = child;
    }

    let stdoutRemainder = '';
    let stderrRemainder = '';
    let combinedOutput = '';
    const appendOutputTail = (text: string) => {
      combinedOutput += text + '\n';
      if (combinedOutput.length > 65536) {
        combinedOutput = combinedOutput.slice(-49152);
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutRemainder += chunk.toString('utf8');
      const lines = stdoutRemainder.split(/\r?\n/);
      stdoutRemainder = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim().length > 0) {
          appendOutputTail(line);
          appendLogLine(
            logPath,
            { timestamp: new Date().toISOString(), stream: 'stdout', stage, message: line },
            secrets
          );
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrRemainder += chunk.toString('utf8');
      const lines = stderrRemainder.split(/\r?\n/);
      stderrRemainder = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim().length > 0) {
          appendOutputTail(line);
          appendLogLine(
            logPath,
            { timestamp: new Date().toISOString(), stream: 'stderr', stage, message: line },
            secrets
          );
        }
      }
    });

    child.on('error', (err) => {
      if (handle) handle.child = null;
      reject(err);
    });

    child.on('close', (code) => {
      if (stdoutRemainder.trim().length > 0) {
        appendOutputTail(stdoutRemainder);
        appendLogLine(
          logPath,
          { timestamp: new Date().toISOString(), stream: 'stdout', stage, message: stdoutRemainder },
          secrets
        );
      }
      if (stderrRemainder.trim().length > 0) {
        appendOutputTail(stderrRemainder);
        appendLogLine(
          logPath,
          { timestamp: new Date().toISOString(), stream: 'stderr', stage, message: stderrRemainder },
          secrets
        );
      }
      if (handle) handle.child = null;
      resolve({ exitCode: code ?? 1, combinedOutput });
    });
  });
}

async function createBundleZip(
  sourceDirs: string[],
  extraFiles: string[],
  destZipPath: string
): Promise<number> {
  fs.mkdirSync(path.dirname(destZipPath), { recursive: true });
  const zip = new AdmZip();
  for (const dir of sourceDirs) {
    if (fs.existsSync(dir)) {
      zip.addLocalFolder(dir, path.basename(dir));
    }
  }
  for (const file of extraFiles) {
    if (fs.existsSync(file)) {
      zip.addLocalFile(file);
    }
  }
  zip.writeZip(destZipPath);
  return fs.statSync(destZipPath).size;
}

function collectFilesByExtension(dirPath: string, extWithDot: string, maxDepth = 4): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const results: string[] = [];
  function walk(curr: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(extWithDot)) {
        results.push(full);
      }
    }
  }
  walk(dirPath, 0);
  return results;
}

function getAndroidVariantOutputDir(
  projectPath: string,
  variant: AndroidPlatformConfig['buildVariant']
): { primaryDir: string; fallbackDir: string; ext: 'apk' | 'aab' } {
  if (variant === 'aab-release') {
    return {
      primaryDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle', 'release'),
      fallbackDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'bundle'),
      ext: 'aab',
    };
  }
  if (variant === 'apk-release') {
    return {
      primaryDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'apk', 'release'),
      fallbackDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'apk'),
      ext: 'apk',
    };
  }
  return {
    primaryDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'apk', 'debug'),
    fallbackDir: path.join(projectPath, 'android', 'app', 'build', 'outputs', 'apk'),
    ext: 'apk',
  };
}

function findGeneratedNativeArtifacts(
  projectPath: string,
  platform: PlatformId,
  androidVariant: AndroidPlatformConfig['buildVariant'] = 'apk-debug'
): Array<{ filePath: string; fileType: 'apk' | 'aab' | 'exe' }> {
  const found: Array<{ filePath: string; fileType: 'apk' | 'aab' | 'exe' }> = [];
  if (platform === 'windows') {
    const outDir = path.join(projectPath, 'meri-output', 'windows');
    if (fs.existsSync(outDir)) {
      const files = fs.readdirSync(outDir);
      for (const file of files) {
        if (file.toLowerCase().endsWith('.exe')) {
          found.push({ filePath: path.join(outDir, file), fileType: 'exe' });
        }
      }
    }
  } else if (platform === 'android') {
    const target = getAndroidVariantOutputDir(projectPath, androidVariant);
    let matched = collectFilesByExtension(target.primaryDir, `.${target.ext}`);
    if (matched.length === 0) {
      matched = collectFilesByExtension(target.fallbackDir, `.${target.ext}`);
    }
    if (target.ext === 'apk') {
      const aligned = matched.filter((f) => !path.basename(f).toLowerCase().includes('-unaligned.apk'));
      if (aligned.length > 0) {
        matched = aligned;
      }
    }
    for (const filePath of matched) {
      found.push({ filePath, fileType: target.ext });
    }
  }
  return found;
}

export function startBuildJob(params: {
  projectId: string;
  platform: PlatformId;
  buildMode: BuildMode;
  confirmedScripts: boolean;
  runtimeSecrets?: string[];
  options?: BuildExecutionOptions;
}): BuildRecord {
  const project = getProjectById(params.projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  if (!fs.existsSync(project.sourcePath)) {
    throw new Error(`Project directory missing on disk: ${project.sourcePath}`);
  }

  const settings = getSettings();
  const savedCfg = getProjectConfig(project.id, params.platform);
  const config = savedCfg?.config ?? getDefaultPlatformConfig(project, params.platform);
  const plan = createBuildPlan(project, params.platform, params.buildMode, config, params.options);

  if (
    settings.confirmLifecycleScripts &&
    plan.commands.some((c) => c.isLifecycleScript) &&
    !params.confirmedScripts
  ) {
    throw new Error('User confirmation is required before running project build/npm lifecycle scripts.');
  }

  if ((params.buildMode === 'full-native' || params.buildMode === 'prebuilt-native') && !plan.canExecuteOnCurrentHost) {
    throw new Error(plan.blockerReason || 'Target platform cannot be built natively on this host OS.');
  }

  const dirs = getDefaultDirectories();
  const buildId = crypto.randomUUID();
  const logPath = resolveConfinedPath(dirs.logsDir, `${buildId}.jsonl`);
  fs.writeFileSync(logPath, '', 'utf8');

  const version =
    params.platform === 'android'
      ? (config as AndroidPlatformConfig).versionName
      : (config as WindowsPlatformConfig | ApplePlatformConfig).version;

  const startedAt = new Date().toISOString();
  const record: BuildRecord = {
    id: buildId,
    projectId: project.id,
    projectName: project.name,
    platform: params.platform,
    buildMode: params.buildMode,
    version,
    status: 'Queued',
    stageProgress: 0,
    startedAt,
    finishedAt: null,
    durationMs: null,
    logPath,
    artifactPath: null,
    errorSummary: null,
    optionsJson: params.options ? JSON.stringify(params.options) : null,
  };

  insertBuild(record);
  activeBuilds.set(buildId, { child: null, cancelled: false });

  // Execute asynchronously so API/IPC returns immediately while Build Monitor streams real progress
  void executeBuildPipeline(
    record,
    project,
    config,
    plan,
    params.runtimeSecrets ?? []
  );

  return record;
}

export function cleanAndRetryBuildJob(
  buildId: string,
  confirmedScripts: boolean,
  runtimeSecrets?: string[]
): { cleanedWorkspace: string; removed: string[]; build: BuildRecord } {
  const previous = getBuildById(buildId);
  if (!previous) {
    throw new Error('Original build record was not found.');
  }
  const project = getProjectById(previous.projectId);
  if (!project) {
    throw new Error('Project associated with this build no longer exists.');
  }

  const settings = getSettings();
  let parsedOptions: BuildExecutionOptions | undefined;
  if (previous.optionsJson) {
    try {
      parsedOptions = JSON.parse(previous.optionsJson) as BuildExecutionOptions;
    } catch {
      parsedOptions = undefined;
    }
  }

  const { workspacePath, removed } = cleanManagedBuildWorkspace(
    project,
    previous.buildMode as BuildMode,
    settings
  );

  const build = startBuildJob({
    projectId: project.id,
    platform: previous.platform,
    buildMode: (previous.buildMode as BuildMode) || 'full-native',
    confirmedScripts,
    runtimeSecrets,
    options: parsedOptions,
  });

  appendLogLine(
    build.logPath,
    {
      timestamp: new Date().toISOString(),
      stream: 'system',
      stage: 'Preparing',
      message: `Cleaned temporary build workspace (${workspacePath}): removed ${
        removed.length > 0 ? removed.map((r) => path.basename(r)).join(', ') : 'no stale lock/node_modules found'
      }.`,
    },
    runtimeSecrets ?? []
  );

  return { cleanedWorkspace: workspacePath, removed, build };
}

async function executeBuildPipeline(
  record: BuildRecord,
  project: NonNullable<ReturnType<typeof getProjectById>>,
  config: AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig,
  plan: ReturnType<typeof createBuildPlan>,
  secrets: string[]
): Promise<void> {
  const buildId = record.id;
  const startMs = Date.now();
  const settings = getSettings();
  const dirs = getDefaultDirectories();
  const outputDir = settings.outputDir || dirs.outputDir;
  const cacheDir = settings.cacheDir || dirs.cacheDir;
  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const setStage = (status: BuildStatus, progress: number, msg?: string) => {
    updateBuildProgress(buildId, status, progress);
    emitBuildUpdate(buildId, { type: 'status', status, stageProgress: progress });
    if (msg) {
      appendLogLine(
        record.logPath,
        { timestamp: new Date().toISOString(), stream: 'system', stage: status, message: msg },
        secrets
      );
    }
  };

  const loggedInjectedPermissions = new Set<string>();
  const loggedRemovedPermissions = new Set<string>();
  const loggedNotificationSounds = new Set<string>();
  let loggedManifestPermissionsSummary = false;
  let loggedBackButtonStatus = false;
  let loggedFirebaseNativeApplied = false;
  let loggedVibrationStatus = false;

  const runPrepareAndroid = (stageForLog: BuildStatus) => {
    const report = prepareAndroidFilesWithReport(
      project,
      config as AndroidPlatformConfig,
      workspacePathForAndroidRef.current
    );
    const newlyInjected = report.injectedPermissions.filter(
      (perm) => !loggedInjectedPermissions.has(perm)
    );
    if (newlyInjected.length > 0) {
      for (const perm of newlyInjected) {
        loggedInjectedPermissions.add(perm);
      }
      loggedManifestPermissionsSummary = true;
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: stageForLog,
          message: `[Permissions] Added ${newlyInjected.length} permission(s) to AndroidManifest.xml: ${newlyInjected.join(', ')}`,
        },
        secrets
      );
    } else if (
      report.manifestExists &&
      !loggedManifestPermissionsSummary &&
      report.configuredPermissions.length > 0
    ) {
      loggedManifestPermissionsSummary = true;
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: stageForLog,
          message: `[Permissions] Verified AndroidManifest.xml already contains selected permission(s): ${report.configuredPermissions.join(', ')}`,
        },
        secrets
      );
    }

    const newlyRemoved = report.removedPermissions.filter(
      (perm) => !loggedRemovedPermissions.has(perm)
    );
    if (newlyRemoved.length > 0) {
      for (const perm of newlyRemoved) {
        loggedRemovedPermissions.add(perm);
      }
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: stageForLog,
          message: `[Permissions] Removed unchecked permission(s) from AndroidManifest.xml: ${newlyRemoved.join(', ')}`,
        },
        secrets
      );
    }

    if (report.firebaseApplied && !loggedFirebaseNativeApplied) {
      loggedFirebaseNativeApplied = true;
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: stageForLog,
          message: `[Firebase] Injected google-services.json into android/app/google-services.json and activated com.google.gms.google-services Gradle plugin.`,
        },
        secrets
      );
    }

    const unloggedSounds = report.copiedNotificationSounds.filter(
      (sound) => !loggedNotificationSounds.has(`${sound.sourceRelPath}->${sound.targetFileName}`)
    );
    if (unloggedSounds.length > 0) {
      for (const sound of unloggedSounds) {
        loggedNotificationSounds.add(`${sound.sourceRelPath}->${sound.targetFileName}`);
      }
      const formattedList = unloggedSounds
        .map((s) => `${s.sourceRelPath} -> ${s.targetFileName}`)
        .join(', ');
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: stageForLog,
          message: `[Notification Sounds] Copied ${unloggedSounds.length} audio file(s) to android/app/src/main/res/raw/: ${formattedList}`,
        },
        secrets
      );
    }

    if (report.backButtonHandlerStatus !== 'not-applicable') {
      const activityName = report.mainActivityPath
        ? path.basename(report.mainActivityPath)
        : 'MainActivity';
      if (report.backButtonHandlerStatus === 'injected') {
        loggedBackButtonStatus = true;
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: stageForLog,
            message: `[Back Button] Configured Android hardware back button handler in ${activityName} (closes open modals/menus, navigates WebView history, minimizes/exits on root).`,
          },
          secrets
        );
      } else if (!loggedBackButtonStatus && report.backButtonHandlerStatus === 'already-configured') {
        loggedBackButtonStatus = true;
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: stageForLog,
            message: `[Back Button] Verified Android hardware back button handler in ${activityName}.`,
          },
          secrets
        );
      } else if (!loggedBackButtonStatus && report.backButtonHandlerStatus === 'preserved-custom') {
        loggedBackButtonStatus = true;
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: stageForLog,
            message: `[Back Button] Preserved existing custom back-press handler in ${activityName}.`,
          },
          secrets
        );
      }
    }

    if (
      report.vibrationDetected &&
      (!loggedVibrationStatus || report.vibrationBridgeStatus === 'injected' || report.vibrationShimInjected)
    ) {
      if (
        !loggedVibrationStatus ||
        report.vibrationBridgeStatus === 'injected'
      ) {
        loggedVibrationStatus = true;
        const activityName = report.mainActivityPath
          ? path.basename(report.mainActivityPath)
          : 'MainActivity';
        const reasonSummary =
          report.vibrationReasons.length > 0 ? report.vibrationReasons.join(', ') : 'vibration API';
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: stageForLog,
            message: `[Vibration] Auto-detected ${reasonSummary}; enabled android.permission.VIBRATE and native Vibrator bridge in ${activityName} (${report.vibrationBridgeStatus}) automatically.`,
          },
          secrets
        );
      }
    }

    return report;
  };
  const workspacePathForAndroidRef = { current: '' };

  try {
    setStage('Preparing', 10, `Starting local build for "${project.name}" (${record.platform} · ${record.buildMode})`);

    const webDirName =
      record.platform === 'android'
        ? (config as AndroidPlatformConfig).webDir
        : record.platform === 'windows'
          ? (config as WindowsPlatformConfig).webDir
          : project.techInfo.detectedWebDir;

    const { workspacePath, isIsolated } = syncManagedBuildWorkspace(
      project,
      record.buildMode as BuildMode,
      webDirName,
      settings
    );
    workspacePathForAndroidRef.current = workspacePath;
    if (isIsolated) {
      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: 'Preparing',
          message: `Using isolated studio build workspace: ${workspacePath} (user source folder stays untouched).`,
        },
        secrets
      );
    }

    // Configure local offline cache & resolved SDK environment variables
    const toolchain = resolveEffectiveAndroidToolchain(settings);
    const npmCache = path.join(cacheDir, 'npm');
    const gradleCache = path.join(cacheDir, 'gradle');
    const electronCache = path.join(cacheDir, 'electron');
    for (const c of [npmCache, gradleCache, electronCache]) {
      fs.mkdirSync(c, { recursive: true });
    }

    const extraPathBins: string[] = [];
    if (toolchain.javaHome) extraPathBins.push(path.join(toolchain.javaHome, 'bin'));
    if (toolchain.androidHome) {
      extraPathBins.push(path.join(toolchain.androidHome, 'platform-tools'));
      extraPathBins.push(path.join(toolchain.androidHome, 'cmdline-tools', 'latest', 'bin'));
    }
    if (toolchain.gradleHome) extraPathBins.push(path.join(toolchain.gradleHome, 'bin'));

    const existingPath = process.env.PATH || process.env.Path || '';
    const mergedPath =
      extraPathBins.length > 0
        ? `${extraPathBins.join(path.delimiter)}${existingPath ? path.delimiter + existingPath : ''}`
        : existingPath;

    const buildEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(mergedPath ? { PATH: mergedPath, Path: mergedPath } : {}),
      CAPACITOR_TELEMETRY: 'off',
      ...(settings.offlineCacheEnabled
        ? {
            npm_config_cache: npmCache,
            GRADLE_USER_HOME: gradleCache,
            ELECTRON_CACHE: electronCache,
          }
        : {}),
      ...(toolchain.javaHome ? { JAVA_HOME: toolchain.javaHome } : {}),
      ...(toolchain.androidHome
        ? { ANDROID_HOME: toolchain.androidHome, ANDROID_SDK_ROOT: toolchain.androidHome }
        : {}),
      ...(toolchain.gradleHome ? { GRADLE_HOME: toolchain.gradleHome } : {}),
    };

    const isNativeBuild =
      record.buildMode === 'full-native' || record.buildMode === 'prebuilt-native';

    if (record.platform === 'android' && isNativeBuild) {
      const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';
      const hasValidJava = Boolean(
        toolchain.javaHome && fs.existsSync(path.join(toolchain.javaHome, 'bin', javaExe))
      );
      const hasValidAndroidSdk = Boolean(
        toolchain.androidHome &&
          fs.existsSync(toolchain.androidHome) &&
          fs.existsSync(path.join(toolchain.androidHome, 'platforms'))
      );

      appendLogLine(
        record.logPath,
        {
          timestamp: new Date().toISOString(),
          stream: 'system',
          stage: 'Preparing',
          message: `Android SDK Toolchain — JAVA_HOME=${toolchain.javaHome || '(not set)'} | ANDROID_HOME=${toolchain.androidHome || '(not set)'}`,
        },
        secrets
      );

      if (!hasValidJava) {
        throw new Error(
          'Java JDK (17 or 21) was not found. Configure JAVA_HOME in Settings (pointing to your JDK root folder, e.g. C:\\Program Files\\Eclipse Adoptium\\jdk-17...) before building an Android APK.'
        );
      }
      if (!hasValidAndroidSdk) {
        throw new Error(
          'Android SDK (with platforms folder) was not found. Configure ANDROID_HOME in Settings (e.g. C:\\Users\\<User>\\AppData\\Local\\Android\\Sdk) before building an Android APK.'
        );
      }

      const androidCfg = config as AndroidPlatformConfig;
      if (androidCfg.enableFirebase) {
        const gs = resolveGoogleServicesJson(project, androidCfg.googleServicesPath, workspacePath);
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: gs.found ? 'system' : 'stderr',
            stage: 'Preparing',
            message: gs.found
              ? `[Firebase] Enabled — ${gs.message} (will be copied to android/app/google-services.json with com.google.gms.google-services plugin).`
              : `[Warning] Firebase / Push Notifications is enabled, but google-services.json was not found! Proceeding with standard Android build without Google Services plugin.`,
          },
          secrets
        );
        if (
          gs.found &&
          gs.packageNames &&
          gs.packageNames.length > 0 &&
          !gs.packageNames.includes(androidCfg.appId.trim())
        ) {
          appendLogLine(
            record.logPath,
            {
              timestamp: new Date().toISOString(),
              stream: 'stderr',
              stage: 'Preparing',
              message: `[Warning] Package ID mismatch: App ID "${androidCfg.appId}" does not match package_name in google-services.json (${gs.packageNames.join(', ')}). Gradle processGoogleServices may fail unless they match.`,
            },
            secrets
          );
        }
      } else {
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: 'Preparing',
            message: '[Firebase] Disabled (standard Android build without google-services.json).',
          },
          secrets
        );
      }
    }

    // Execute planned local commands
    const totalCmds = Math.max(plan.commands.length, 1);
    for (let i = 0; i < plan.commands.length; i += 1) {
      const handle = activeBuilds.get(buildId);
      if (handle?.cancelled) {
        throw new Error('Build cancelled by user.');
      }

      const cmd = plan.commands[i];
      const baseProgress = 15 + Math.round((i / totalCmds) * 55);

      const isCapCmd = cmd.args.includes('cap');
      const isCapInit = isCapCmd && cmd.args.includes('init');
      const isCapAddAndroid = isCapCmd && cmd.args.includes('add') && cmd.args.includes('android');

      // Dynamic guards inside managed workspace to prevent duplicate init/add crashes after workspace sync
      if (isCapInit && record.platform === 'android') {
        const capAlreadyPresent =
          fs.existsSync(path.join(workspacePath, 'capacitor.config.json')) ||
          (record.buildMode !== 'prebuilt-native' &&
            fs.existsSync(path.join(workspacePath, 'capacitor.config.ts')));
        if (capAlreadyPresent) {
          runPrepareAndroid(cmd.stage);
          appendLogLine(
            record.logPath,
            {
              timestamp: new Date().toISOString(),
              stream: 'system',
              stage: cmd.stage,
              message: 'Capacitor configuration already present in workspace; updated capacitor.config.json cleanly.',
            },
            secrets
          );
          continue;
        }
      }

      if (isCapAddAndroid && record.platform === 'android') {
        const wrapperName = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
        const androidDirPath = path.join(workspacePath, 'android');
        if (fs.existsSync(path.join(androidDirPath, wrapperName))) {
          runPrepareAndroid(cmd.stage);
          appendLogLine(
            record.logPath,
            {
              timestamp: new Date().toISOString(),
              stream: 'system',
              stage: cmd.stage,
              message: 'Android native Gradle project (gradlew) already present in workspace; skipping cap add android.',
            },
            secrets
          );
          continue;
        }
        // Clean incomplete android/ dir without gradlew inside managed workspace so cap add android succeeds
        if (
          fs.existsSync(androidDirPath) &&
          path.resolve(workspacePath) !== path.resolve(project.sourcePath)
        ) {
          fs.rmSync(androidDirPath, { recursive: true, force: true });
        }
      }

      setStage(cmd.stage, baseProgress, cmd.description);

      // Before native steps (except cap init which creates initial config), write clean adapter configuration files
      if (
        !isCapInit &&
        (cmd.stage === 'Preparing Native Project' || cmd.stage === 'Packaging' || cmd.stage === 'Compiling')
      ) {
        if (record.platform === 'windows') {
          const files = prepareWindowsFiles(project, config as WindowsPlatformConfig, workspacePath);
          appendLogLine(
            record.logPath,
            {
              timestamp: new Date().toISOString(),
              stream: 'system',
              stage: cmd.stage,
              message: `Prepared Electron wrapper files: ${files.map((f) => path.basename(f)).join(', ')}`,
            },
            secrets
          );
        } else if (record.platform === 'android') {
          const report = runPrepareAndroid(cmd.stage);
          appendLogLine(
            record.logPath,
            {
              timestamp: new Date().toISOString(),
              stream: 'system',
              stage: cmd.stage,
              message: `Prepared Capacitor & Gradle config: ${report.files.map((f) => path.basename(f)).join(', ')}`,
            },
            secrets
          );
        }
      }

      if (record.platform === 'android' && cmd.stage === 'Compiling') {
        const wrapperName = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
        const wrapperPath = path.join(workspacePath, 'android', wrapperName);
        if (!fs.existsSync(wrapperPath)) {
          throw new Error(
            `Gradle wrapper "${wrapperName}" was not found at "${wrapperPath}". Capacitor Android project generation may have failed.`
          );
        }
        // Remove stale APK/AAB outputs in target variant folder before Gradle compiles
        const androidCfg = config as AndroidPlatformConfig;
        const targetOut = getAndroidVariantOutputDir(workspacePath, androidCfg.buildVariant);
        if (fs.existsSync(targetOut.primaryDir)) {
          fs.rmSync(targetOut.primaryDir, { recursive: true, force: true });
        }
      }

      let effectiveArgs = [...cmd.args];
      if (
        record.platform === 'android' &&
        cmd.stage === 'Compiling' &&
        (config as AndroidPlatformConfig).keystorePath &&
        secrets.length > 0
      ) {
        const androidCfg = config as AndroidPlatformConfig;
        const storePass = secrets[0];
        const keyPass = secrets[1] || secrets[0];
        effectiveArgs = [
          ...effectiveArgs,
          `-Pandroid.injected.signing.store.file=${androidCfg.keystorePath}`,
          `-Pandroid.injected.signing.store.password=${storePass}`,
          `-Pandroid.injected.signing.key.alias=${androidCfg.keyAlias || 'meri-key'}`,
          `-Pandroid.injected.signing.key.password=${keyPass}`,
        ];
      }

      const cmdEnv = isCapCmd ? { ...buildEnv, CI: 'true' } : buildEnv;

      let cmdResult = await runSpawnedCommand(
        buildId,
        record.logPath,
        cmd.stage,
        cmd.executable,
        effectiveArgs,
        cmd.cwd,
        cmdEnv,
        secrets
      );

      if (activeBuilds.get(buildId)?.cancelled) {
        throw new Error('Build cancelled by user.');
      }

      // Automatic fallback retry with --legacy-peer-deps on ERESOLVE conflicts
      const isNpmInstallCmd =
        (cmd.executable === 'npm' || cmd.executable === 'npm.cmd') &&
        effectiveArgs[0] === 'install';
      if (
        cmdResult.exitCode !== 0 &&
        isNpmInstallCmd &&
        !effectiveArgs.includes('--legacy-peer-deps') &&
        /ERESOLVE|unable to resolve dependency tree|could not resolve dependency|peer dependency/i.test(
          cmdResult.combinedOutput
        )
      ) {
        appendLogLine(
          record.logPath,
          {
            timestamp: new Date().toISOString(),
            stream: 'system',
            stage: cmd.stage,
            message:
              '[Auto-Recovery] Detected npm peer dependency conflict (ERESOLVE). Automatically retrying npm install with --legacy-peer-deps...',
          },
          secrets
        );
        const retryArgs = ['install', '--legacy-peer-deps', ...effectiveArgs.slice(1)];
        cmdResult = await runSpawnedCommand(
          buildId,
          record.logPath,
          cmd.stage,
          cmd.executable,
          retryArgs,
          cmd.cwd,
          cmdEnv,
          secrets
        );
      }

      if (activeBuilds.get(buildId)?.cancelled) {
        throw new Error('Build cancelled by user.');
      }

      if (cmdResult.exitCode !== 0) {
        const tailLines = cmdResult.combinedOutput
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const whatWentWrongIdx = tailLines.findIndex((l) =>
          l.startsWith('* What went wrong:')
        );
        const excerpt =
          whatWentWrongIdx >= 0
            ? tailLines.slice(whatWentWrongIdx, whatWentWrongIdx + 4).join(' ')
            : tailLines.slice(-4).join(' | ');
        const detail = excerpt ? ` — ${excerpt.slice(0, 420)}` : '';
        throw new Error(
          `Command "${cmd.executable} ${cmd.args.join(' ')}" exited with code ${cmdResult.exitCode}${detail}`
        );
      }

      if ((isCapInit || isCapAddAndroid) && record.platform === 'android') {
        runPrepareAndroid(cmd.stage);
      }
    }

    // Prepare platform wrapper files cleanly
    setStage('Preparing Native Project', 78, `Validating ${record.platform} packaging configuration...`);
    let preparedFiles: string[] = [];
    if (record.platform === 'windows') {
      preparedFiles = prepareWindowsFiles(project, config as WindowsPlatformConfig, workspacePath);
    } else if (record.platform === 'android') {
      preparedFiles = runPrepareAndroid('Preparing Native Project').files;
    } else {
      preparedFiles = prepareAppleFiles(
        project,
        record.platform,
        config as ApplePlatformConfig,
        workspacePath
      );
    }

    const resolvedWebDir = path.resolve(workspacePath, webDirName || 'dist');

    if (!fs.existsSync(resolvedWebDir)) {
      throw new Error(`Compiled web output directory was not found at "${resolvedWebDir}".`);
    }

    setStage('Packaging', 90, 'Verifying output artifact on disk...');

    const registeredArtifacts: Array<{ filePath: string; fileType: 'apk' | 'aab' | 'exe' | 'zip'; sizeBytes: number }> = [];
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - startMs;

    if (record.buildMode === 'full-native' || record.buildMode === 'prebuilt-native') {
      const androidVariant =
        record.platform === 'android'
          ? (config as AndroidPlatformConfig).buildVariant
          : undefined;
      const foundList = findGeneratedNativeArtifacts(workspacePath, record.platform, androidVariant);
      if (foundList.length === 0) {
        throw new Error(
          record.platform === 'android'
            ? `Android Gradle compilation did not produce a verified .apk/.aab output in android/app/build/outputs/. Check Gradle logs and SDK configuration.`
            : `Native packaging finished without producing a verified ${record.platform.toUpperCase()} binary on disk.`
        );
      }

      const projectPlatformOut = path.join(workspacePath, 'meri-output', record.platform);
      fs.mkdirSync(projectPlatformOut, { recursive: true });

      for (const found of foundList) {
        const baseOrig = path.basename(found.filePath);
        const destFileName = `${sanitizeSlug(project.name)}-${record.platform}-v${sanitizeSlug(record.version, '1.0.0')}-${baseOrig}`;
        const destPath = resolveConfinedPath(outputDir, destFileName);
        fs.copyFileSync(found.filePath, destPath);
        if (record.platform === 'android') {
          fs.copyFileSync(found.filePath, resolveConfinedPath(projectPlatformOut, baseOrig));
        }
        const stat = fs.statSync(destPath);
        registeredArtifacts.push({ filePath: destPath, fileType: found.fileType, sizeBytes: stat.size });
      }
    } else {
      // Phase 1 / cross-OS verified packaging bundle: compiled web output + generated platform wrapper files
      const bundleName = `${sanitizeSlug(project.name)}-${record.platform}-bundle-v${sanitizeSlug(record.version, '1.0.0')}-${Date.now()}.zip`;
      const destPath = resolveConfinedPath(outputDir, bundleName);
      await createBundleZip([resolvedWebDir], preparedFiles, destPath);
      if (!fs.existsSync(destPath)) {
        throw new Error('Release bundle ZIP failed to write to output directory.');
      }
      const stat = fs.statSync(destPath);
      registeredArtifacts.push({ filePath: destPath, fileType: 'zip', sizeBytes: stat.size });
    }

    for (const art of registeredArtifacts) {
      insertArtifact({
        id: crypto.randomUUID(),
        buildId,
        projectId: project.id,
        projectName: project.name,
        platform: record.platform,
        fileName: path.basename(art.filePath),
        fileType: art.fileType,
        filePath: art.filePath,
        sizeBytes: art.sizeBytes,
        version: record.version,
        createdAt: finishedAt,
      });
    }

    const primaryArtifact = registeredArtifacts[0];

    updateBuildProgress(buildId, 'Completed', 100, {
      finishedAt,
      durationMs,
      artifactPath: primaryArtifact.filePath,
    });

    appendLogLine(
      record.logPath,
      {
        timestamp: finishedAt,
        stream: 'system',
        stage: 'Completed',
        message: `Build completed in ${(durationMs / 1000).toFixed(2)}s. Verified ${registeredArtifacts.length} artifact(s): ${primaryArtifact.filePath} (${primaryArtifact.sizeBytes} bytes)`,
      },
      secrets
    );
    emitBuildUpdate(buildId, {
      type: 'status',
      status: 'Completed',
      stageProgress: 100,
      artifactPath: primaryArtifact.filePath,
      durationMs,
    });
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - startMs;
    const isCancelled = Boolean(activeBuilds.get(buildId)?.cancelled);
    const finalStatus: BuildStatus = isCancelled ? 'Cancelled' : 'Failed';
    const message = err instanceof Error ? err.message : String(err);

    updateBuildProgress(buildId, finalStatus, isCancelled ? 0 : 100, {
      finishedAt,
      durationMs,
      errorSummary: maskSensitiveOutput(message, secrets),
    });

    appendLogLine(
      record.logPath,
      {
        timestamp: finishedAt,
        stream: 'stderr',
        stage: finalStatus,
        message: `${finalStatus}: ${message}`,
      },
      secrets
    );

    emitBuildUpdate(buildId, {
      type: 'status',
      status: finalStatus,
      errorSummary: maskSensitiveOutput(message, secrets),
      durationMs,
    });
  } finally {
    activeBuilds.delete(buildId);
  }
}

export function cancelBuildJob(buildId: string): boolean {
  const handle = activeBuilds.get(buildId);
  if (!handle) {
    return false;
  }
  handle.cancelled = true;
  if (handle.child && handle.child.pid) {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(handle.child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
      });
    } else {
      handle.child.kill('SIGTERM');
      setTimeout(() => {
        if (handle.child && !handle.child.killed) {
          handle.child.kill('SIGKILL');
        }
      }, 2500);
    }
  }
  return true;
}

export function readBuildLogs(buildId: string): BuildLogEntry[] {
  const build = getBuildById(buildId);
  if (!build || !fs.existsSync(build.logPath)) {
    return [];
  }
  const raw = fs.readFileSync(build.logPath, 'utf8');
  const entries: BuildLogEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as BuildLogEntry);
    } catch {
      // ignore malformed log line
    }
  }
  return entries;
}

export function getAllBuilds(limit = 100): BuildRecord[] {
  return listBuilds(limit);
}

export function getBuildDiagnostics(buildId: string): BuildDiagnostic[] {
  const build = getBuildById(buildId);
  if (!build) return [];
  const logs = readBuildLogs(buildId);
  return analyzeBuildLogsForDiagnostics(logs, build.errorSummary);
}
