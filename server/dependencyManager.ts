import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { DependencyCheckResult, DependencyStatus } from '../src/shared/types.ts';
import { getSettings } from './db.ts';
import { resolveCrossPlatformCommand } from './security.ts';

const execFileAsync = promisify(execFile);
const __moduleDir = path.dirname(fileURLToPath(import.meta.url));

async function probeBinary(
  cmd: string,
  args: string[],
  envOverrides?: Record<string, string>
): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
  try {
    const resolved = resolveCrossPlatformCommand(cmd, args);
    const { stdout, stderr } = await execFileAsync(resolved.command, resolved.args, {
      timeout: 5000,
      windowsHide: true,
      env: { ...process.env, ...(envOverrides ?? {}) },
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? '').trim(),
      error: e.message,
    };
  }
}

async function resolveExecutablePath(name: string, extraDirs: string[] = []): Promise<string | null> {
  const isWin = process.platform === 'win32';
  const candidates = isWin ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];

  for (const dir of extraDirs) {
    if (!dir) continue;
    for (const c of candidates) {
      const full = path.join(dir, c);
      if (fs.existsSync(full)) return full;
    }
  }

  const whichCmd = isWin ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(whichCmd, [name], { timeout: 5000, windowsHide: true });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first) return first;
  } catch {
    // not found on PATH
  }
  return null;
}

function parseMajorVersion(raw: string): number | null {
  const m = raw.match(/(\d+)\.(\d+)/);
  return m ? Number(m[1]) : null;
}

function normalizeDirectoryCandidate(rawPath: string | undefined, requireBinSubdir = false): string {
  const cleaned = (rawPath ?? '').trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return '';
  const resolved = path.resolve(cleaned);
  if (requireBinSubdir) {
    const exe = process.platform === 'win32' ? 'java.exe' : 'java';
    if (!fs.existsSync(path.join(resolved, 'bin', exe))) {
      // Handle user accidentally selecting ".../jdk-17/bin" as JAVA_HOME
      if (path.basename(resolved).toLowerCase() === 'bin' && fs.existsSync(path.join(resolved, exe))) {
        return path.dirname(resolved);
      }
    }
  }
  return resolved;
}

function findStandardJdkDirs(): string[] {
  const found: string[] = [];
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const androidStudioJbr = path.join(programFiles, 'Android', 'Android Studio', 'jbr');
    if (fs.existsSync(androidStudioJbr)) found.push(androidStudioJbr);

    for (const vendor of ['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'Amazon Corretto']) {
      const vendorDir = path.join(programFiles, vendor);
      if (fs.existsSync(vendorDir)) {
        try {
          const dirs = fs
            .readdirSync(vendorDir, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .sort()
            .reverse();
          for (const d of dirs) {
            found.push(path.join(vendorDir, d));
          }
        } catch {
          // ignore
        }
      }
    }
  } else if (process.platform === 'darwin') {
    const jbr = '/Applications/Android Studio.app/Contents/jbr/Contents/Home';
    if (fs.existsSync(jbr)) found.push(jbr);
  }
  return found;
}

export function resolveEffectiveAndroidToolchain(settings = getSettings()): {
  javaHome: string;
  androidHome: string;
  gradleHome: string;
} {
  const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';
  const javaCandidates = [
    normalizeDirectoryCandidate(settings.javaHome, true),
    normalizeDirectoryCandidate(process.env.JAVA_HOME, true),
    ...findStandardJdkDirs(),
  ].filter(Boolean);

  let javaHome = normalizeDirectoryCandidate(settings.javaHome, true);
  if (!javaHome || !fs.existsSync(path.join(javaHome, 'bin', javaExe))) {
    for (const c of javaCandidates) {
      if (fs.existsSync(path.join(c, 'bin', javaExe))) {
        javaHome = c;
        break;
      }
    }
  }

  const androidCandidates = [
    normalizeDirectoryCandidate(settings.androidHome),
    normalizeDirectoryCandidate(process.env.ANDROID_HOME),
    normalizeDirectoryCandidate(process.env.ANDROID_SDK_ROOT),
    process.platform === 'win32'
      ? path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Android', 'sdk')
        : path.join(os.homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);

  let androidHome = normalizeDirectoryCandidate(settings.androidHome);
  if (!androidHome || !fs.existsSync(androidHome)) {
    for (const c of androidCandidates) {
      if (fs.existsSync(c)) {
        androidHome = c;
        break;
      }
    }
  }

  const gradleHome =
    normalizeDirectoryCandidate(settings.gradleHome) ||
    normalizeDirectoryCandidate(process.env.GRADLE_HOME);

  return { javaHome, androidHome, gradleHome };
}

export function detectJavaMajorVersionSync(javaHome: string): number | null {
  if (!javaHome) return null;
  const releaseFile = path.join(javaHome, 'release');
  if (!fs.existsSync(releaseFile)) return null;
  try {
    const raw = fs.readFileSync(releaseFile, 'utf8');
    const match = raw.match(/JAVA_VERSION="([^"]+)"/);
    if (!match) return null;
    const ver = match[1];
    if (ver.startsWith('1.')) {
      return Number(ver.split('.')[1]) || null;
    }
    return Number(ver.split('.')[0]) || null;
  } catch {
    return null;
  }
}

function resolveAndroidSdkDir(configuredAndroidHome: string): string | null {
  const resolved = resolveEffectiveAndroidToolchain({
    ...getSettings(),
    androidHome: configuredAndroidHome,
  }).androidHome;
  return resolved && fs.existsSync(resolved) ? resolved : null;
}

function checkLocalNodePackage(pkgName: string, projectPath?: string): { installed: boolean; version: string | null; location: string | null } {
  const searchBases = [
    projectPath ? path.join(projectPath, 'node_modules', ...pkgName.split('/'), 'package.json') : '',
    path.resolve(process.cwd(), 'node_modules', ...pkgName.split('/'), 'package.json'),
    path.resolve(__moduleDir, '..', 'node_modules', ...pkgName.split('/'), 'package.json'),
  ].filter(Boolean);

  for (const pkgPath of searchBases) {
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        return {
          installed: true,
          version: parsed.version || null,
          location: path.dirname(pkgPath),
        };
      } catch {
        return { installed: true, version: null, location: path.dirname(pkgPath) };
      }
    }
  }
  return { installed: false, version: null, location: null };
}

export async function runDependencyAudit(activeProjectPath?: string): Promise<DependencyCheckResult[]> {
  const settings = getSettings();
  const toolchain = resolveEffectiveAndroidToolchain(settings);
  const extraEnv: Record<string, string> = {};
  if (toolchain.javaHome) extraEnv.JAVA_HOME = toolchain.javaHome;
  if (toolchain.androidHome) {
    extraEnv.ANDROID_HOME = toolchain.androidHome;
    extraEnv.ANDROID_SDK_ROOT = toolchain.androidHome;
  }
  if (toolchain.gradleHome) extraEnv.GRADLE_HOME = toolchain.gradleHome;

  const results: DependencyCheckResult[] = [];

  // 1. Node.js
  {
    const probe = await probeBinary('node', ['-v'], extraEnv);
    const exe = await resolveExecutablePath('node');
    let status: DependencyStatus = 'Not Installed';
    let version: string | null = null;
    if (probe.ok) {
      version = probe.stdout.replace(/^v/, '');
      const major = parseMajorVersion(version);
      status = major !== null && major < 18 ? 'Outdated' : 'Installed';
    }
    results.push({
      id: 'nodejs',
      name: 'Node.js Runtime',
      category: 'Core',
      status,
      version,
      requiredVersion: '>= 18.0.0 (LTS 20/22 recommended)',
      executablePath: exe,
      errorDetail: probe.ok ? null : 'Node.js executable not found in PATH.',
      guideEn: 'Install Node.js LTS from nodejs.org and restart Meri App Builder.',
      guideId: 'Pasang Node.js LTS dari nodejs.org agar web build, Capacitor CLI, dan Electron Builder dapat berjalan.',
      installUrl: 'https://nodejs.org/',
    });
  }

  // 2. npm
  {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const probe = await probeBinary(npmBin, ['-v'], extraEnv);
    const exe = await resolveExecutablePath('npm');
    let status: DependencyStatus = 'Not Installed';
    let version: string | null = null;
    if (probe.ok) {
      version = probe.stdout;
      const major = parseMajorVersion(version);
      status = major !== null && major < 9 ? 'Outdated' : 'Installed';
    }
    results.push({
      id: 'npm',
      name: 'npm Package Manager',
      category: 'Core',
      status,
      version,
      requiredVersion: '>= 9.0.0',
      executablePath: exe,
      errorDetail: probe.ok ? null : 'npm CLI not available.',
      guideEn: 'npm is bundled with Node.js. Verify PATH includes Node.js installation directory.',
      guideId: 'npm terpasang otomatis bersama Node.js. Pastikan folder Node.js ada di variabel lingkungan PATH.',
      installUrl: 'https://docs.npmjs.com/downloading-and-installing-node-js-and-npm',
    });
  }

  // 3. Java JDK
  {
    const javaBinDir = toolchain.javaHome ? path.join(toolchain.javaHome, 'bin') : '';
    const javaCmd = javaBinDir && fs.existsSync(path.join(javaBinDir, process.platform === 'win32' ? 'java.exe' : 'java'))
      ? path.join(javaBinDir, process.platform === 'win32' ? 'java.exe' : 'java')
      : 'java';
    const probe = await probeBinary(javaCmd, ['-version'], extraEnv);
    const exe = await resolveExecutablePath('java', javaBinDir ? [javaBinDir] : []);
    const rawOut = `${probe.stdout}\n${probe.stderr}`.trim();
    let status: DependencyStatus = 'Not Installed';
    let version: string | null = null;
    let errorDetail: string | null = null;

    if (settings.javaHome && !fs.existsSync(normalizeDirectoryCandidate(settings.javaHome, true))) {
      status = 'Configuration Error';
      errorDetail = `Configured JAVA_HOME does not exist: ${settings.javaHome}`;
    } else if (probe.ok || rawOut.includes('version')) {
      const m = rawOut.match(/version\s+"([^"]+)"/);
      version = m ? m[1] : rawOut.split(/\r?\n/)[0];
      const major = version.startsWith('1.') ? Number(version.split('.')[1]) : parseMajorVersion(version);
      status = major !== null && major < 17 ? 'Outdated' : 'Installed';
    } else {
      errorDetail = 'Java JDK (17 or 21) not detected on PATH or JAVA_HOME.';
    }

    results.push({
      id: 'jdk',
      name: 'Java Development Kit (JDK)',
      category: 'Android',
      status,
      version,
      requiredVersion: 'JDK 17 or 21',
      executablePath: exe,
      errorDetail,
      guideEn: 'Install Eclipse Temurin JDK 17 or 21 and configure JAVA_HOME in Settings.',
      guideId: 'Pasang Java JDK 17 atau 21 (Temurin/Adoptium) lalu atur path JAVA_HOME di menu Settings untuk build Gradle Android.',
      installUrl: 'https://adoptium.net/',
    });
  }

  // 4. Android SDK
  const androidSdkDir = resolveAndroidSdkDir(settings.androidHome);
  {
    let status: DependencyStatus = 'Not Installed';
    let errorDetail: string | null = null;
    if (settings.androidHome && !fs.existsSync(settings.androidHome)) {
      status = 'Configuration Error';
      errorDetail = `Configured ANDROID_HOME path does not exist: ${settings.androidHome}`;
    } else if (androidSdkDir) {
      const hasPlatforms = fs.existsSync(path.join(androidSdkDir, 'platforms'));
      status = hasPlatforms ? 'Installed' : 'Configuration Error';
      if (!hasPlatforms) {
        errorDetail = `SDK directory found at ${androidSdkDir}, but "platforms" folder is missing.`;
      }
    } else {
      errorDetail = 'Android SDK folder not found in ANDROID_HOME or default user AppData/Sdk path.';
    }

    results.push({
      id: 'android-sdk',
      name: 'Android SDK',
      category: 'Android',
      status,
      version: androidSdkDir ? 'Detected' : null,
      requiredVersion: 'API 34+ (Android Studio SDK)',
      executablePath: androidSdkDir,
      errorDetail,
      guideEn: 'Install Android Studio or Android Command-line Tools and set ANDROID_HOME in Settings.',
      guideId: 'Pasang Android Studio / SDK Manager lalu arahkan ANDROID_HOME di Settings ke folder Android Sdk.',
      installUrl: 'https://developer.android.com/studio',
    });
  }

  // 5. Android SDK Build Tools
  {
    let status: DependencyStatus = 'Not Installed';
    let version: string | null = null;
    let buildToolsPath: string | null = null;
    if (androidSdkDir) {
      const btDir = path.join(androidSdkDir, 'build-tools');
      if (fs.existsSync(btDir)) {
        const versions = fs
          .readdirSync(btDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort()
          .reverse();
        if (versions.length > 0) {
          version = versions[0];
          buildToolsPath = path.join(btDir, versions[0]);
          const major = parseMajorVersion(version);
          status = major !== null && major < 33 ? 'Outdated' : 'Installed';
        }
      }
    }
    results.push({
      id: 'android-build-tools',
      name: 'Android SDK Build Tools',
      category: 'Android',
      status,
      version,
      requiredVersion: '>= 34.0.0',
      executablePath: buildToolsPath,
      errorDetail: status === 'Not Installed' ? 'No Android SDK Build-Tools versions found.' : null,
      guideEn: 'Open Android Studio SDK Manager -> SDK Tools -> install Android SDK Build-Tools.',
      guideId: 'Buka SDK Manager di Android Studio, masuk tab SDK Tools, lalu pasang Android SDK Build-Tools versi terbaru.',
      installUrl: 'https://developer.android.com/tools/releases/build-tools',
    });
  }

  // 6. Android Platform Tools (adb)
  {
    const ptDir = androidSdkDir ? path.join(androidSdkDir, 'platform-tools') : '';
    const adbCmd = ptDir && fs.existsSync(path.join(ptDir, process.platform === 'win32' ? 'adb.exe' : 'adb'))
      ? path.join(ptDir, process.platform === 'win32' ? 'adb.exe' : 'adb')
      : 'adb';
    const probe = await probeBinary(adbCmd, ['version'], extraEnv);
    const exe = await resolveExecutablePath('adb', ptDir ? [ptDir] : []);
    let version: string | null = null;
    if (probe.ok) {
      const m = probe.stdout.match(/Version\s+([\d.]+)/i);
      version = m ? m[1] : probe.stdout.split(/\r?\n/)[0];
    }
    results.push({
      id: 'android-platform-tools',
      name: 'Android Platform Tools (ADB)',
      category: 'Android',
      status: probe.ok ? 'Installed' : 'Not Installed',
      version,
      requiredVersion: 'Latest Platform-Tools',
      executablePath: exe,
      errorDetail: probe.ok ? null : 'adb binary not found in ANDROID_HOME/platform-tools or PATH.',
      guideEn: 'Install Android SDK Platform-Tools via Android Studio SDK Manager.',
      guideId: 'Pasang Android SDK Platform-Tools melalui SDK Manager agar adb dan tool deployment tersedia.',
      installUrl: 'https://developer.android.com/tools/releases/platform-tools',
    });
  }

  // 7. Gradle (Global or Project gradlew wrapper)
  {
    const gradleBinDir = settings.gradleHome ? path.join(settings.gradleHome, 'bin') : '';
    const gradleCmd = gradleBinDir && fs.existsSync(path.join(gradleBinDir, process.platform === 'win32' ? 'gradle.bat' : 'gradle'))
      ? path.join(gradleBinDir, process.platform === 'win32' ? 'gradle.bat' : 'gradle')
      : process.platform === 'win32' ? 'gradle.bat' : 'gradle';
    const probe = await probeBinary(gradleCmd, ['-v'], extraEnv);
    const exe = await resolveExecutablePath('gradle', gradleBinDir ? [gradleBinDir] : []);
    const wrapperName = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
    const localWrapper = activeProjectPath
      ? path.join(activeProjectPath, 'android', wrapperName)
      : '';
    const hasLocalWrapper = Boolean(localWrapper && fs.existsSync(localWrapper));

    let status: DependencyStatus = 'Auto-Managed';
    let version: string | null = 'Auto-Generated (gradlew)';
    let exePath: string | null = exe;
    let errorDetail: string | null = null;

    if (probe.ok) {
      const m = probe.stdout.match(/Gradle\s+([\d.]+)/i);
      status = 'Installed';
      version = m ? m[1] : 'Installed';
    } else if (hasLocalWrapper) {
      status = 'Installed';
      version = 'Wrapper (gradlew)';
      exePath = localWrapper;
    }

    results.push({
      id: 'gradle',
      name: 'Gradle Build Tool',
      category: 'Android',
      status,
      version,
      requiredVersion: '>= 8.0 (or gradlew wrapper)',
      executablePath: exePath,
      errorDetail,
      guideEn:
        'Global Gradle is optional. Meri App Builder runs android/gradlew.bat automatically once Capacitor initializes the Android project.',
      guideId:
        'Gradle global tidak wajib. Meri App Builder otomatis menjalankan android/gradlew.bat yang dibuat oleh Capacitor saat build Android.',
      installUrl: 'https://gradle.org/install/',
    });
  }

  // 8. Capacitor CLI
  {
    const localCap = checkLocalNodePackage('@capacitor/cli', activeProjectPath);
    const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    let status: DependencyStatus = localCap.installed ? 'Installed' : 'Auto-Managed';
    let version: string | null = localCap.version || 'Auto-Installed per Build';
    let exePath = localCap.location;

    if (!localCap.installed) {
      const capGlobal = await resolveExecutablePath('cap');
      if (capGlobal) {
        const probe = await probeBinary(npxBin, ['--no-install', 'cap', '--version'], extraEnv);
        status = 'Installed';
        version = probe.ok ? probe.stdout : 'Global';
        exePath = capGlobal;
      }
    }

    results.push({
      id: 'capacitor',
      name: 'Capacitor CLI',
      category: 'Android',
      status,
      version,
      requiredVersion: '>= 6.0.0',
      executablePath: exePath,
      errorDetail: null,
      guideEn:
        'Global Capacitor CLI is optional. Meri automatically installs @capacitor/core, @capacitor/cli, and @capacitor/android inside its build workspace and runs cap init / cap add android.',
      guideId:
        'Capacitor CLI global tidak wajib. Saat build Android, Meri otomatis memasang @capacitor/core, @capacitor/cli, dan @capacitor/android di workspace sementara lalu menjalankan cap init & cap add android.',
      installUrl: 'https://capacitorjs.com/docs/getting-started',
    });
  }

  // 9. Electron
  {
    const localElectron = checkLocalNodePackage('electron', activeProjectPath);
    const globalElectron = await resolveExecutablePath('electron');
    const installed = localElectron.installed || Boolean(globalElectron);
    results.push({
      id: 'electron',
      name: 'Electron Runtime',
      category: 'Windows',
      status: installed ? 'Installed' : 'Not Installed',
      version: localElectron.version || (globalElectron ? 'Global' : null),
      requiredVersion: '>= 30.0.0',
      executablePath: localElectron.location || globalElectron,
      errorDetail: installed ? null : 'Electron binary not installed locally in project or studio.',
      guideEn: 'Install Electron locally on Windows via npm install --save-dev electron.',
      guideId: 'Pasang Electron pada proyek atau studio di Windows melalui npm install --save-dev electron.',
      installUrl: 'https://www.electronjs.org/docs/latest',
    });
  }

  // 10. Electron Builder
  {
    const localBuilder = checkLocalNodePackage('electron-builder', activeProjectPath);
    const globalBuilder = await resolveExecutablePath('electron-builder');
    const installed = localBuilder.installed || Boolean(globalBuilder);
    results.push({
      id: 'electron-builder',
      name: 'Electron Builder',
      category: 'Windows',
      status: installed ? 'Installed' : 'Not Installed',
      version: localBuilder.version || (globalBuilder ? 'Global' : null),
      requiredVersion: '>= 24.0.0',
      executablePath: localBuilder.location || globalBuilder,
      errorDetail: installed ? null : 'electron-builder not installed in active project or studio.',
      guideEn: 'Install Electron Builder via npm install --save-dev electron-builder to compile Windows NSIS EXE installers.',
      guideId: 'Pasang electron-builder (npm i -D electron-builder) untuk mengemas aplikasi menjadi installer EXE NSIS.',
      installUrl: 'https://www.electron.build/',
    });
  }

  return results;
}
