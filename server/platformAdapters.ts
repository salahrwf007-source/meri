import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AndroidPlatformConfig,
  ApplePlatformConfig,
  BuildCommandPlan,
  BuildExecutionOptions,
  BuildMode,
  KeystoreInfo,
  PlatformId,
  ProjectRecord,
  WindowsPlatformConfig,
} from '../src/shared/types.ts';
import {
  DEFAULT_ANDROID_PERMISSIONS,
  resolveEffectiveAndroidPermissions,
} from '../src/shared/androidPermissions.ts';
import { getSettings } from './db.ts';
import {
  detectJavaMajorVersionSync,
  resolveEffectiveAndroidToolchain,
} from './dependencyManager.ts';
import {
  resolveEffectiveWorkspacePath,
  resolveGoogleServicesJson,
} from './projectManager.ts';
import { parseSafeNpmInstallFlags, resolveConfinedPath, sanitizeSlug } from './security.ts';

const execFileAsync = promisify(execFile);

function isValidAndroidPackageId(value: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(value.trim());
}

function isValidDesktopAppId(value: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+)+$/.test(value.trim());
}

export function computeMeriFallbackAppId(projectName: string): string {
  const rawSlug = sanitizeSlug(projectName, 'meriapp').replace(/[^a-z0-9]/g, '');
  const slug = /^[a-z]/.test(rawSlug) ? rawSlug : `app${rawSlug || 'meri'}`;
  return `com.meri.${slug}`;
}

function detectProjectIdentity(project: ProjectRecord): {
  androidAppId: string | null;
  desktopAppId: string | null;
  appName: string | null;
} {
  const root = project.sourcePath;
  let androidAppId: string | null = null;
  let desktopAppId: string | null = null;
  let appName: string | null = null;

  const trySetAndroidId = (candidate?: string | null) => {
    if (!androidAppId && candidate && isValidAndroidPackageId(candidate)) {
      androidAppId = candidate.trim();
    }
  };
  const trySetDesktopId = (candidate?: string | null) => {
    if (!desktopAppId && candidate && isValidDesktopAppId(candidate)) {
      desktopAppId = candidate.trim();
    }
  };
  const trySetName = (candidate?: string | null) => {
    if (!appName && candidate && candidate.trim()) {
      appName = candidate.trim();
    }
  };

  // 1. capacitor.config.json
  const capJsonPath = path.join(root, 'capacitor.config.json');
  if (fs.existsSync(capJsonPath)) {
    try {
      const cap = JSON.parse(fs.readFileSync(capJsonPath, 'utf8')) as {
        appId?: string;
        appName?: string;
      };
      trySetAndroidId(cap.appId);
      trySetName(cap.appName);
    } catch {
      // ignore
    }
  }

  // 2. capacitor.config.ts / .js / .mjs
  for (const capFile of ['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.mjs']) {
    const capPath = path.join(root, capFile);
    if (fs.existsSync(capPath)) {
      try {
        const content = fs.readFileSync(capPath, 'utf8');
        const idMatch = content.match(/appId\s*:\s*['"]([^'"]+)['"]/);
        const nameMatch = content.match(/appName\s*:\s*['"]([^'"]+)['"]/);
        if (idMatch?.[1]) trySetAndroidId(idMatch[1]);
        if (nameMatch?.[1]) trySetName(nameMatch[1]);
      } catch {
        // ignore
      }
    }
  }

  // 3. Existing Android Gradle files
  for (const gradleRel of [
    path.join('android', 'app', 'build.gradle'),
    path.join('android', 'app', 'build.gradle.kts'),
  ]) {
    const gradlePath = path.join(root, gradleRel);
    if (fs.existsSync(gradlePath)) {
      try {
        const content = fs.readFileSync(gradlePath, 'utf8');
        const appIdMatch = content.match(/applicationId\s*=?\s*['"]([^'"]+)['"]/);
        if (appIdMatch?.[1]) trySetAndroidId(appIdMatch[1]);
        const nsMatch = content.match(/namespace\s*=?\s*['"]([^'"]+)['"]/);
        if (nsMatch?.[1]) trySetAndroidId(nsMatch[1]);
      } catch {
        // ignore
      }
    }
  }

  // 4. AndroidManifest.xml & strings.xml
  const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = fs.readFileSync(manifestPath, 'utf8');
      const pkgMatch = manifest.match(/<manifest[^>]*\bpackage\s*=\s*['"]([^'"]+)['"]/);
      if (pkgMatch?.[1]) trySetAndroidId(pkgMatch[1]);
    } catch {
      // ignore
    }
  }
  const stringsPath = path.join(root, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  if (fs.existsSync(stringsPath)) {
    try {
      const xml = fs.readFileSync(stringsPath, 'utf8');
      const nameMatch = xml.match(/<string\s+name="app_name">([^<]+)<\/string>/);
      if (nameMatch?.[1]) trySetName(nameMatch[1]);
    } catch {
      // ignore
    }
  }

  // 5. electron-builder.json / electron-builder.yml
  const ebJsonPath = path.join(root, 'electron-builder.json');
  if (fs.existsSync(ebJsonPath)) {
    try {
      const eb = JSON.parse(fs.readFileSync(ebJsonPath, 'utf8')) as {
        appId?: string;
        productName?: string;
      };
      trySetDesktopId(eb.appId);
      trySetName(eb.productName);
    } catch {
      // ignore
    }
  }
  const ebYmlPath = path.join(root, 'electron-builder.yml');
  if (fs.existsSync(ebYmlPath)) {
    try {
      const yml = fs.readFileSync(ebYmlPath, 'utf8');
      const idMatch = yml.match(/^appId\s*:\s*['"]?([^\s'"#]+)/m);
      const nameMatch = yml.match(/^productName\s*:\s*['"]?([^\n'"#]+)/m);
      if (idMatch?.[1]) trySetDesktopId(idMatch[1]);
      if (nameMatch?.[1]) trySetName(nameMatch[1]);
    } catch {
      // ignore
    }
  }

  // 5b. app.json (Expo / PWA metadata if present)
  const appJsonPath = path.join(root, 'app.json');
  if (fs.existsSync(appJsonPath)) {
    try {
      const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8')) as {
        name?: string;
        displayName?: string;
        expo?: {
          name?: string;
          android?: { package?: string };
          ios?: { bundleIdentifier?: string };
        };
      };
      trySetAndroidId(appJson.expo?.android?.package);
      trySetAndroidId(appJson.expo?.ios?.bundleIdentifier);
      trySetName(appJson.expo?.name);
      trySetName(appJson.displayName);
      trySetName(appJson.name);
    } catch {
      // ignore
    }
  }

  // 6. package.json explicit IDs or scoped / reverse-domain name
  const pkgPath = path.join(root, 'package.json');
  let scopedFallbackAndroidId: string | null = null;
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        productName?: string;
        displayName?: string;
        appId?: string;
        applicationId?: string;
        packageId?: string;
        bundleId?: string;
        capacitor?: { appId?: string; appName?: string };
        build?: { appId?: string; productName?: string };
      };
      trySetAndroidId(pkg.capacitor?.appId);
      trySetAndroidId(pkg.applicationId);
      trySetAndroidId(pkg.packageId);
      trySetAndroidId(pkg.appId);
      trySetAndroidId(pkg.bundleId);

      trySetDesktopId(pkg.build?.appId);
      trySetDesktopId(pkg.appId);
      trySetDesktopId(pkg.bundleId);

      trySetName(pkg.capacitor?.appName);
      trySetName(pkg.build?.productName);
      trySetName(pkg.productName);
      trySetName(pkg.displayName);

      if (typeof pkg.name === 'string') {
        const pkgName = pkg.name.trim();
        if (isValidAndroidPackageId(pkgName)) {
          trySetAndroidId(pkgName);
          trySetDesktopId(pkgName);
        } else if (pkgName.startsWith('@') && pkgName.includes('/')) {
          const [rawScope, rawPkg] = pkgName.slice(1).split('/', 2);
          const scopeSeg = sanitizeSlug(rawScope, '').replace(/[^a-z0-9]/g, '');
          const pkgSeg = sanitizeSlug(rawPkg, '').replace(/[^a-z0-9]/g, '');
          if (scopeSeg && pkgSeg) {
            const safeScope = /^[a-z]/.test(scopeSeg) ? scopeSeg : `org${scopeSeg}`;
            const safePkg = /^[a-z]/.test(pkgSeg) ? pkgSeg : `app${pkgSeg}`;
            const scopedId = `com.${safeScope}.${safePkg}`;
            scopedFallbackAndroidId = scopedId;
            trySetDesktopId(`${scopedId}.desktop`);
          }
        }
      }

      if (!androidAppId && pkg.build?.appId && isValidAndroidPackageId(pkg.build.appId)) {
        trySetAndroidId(pkg.build.appId);
      }
    } catch {
      // ignore
    }
  }

  // 7. google-services.json package_name if project has not declared an explicit Android ID yet
  if (!androidAppId) {
    const gsStatus = resolveGoogleServicesJson(project);
    if (gsStatus.found && gsStatus.primaryPackageName) {
      trySetAndroidId(gsStatus.primaryPackageName);
    }
  }

  if (!androidAppId && scopedFallbackAndroidId) {
    trySetAndroidId(scopedFallbackAndroidId);
  }

  return { androidAppId, desktopAppId, appName };
}

export function getDefaultPlatformConfig(
  project: ProjectRecord,
  platform: PlatformId
): AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig {
  const fallbackAppId = computeMeriFallbackAppId(project.name);
  const identity = detectProjectIdentity(project);
  const cleanName = identity.appName || project.name || 'Meri App';
  const version = project.techInfo.packageVersion || '1.0.0';
  const webDir = project.techInfo.detectedWebDir || 'dist';

  if (platform === 'android') {
    return {
      appId: identity.androidAppId || fallbackAppId,
      appName: cleanName,
      versionName: version,
      versionCode: 1,
      webDir,
      buildVariant: 'apk-debug',
      orientation: 'portrait',
      statusBarStyle: 'dark',
      iconPath: '',
      splashPath: '',
      keystorePath: '',
      keyAlias: '',
      hasKeystore: false,
      enableFirebase: false,
      googleServicesPath: '',
      permissions: [...DEFAULT_ANDROID_PERMISSIONS],
      customPermissions: '',
    };
  }

  if (platform === 'windows') {
    return {
      appId: identity.desktopAppId || identity.androidAppId || `${fallbackAppId}.desktop`,
      appName: cleanName,
      version,
      executableName: sanitizeSlug(cleanName, 'meri-app'),
      webDir,
      installerType: 'nsis',
      iconPath: '',
      arch: 'x64',
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
    };
  }

  return {
    bundleId: identity.androidAppId || identity.desktopAppId || fallbackAppId,
    appName: cleanName,
    version,
    buildNumber: '1',
    teamId: '',
    packageFormat: platform === 'ios' ? 'ipa' : 'dmg',
    iconPath: '',
    notarizeReady: false,
  };
}

function hasProjectDependency(projectPath: string, pkgName: string): boolean {
  const pkgPath = path.join(projectPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (all[pkgName]) {
        const modDir = path.join(projectPath, 'node_modules', ...pkgName.split('/'));
        return fs.existsSync(modDir);
      }
    } catch {
      // ignore
    }
  }
  return fs.existsSync(path.join(projectPath, 'node_modules', ...pkgName.split('/')));
}

function resolveProjectIconSource(projectPath: string, rawIconPath: string): string | null {
  const trimmed = rawIconPath.trim();
  if (!trimmed) return null;
  const resolved = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(projectPath, trimmed);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }
  return resolved;
}

export function prepareWindowsFiles(
  project: ProjectRecord,
  config: WindowsPlatformConfig,
  workspaceRoot = project.sourcePath
): string[] {
  const createdOrUpdated: string[] = [];
  const electronDir = path.join(workspaceRoot, 'electron-meri');
  fs.mkdirSync(electronDir, { recursive: true });

  const webDir = config.webDir || project.techInfo.detectedWebDir || 'dist';
  const mainCjsPath = path.join(electronDir, 'main.cjs');
  const preloadCjsPath = path.join(electronDir, 'preload.cjs');
  const builderCfgPath = path.join(workspaceRoot, 'electron-builder.meri.json');

  const resolvedIconSource =
    resolveProjectIconSource(project.sourcePath, config.iconPath) ??
    resolveProjectIconSource(workspaceRoot, config.iconPath);
  const hasValidIcon = Boolean(resolvedIconSource);
  let packagedIconRelPath = '';
  if (resolvedIconSource) {
    const ext = path.extname(resolvedIconSource).toLowerCase() || '.png';
    const assetsDir = path.join(workspaceRoot, 'meri-assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const runtimeIconName = `windows-app-icon${ext}`;
    const runtimeIconDest = path.join(assetsDir, runtimeIconName);
    if (path.resolve(resolvedIconSource) !== path.resolve(runtimeIconDest)) {
      fs.copyFileSync(resolvedIconSource, runtimeIconDest);
    }
    packagedIconRelPath = `meri-assets/${runtimeIconName}`;
    createdOrUpdated.push(runtimeIconDest);
  }

  const mainContent = `const { app, BrowserWindow, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;

function createWindow() {
  const iconCandidate = ${
    packagedIconRelPath
      ? `path.join(__dirname, '..', ${JSON.stringify(packagedIconRelPath)})`
      : 'null'
  };
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: ${JSON.stringify(config.appName)},
    autoHideMenuBar: true,
    ...(iconCandidate && fs.existsSync(iconCandidate) ? { icon: iconCandidate } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);
  const indexFile = path.join(__dirname, '..', ${JSON.stringify(webDir)}, 'index.html');
  mainWindow.loadFile(indexFile);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
`;

  const preloadContent = `const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('desktopInfo', {
  platform: process.platform,
  arch: process.arch,
  appVersion: ${JSON.stringify(config.version)},
});
`;

  const exeSlug = sanitizeSlug(config.executableName || config.appName, 'meri-app');
  const isIco = Boolean(
    resolvedIconSource && path.extname(resolvedIconSource).toLowerCase() === '.ico'
  );
  const builderConfig = {
    appId: config.appId,
    productName: config.appName,
    directories: {
      output: 'meri-output/windows',
    },
    files: [
      `${webDir}/**/*`,
      'electron-meri/**/*',
      ...(hasValidIcon ? ['meri-assets/**/*'] : []),
      'package.json',
    ],
    extraMetadata: {
      name: exeSlug,
      version: config.version,
      main: 'electron-meri/main.cjs',
    },
    win: {
      executableName: exeSlug,
      target:
        config.installerType === 'both'
          ? [
              { target: 'nsis', arch: [config.arch] },
              { target: 'portable', arch: [config.arch] },
            ]
          : [{ target: config.installerType, arch: [config.arch] }],
      ...(packagedIconRelPath ? { icon: packagedIconRelPath } : {}),
    },
    nsis: {
      oneClick: false,
      perMachine: Boolean(config.perMachine),
      allowToChangeInstallationDirectory:
        config.allowToChangeInstallationDirectory !== false,
      createDesktopShortcut: config.createDesktopShortcut !== false,
      createStartMenuShortcut: true,
      shortcutName: config.appName,
      artifactName: `${exeSlug}-Setup-\${version}-\${arch}.\${ext}`,
      ...(isIco && packagedIconRelPath
        ? { installerIcon: packagedIconRelPath, uninstallerIcon: packagedIconRelPath }
        : {}),
    },
    portable: {
      artifactName: `${exeSlug}-Portable-\${version}-\${arch}.\${ext}`,
    },
  };

  fs.writeFileSync(mainCjsPath, mainContent, 'utf8');
  fs.writeFileSync(preloadCjsPath, preloadContent, 'utf8');
  fs.writeFileSync(builderCfgPath, JSON.stringify(builderConfig, null, 2), 'utf8');

  createdOrUpdated.push(mainCjsPath, preloadCjsPath, builderCfgPath);
  return createdOrUpdated;
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export type AndroidBackButtonHandlerStatus =
  | 'injected'
  | 'already-configured'
  | 'preserved-custom'
  | 'not-applicable';

export interface CopiedNotificationSoundInfo {
  sourceRelPath: string;
  targetFileName: string;
  targetPath: string;
  changed: boolean;
}

export interface PrepareAndroidFilesReport {
  files: string[];
  configuredPermissions: string[];
  injectedPermissions: string[];
  removedPermissions: string[];
  manifestExists: boolean;
  backButtonHandlerStatus: AndroidBackButtonHandlerStatus;
  mainActivityPath: string | null;
  copiedNotificationSounds: CopiedNotificationSoundInfo[];
  firebaseApplied: boolean;
  firebaseGoogleServicesSource: string | null;
  vibrationDetected: boolean;
  vibrationReasons: string[];
  vibrationBridgeStatus: AndroidBackButtonHandlerStatus;
  vibrationShimInjected: boolean;
}

export function injectAndroidPermissionsIntoManifest(
  manifestXml: string,
  permissions: string[]
): {
  manifest: string;
  injectedPermissions: string[];
  removedPermissions: string[];
} {
  const selectedSet = new Set(permissions);
  const removedPermissions: string[] = [];

  // Remove previously Meri-managed permission tags that the user unchecked
  let workingManifest = manifestXml.replace(
    /^[ \t]*<uses-permission\b[^>]*\bandroid:name\s*=\s*["']([^"']+)["'][^>]*>\s*<!--\s*meri-permission\s*-->\r?\n?/gim,
    (fullLine, permName: string) => {
      const cleanName = permName.trim();
      if (selectedSet.has(cleanName)) {
        return fullLine;
      }
      removedPermissions.push(cleanName);
      return '';
    }
  );

  const existing = new Set<string>();
  const permRegex = /<uses-permission\b[^>]*\bandroid:name\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of workingManifest.matchAll(permRegex)) {
    const permName = match[1]?.trim();
    if (permName) {
      existing.add(permName);
    }
  }

  const injectedPermissions: string[] = [];
  for (const perm of permissions) {
    if (!existing.has(perm)) {
      existing.add(perm);
      injectedPermissions.push(perm);
    }
  }

  if (injectedPermissions.length === 0) {
    return { manifest: workingManifest, injectedPermissions: [], removedPermissions };
  }

  const newTags = injectedPermissions
    .map((perm) => `    <uses-permission android:name="${escapeXmlText(perm)}" /> <!-- meri-permission -->`)
    .join('\n');

  const closingIdx = workingManifest.lastIndexOf('</manifest>');
  if (closingIdx === -1) {
    return { manifest: workingManifest, injectedPermissions: [], removedPermissions };
  }

  const before = workingManifest.slice(0, closingIdx).replace(/[ \t]*$/, '');
  const needsNewline = !before.endsWith('\n');
  const updatedManifest = `${before}${needsNewline ? '\n' : ''}${newTags}\n${workingManifest.slice(closingIdx)}`;

  return {
    manifest: updatedManifest,
    injectedPermissions,
    removedPermissions,
  };
}

const SUPPORTED_NOTIFICATION_SOUND_EXTS = new Set(['.wav', '.mp3', '.ogg']);

export function normalizeAndroidRawResourceName(
  originalFileName: string
): { baseName: string; ext: string; targetFileName: string } | null {
  const rawExt = path.extname(originalFileName).toLowerCase();
  if (!SUPPORTED_NOTIFICATION_SOUND_EXTS.has(rawExt)) {
    return null;
  }

  const rawBase = path.basename(originalFileName, path.extname(originalFileName));
  let base = rawBase
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!base) {
    base = 'notification_sound';
  }
  if (/^[0-9]/.test(base)) {
    base = `snd_${base}`;
  }

  return {
    baseName: base,
    ext: rawExt,
    targetFileName: `${base}${rawExt}`,
  };
}

export function syncAndroidNotificationSounds(
  projectSourcePath: string,
  workspaceRoot: string
): CopiedNotificationSoundInfo[] {
  const androidDir = path.join(workspaceRoot, 'android');
  if (!fs.existsSync(androidDir)) {
    return [];
  }

  const roots = [path.resolve(projectSourcePath)];
  if (path.resolve(workspaceRoot) !== roots[0]) {
    roots.push(path.resolve(workspaceRoot));
  }

  const collected: Array<{ absPath: string; relPath: string; fileName: string }> = [];
  const seenRelPaths = new Set<string>();

  const collectFromDir = (rootDir: string, dirPath: string, recursive: boolean) => {
    if (!fs.existsSync(dirPath)) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(dirPath);
    } catch {
      return;
    }
    if (!stat.isDirectory()) return;

    const entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (recursive) {
          collectFromDir(rootDir, fullPath, true);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SUPPORTED_NOTIFICATION_SOUND_EXTS.has(ext)) continue;
        const relPath = path.relative(rootDir, fullPath).replaceAll('\\', '/');
        if (!seenRelPaths.has(relPath)) {
          seenRelPaths.add(relPath);
          collected.push({
            absPath: fullPath,
            relPath,
            fileName: entry.name,
          });
        }
      }
    }
  };

  for (const rootDir of roots) {
    collectFromDir(rootDir, path.join(rootDir, 'public', 'sounds'), true);
    collectFromDir(rootDir, path.join(rootDir, 'public', 'raw'), true);
    collectFromDir(rootDir, path.join(rootDir, 'public'), false);
  }

  const rawDestDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'raw');
  const statePath = path.join(androidDir, '.meri-raw-sounds.json');
  let prevManagedFiles: string[] = [];
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (Array.isArray(parsed)) {
        prevManagedFiles = parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      prevManagedFiles = [];
    }
  }

  if (collected.length === 0) {
    if (prevManagedFiles.length > 0 && fs.existsSync(rawDestDir)) {
      for (const oldName of prevManagedFiles) {
        const oldPath = path.join(rawDestDir, path.basename(oldName));
        if (fs.existsSync(oldPath)) {
          fs.rmSync(oldPath, { force: true });
        }
      }
    }
    if (fs.existsSync(statePath)) {
      fs.rmSync(statePath, { force: true });
    }
    return [];
  }

  fs.mkdirSync(rawDestDir, { recursive: true });
  const usedBaseNames = new Set<string>();
  const currentManagedFiles: string[] = [];
  const results: CopiedNotificationSoundInfo[] = [];

  for (const item of collected) {
    const normalized = normalizeAndroidRawResourceName(item.fileName);
    if (!normalized) continue;

    let finalBase = normalized.baseName;
    let suffix = 2;
    while (usedBaseNames.has(finalBase)) {
      finalBase = `${normalized.baseName}_${suffix}`;
      suffix += 1;
    }
    usedBaseNames.add(finalBase);

    const targetFileName = `${finalBase}${normalized.ext}`;
    const targetPath = path.join(rawDestDir, targetFileName);
    currentManagedFiles.push(targetFileName);

    let changed = true;
    if (fs.existsSync(targetPath)) {
      try {
        const srcBuf = fs.readFileSync(item.absPath);
        const dstBuf = fs.readFileSync(targetPath);
        changed = !srcBuf.equals(dstBuf);
      } catch {
        changed = true;
      }
    }
    if (changed) {
      fs.copyFileSync(item.absPath, targetPath);
    }

    results.push({
      sourceRelPath: item.relPath,
      targetFileName,
      targetPath,
      changed,
    });
  }

  // Clean up previously Meri-managed raw sound files no longer present in source
  const activeSet = new Set(currentManagedFiles);
  for (const oldName of prevManagedFiles) {
    const cleanOld = path.basename(oldName);
    if (!activeSet.has(cleanOld)) {
      const stalePath = path.join(rawDestDir, cleanOld);
      if (fs.existsSync(stalePath)) {
        fs.rmSync(stalePath, { force: true });
      }
    }
  }
  fs.writeFileSync(statePath, JSON.stringify(currentManagedFiles, null, 2), 'utf8');

  return results;
}

const MERI_BACK_BUTTON_MARKER = '// meri-back-button';

// Single-line WebView script dispatched on hardware back press:
// 1. Notifies cancelable DOM listeners ('backbutton' / 'meri:backbutton')
// 2. Closes topmost open modal/dialog/drawer if visible
// 3. Otherwise returns 'unhandled' so MainActivity inspects webView.canGoBack() before exiting
const MERI_BACK_BUTTON_JS =
  "(function(){try{var e1=new CustomEvent('backbutton',{cancelable:true});document.dispatchEvent(e1);var e2=new CustomEvent('meri:backbutton',{cancelable:true});window.dispatchEvent(e2);if(e1.defaultPrevented||e2.defaultPrevented){return 'handled';}var els=document.querySelectorAll('dialog[open],[role=\\\"dialog\\\"],[role=\\\"alertdialog\\\"],[aria-modal=\\\"true\\\"],.modal.show');var top=null;for(var i=0;i<els.length;i++){var el=els[i];var cs=window.getComputedStyle(el);if(cs.display==='none'||cs.visibility==='hidden')continue;var r=el.getBoundingClientRect();if(r.width>0&&r.height>0){top=el;}}if(top){var ev=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true});(document.activeElement&&top.contains(document.activeElement)?document.activeElement:top).dispatchEvent(ev);document.dispatchEvent(ev);if(top.tagName==='DIALOG'&&typeof top.close==='function'){top.close();}else{setTimeout(function(){if(!top.isConnected)return;var r2=top.getBoundingClientRect();if(r2.width<=0||r2.height<=0)return;var btn=top.querySelector('button[aria-label*=\\\"Close\\\"],button[aria-label*=\\\"close\\\"],button[aria-label*=\\\"Tutup\\\"],button[aria-label*=\\\"tutup\\\"],[data-dismiss=\\\"modal\\\"],[data-bs-dismiss=\\\"modal\\\"],[data-close]');if(btn&&typeof btn.click==='function'){btn.click();}},40);}return 'handled';}}catch(err){}return 'unhandled';})()";

function findMainActivityFile(workspaceRoot: string): string | null {
  const searchRoots = [
    path.join(workspaceRoot, 'android', 'app', 'src', 'main', 'java'),
    path.join(workspaceRoot, 'android', 'app', 'src', 'main', 'kotlin'),
  ];

  const walk = (dir: string): string | null => {
    if (!fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nested = walk(fullPath);
        if (nested) return nested;
      } else if (entry.isFile() && (entry.name === 'MainActivity.java' || entry.name === 'MainActivity.kt')) {
        return fullPath;
      }
    }
    return null;
  };

  for (const root of searchRoots) {
    const found = walk(root);
    if (found) return found;
  }
  return null;
}

function addMissingImports(
  source: string,
  requiredImports: string[],
  semicolon: boolean
): string {
  const missing = requiredImports.filter((imp) => {
    const escaped = imp.replaceAll('.', '\\.');
    const regex = new RegExp(`^\\s*import\\s+${escaped}\\s*;?\\s*$`, 'm');
    return !regex.test(source);
  });
  if (missing.length === 0) return source;

  const importBlock = missing.map((imp) => `import ${imp}${semicolon ? ';' : ''}`).join('\n');
  const existingImportMatches = [...source.matchAll(/^[ \t]*import\s+[^\r\n]+$/gm)];
  if (existingImportMatches.length > 0) {
    const last = existingImportMatches[existingImportMatches.length - 1];
    const insertAt = (last.index ?? 0) + last[0].length;
    return `${source.slice(0, insertAt)}\n${importBlock}${source.slice(insertAt)}`;
  }

  const pkgMatch = source.match(/^[ \t]*package\s+[^\r\n]+$/m);
  if (pkgMatch && pkgMatch.index !== undefined) {
    const insertAt = pkgMatch.index + pkgMatch[0].length;
    return `${source.slice(0, insertAt)}\n\n${importBlock}${source.slice(insertAt)}`;
  }

  return `${importBlock}\n\n${source}`;
}

export function patchMainActivityJava(source: string): {
  content: string;
  status: Exclude<AndroidBackButtonHandlerStatus, 'not-applicable'>;
} {
  if (source.includes(MERI_BACK_BUTTON_MARKER)) {
    return { content: source, status: 'already-configured' };
  }
  if (
    /\bOnBackPressedCallback\b/.test(source) ||
    /\bonBackPressed\s*\(/.test(source) ||
    /\bgetOnBackPressedDispatcher\b/.test(source)
  ) {
    return { content: source, status: 'preserved-custom' };
  }

  let updated = addMissingImports(
    source,
    [
      'android.os.Bundle',
      'android.webkit.ValueCallback',
      'android.webkit.WebView',
      'androidx.activity.OnBackPressedCallback',
      'com.getcapacitor.Bridge',
      'com.getcapacitor.Plugin',
      'com.getcapacitor.PluginHandle',
      'java.lang.reflect.Method',
    ],
    true
  );

  // Expand empty single-line class body `{}` into multiline so methods insert cleanly
  updated = updated.replace(
    /(class\s+\w+[^{]*)\{\s*\}/,
    '$1{\n}'
  );

  const hasOnCreate = /\bvoid\s+onCreate\s*\(\s*Bundle\b/.test(updated);
  if (hasOnCreate) {
    if (/super\.onCreate\([^)]*\)\s*;/.test(updated)) {
      updated = updated.replace(
        /(super\.onCreate\([^)]*\)\s*;)/,
        `$1\n        setupMeriBackButtonHandler(); ${MERI_BACK_BUTTON_MARKER}`
      );
    } else {
      updated = updated.replace(
        /(\bvoid\s+onCreate\s*\(\s*Bundle\b[^{]*\{)/,
        `$1\n        setupMeriBackButtonHandler(); ${MERI_BACK_BUTTON_MARKER}`
      );
    }
  }

  const onCreateSnippet = hasOnCreate
    ? ''
    : `    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setupMeriBackButtonHandler(); ${MERI_BACK_BUTTON_MARKER}
    }

`;

  const helperMethods = `${onCreateSnippet}    private boolean hasCapacitorAppBackListener(Bridge bridge) {
        if (bridge == null) {
            return false;
        }
        try {
            PluginHandle appPlugin = bridge.getPlugin("App");
            if (appPlugin == null) {
                return false;
            }
            Plugin instance = appPlugin.getInstance();
            if (instance == null) {
                return false;
            }
            Method hasListenersMethod = Plugin.class.getDeclaredMethod("hasListeners", String.class);
            hasListenersMethod.setAccessible(true);
            Object result = hasListenersMethod.invoke(instance, "backButton");
            return Boolean.TRUE.equals(result);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void setupMeriBackButtonHandler() { ${MERI_BACK_BUTTON_MARKER}
        final OnBackPressedCallback callback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final OnBackPressedCallback self = this;
                Bridge bridge = getBridge();
                if (hasCapacitorAppBackListener(bridge)) {
                    self.setEnabled(false);
                    try {
                        getOnBackPressedDispatcher().onBackPressed();
                    } finally {
                        self.setEnabled(true);
                    }
                    return;
                }
                final WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) {
                    self.setEnabled(false);
                    try {
                        getOnBackPressedDispatcher().onBackPressed();
                    } finally {
                        self.setEnabled(true);
                    }
                    return;
                }
                String script = "${MERI_BACK_BUTTON_JS}";
                webView.evaluateJavascript(script, new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (isFinishing() || isDestroyed()) {
                            return;
                        }
                        if ("\\"handled\\"".equals(value)) {
                            return;
                        }
                        if (webView.canGoBack()) {
                            webView.goBack();
                            return;
                        }
                        self.setEnabled(false);
                        try {
                            getOnBackPressedDispatcher().onBackPressed();
                        } finally {
                            self.setEnabled(true);
                        }
                    }
                });
            }
        };
        getOnBackPressedDispatcher().addCallback(this, callback);
    }
`;

  const lastBraceIdx = updated.lastIndexOf('}');
  if (lastBraceIdx === -1) {
    return { content: source, status: 'preserved-custom' };
  }

  const beforeClosing = updated.slice(0, lastBraceIdx).replace(/[ \t]*$/, '');
  const prefixNewline = beforeClosing.endsWith('\n') ? '' : '\n';
  updated = `${beforeClosing}${prefixNewline}\n${helperMethods}${updated.slice(lastBraceIdx)}`;
  return { content: updated, status: 'injected' };
}

export function patchMainActivityKotlin(source: string): {
  content: string;
  status: Exclude<AndroidBackButtonHandlerStatus, 'not-applicable'>;
} {
  if (source.includes(MERI_BACK_BUTTON_MARKER)) {
    return { content: source, status: 'already-configured' };
  }
  if (
    /\bOnBackPressedCallback\b/.test(source) ||
    /\bonBackPressed\s*\(/.test(source) ||
    /\bonBackPressedDispatcher\b/.test(source) ||
    /\bgetOnBackPressedDispatcher\b/.test(source)
  ) {
    return { content: source, status: 'preserved-custom' };
  }

  let updated = addMissingImports(
    source,
    [
      'android.os.Bundle',
      'android.webkit.ValueCallback',
      'android.webkit.WebView',
      'androidx.activity.OnBackPressedCallback',
      'com.getcapacitor.Bridge',
      'com.getcapacitor.Plugin',
      'com.getcapacitor.PluginHandle',
      'java.lang.reflect.Method',
    ],
    false
  );

  // Expand `class MainActivity : BridgeActivity()` without body braces
  if (/class\s+\w+\s*:[^{\r\n]*\(\s*\)\s*(?:\r?\n|$)/.test(updated)) {
    updated = updated.replace(
      /(class\s+\w+\s*:[^{\r\n]*\(\s*\))[ \t]*(?=\r?\n|$)/,
      '$1 {\n}'
    );
  } else {
    updated = updated.replace(/(class\s+\w+[^{]*)\{\s*\}/, '$1{\n}');
  }

  const hasOnCreate = /\bfun\s+onCreate\s*\(\s*\w+\s*:\s*Bundle\b/.test(updated);
  if (hasOnCreate) {
    if (/super\.onCreate\([^)]*\)/.test(updated)) {
      updated = updated.replace(
        /(super\.onCreate\([^)]*\)[ \t]*;?)/,
        `$1\n        setupMeriBackButtonHandler() ${MERI_BACK_BUTTON_MARKER}`
      );
    } else {
      updated = updated.replace(
        /(\bfun\s+onCreate\s*\([^)]*\)[^{]*\{)/,
        `$1\n        setupMeriBackButtonHandler() ${MERI_BACK_BUTTON_MARKER}`
      );
    }
  }

  const onCreateSnippet = hasOnCreate
    ? ''
    : `    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setupMeriBackButtonHandler() ${MERI_BACK_BUTTON_MARKER}
    }

`;

  const helperMethods = `${onCreateSnippet}    private fun hasCapacitorAppBackListener(bridge: Bridge?): Boolean {
        if (bridge == null) {
            return false
        }
        return try {
            val appPlugin: PluginHandle = bridge.getPlugin("App") ?: return false
            val instance: Plugin = appPlugin.instance ?: return false
            val hasListenersMethod: Method = Plugin::class.java.getDeclaredMethod("hasListeners", String::class.java)
            hasListenersMethod.isAccessible = true
            java.lang.Boolean.TRUE == hasListenersMethod.invoke(instance, "backButton")
        } catch (_: Throwable) {
            false
        }
    }

    private fun setupMeriBackButtonHandler() { ${MERI_BACK_BUTTON_MARKER}
        val callback = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val currentBridge = getBridge()
                if (hasCapacitorAppBackListener(currentBridge)) {
                    isEnabled = false
                    try {
                        onBackPressedDispatcher.onBackPressed()
                    } finally {
                        isEnabled = true
                    }
                    return
                }
                val webView: WebView? = currentBridge?.webView
                if (webView == null) {
                    isEnabled = false
                    try {
                        onBackPressedDispatcher.onBackPressed()
                    } finally {
                        isEnabled = true
                    }
                    return
                }
                val script = "${MERI_BACK_BUTTON_JS}"
                webView.evaluateJavascript(script, ValueCallback { value ->
                    if (isFinishing || isDestroyed) {
                        return@ValueCallback
                    }
                    if ("\\"handled\\"" == value) {
                        return@ValueCallback
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                        return@ValueCallback
                    }
                    isEnabled = false
                    try {
                        onBackPressedDispatcher.onBackPressed()
                    } finally {
                        isEnabled = true
                    }
                })
            }
        }
        onBackPressedDispatcher.addCallback(this, callback)
    }
`;

  const lastBraceIdx = updated.lastIndexOf('}');
  if (lastBraceIdx === -1) {
    return { content: source, status: 'preserved-custom' };
  }

  const beforeClosing = updated.slice(0, lastBraceIdx).replace(/[ \t]*$/, '');
  const prefixNewline = beforeClosing.endsWith('\n') ? '' : '\n';
  updated = `${beforeClosing}${prefixNewline}\n${helperMethods}${updated.slice(lastBraceIdx)}`;
  return { content: updated, status: 'injected' };
}

export function ensureAndroidBackButtonHandling(workspaceRoot: string): {
  status: AndroidBackButtonHandlerStatus;
  mainActivityPath: string | null;
} {
  const mainActivityPath = findMainActivityFile(workspaceRoot);
  if (!mainActivityPath) {
    return { status: 'not-applicable', mainActivityPath: null };
  }

  const original = fs.readFileSync(mainActivityPath, 'utf8');
  const result = mainActivityPath.endsWith('.kt')
    ? patchMainActivityKotlin(original)
    : patchMainActivityJava(original);

  if (result.status === 'injected' && result.content !== original) {
    fs.writeFileSync(mainActivityPath, result.content, 'utf8');
  }

  return {
    status: result.status,
    mainActivityPath,
  };
}

const MERI_VIBRATION_MARKER = '// meri-vibration-bridge';
const MERI_VIBRATION_SHIM_MARKER = '<!-- meri-vibration-shim -->';
const MERI_VIBRATION_HTML_SHIM =
  `${MERI_VIBRATION_SHIM_MARKER}<script>(function(){try{var orig=typeof navigator!=='undefined'&&typeof navigator.vibrate==='function'?navigator.vibrate.bind(navigator):null;var shim=function(pattern){try{var bridge=window.MeriNativeVibrate;if(bridge){if(pattern===0||(Array.isArray(pattern)&&pattern.length===0)){if(typeof bridge.cancel==='function')bridge.cancel();return true;}var list=Array.isArray(pattern)?pattern:[pattern];var cleaned=[];for(var i=0;i<list.length;i++){var n=Number(list[i]);if(isFinite(n)){cleaned.push(Math.max(0,Math.min(30000,Math.round(n))));}}if(cleaned.length>0&&typeof bridge.vibratePattern==='function'){if(bridge.vibratePattern(cleaned.join(',')))return true;}}}catch(e){}return orig?orig(pattern):false;};if(typeof navigator!=='undefined'){try{Object.defineProperty(navigator,'vibrate',{configurable:true,writable:true,value:shim});}catch(e){navigator.vibrate=shim;}}}catch(err){}})();</script>`;

export function detectProjectVibrationUsage(
  projectSourcePath: string,
  workspaceRoot: string,
  webDir: string
): { detected: boolean; reasons: string[] } {
  const reasons = new Set<string>();
  const scanExts = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.html']);
  const skipDirs = new Set([
    'node_modules',
    '.git',
    'android',
    'ios',
    '.gradle',
    '.next',
    'meri-output',
    'dist-electron',
    '.meri-studio',
  ]);

  const checkPkgDeps = (dir: string) => {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) return;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (all['@capacitor/haptics'] || all['capacitor-haptics']) {
        reasons.add('@capacitor/haptics');
      }
      if (all['@capacitor/local-notifications']) {
        reasons.add('@capacitor/local-notifications');
      }
      if (all['@capacitor/push-notifications']) {
        reasons.add('@capacitor/push-notifications');
      }
    } catch {
      // ignore
    }
  };

  checkPkgDeps(projectSourcePath);
  if (path.resolve(workspaceRoot) !== path.resolve(projectSourcePath)) {
    checkPkgDeps(workspaceRoot);
  }

  const testContent = (content: string) => {
    if (/\bnavigator(?:\?\.)?\.vibrate\b|\bnavigator(?:\?\.)?\[['"]vibrate['"]\]|\bwebkitVibrate\b/.test(content)) {
      reasons.add('navigator.vibrate');
    }
    if (/@capacitor\/haptics\b|\bHaptics\.(?:impact|notification|vibrate|selectionStart|selectionChanged)\b/.test(content)) {
      reasons.add('Capacitor Haptics');
    }
    if (/\bvibrate\s*:\s*(?:\[|true\b|!0\b)|\benableVibration\s*:\s*(?:true\b|!0\b)/.test(content)) {
      reasons.add('notification vibration pattern');
    }
    if (/android\.permission\.VIBRATE/.test(content)) {
      reasons.add('android.permission.VIBRATE');
    }
  };

  const scanRoot = (rootDir: string, maxFiles: number) => {
    if (!fs.existsSync(rootDir)) return;
    let scanned = 0;
    const walk = (dir: string, depth: number) => {
      if (depth > 8 || scanned >= maxFiles || reasons.size >= 3) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (scanned >= maxFiles || reasons.size >= 3) return;
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) {
            walk(full, depth + 1);
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!scanExts.has(ext)) continue;
          try {
            const st = fs.statSync(full);
            if (st.size === 0 || st.size > 4 * 1024 * 1024) continue;
            scanned += 1;
            const content = fs.readFileSync(full, 'utf8');
            testContent(content);
          } catch {
            // ignore
          }
        }
      }
    };
    walk(rootDir, 0);
  };

  scanRoot(projectSourcePath, 500);
  if (reasons.size < 3 && webDir) {
    const cleanWebDir = webDir === '.' || webDir === './' ? '' : webDir;
    if (cleanWebDir) {
      scanRoot(path.join(workspaceRoot, cleanWebDir), 250);
    }
  }

  return {
    detected: reasons.size > 0,
    reasons: Array.from(reasons),
  };
}

export function patchMainActivityVibrationJava(source: string): {
  content: string;
  status: Exclude<AndroidBackButtonHandlerStatus, 'not-applicable'>;
} {
  if (source.includes(MERI_VIBRATION_MARKER)) {
    return { content: source, status: 'already-configured' };
  }
  if (/\bMeriNativeVibrate\b/.test(source) || /\bvibratePattern\s*\(/.test(source)) {
    return { content: source, status: 'preserved-custom' };
  }

  let updated = addMissingImports(
    source,
    [
      'android.content.Context',
      'android.os.Build',
      'android.os.Bundle',
      'android.os.VibrationEffect',
      'android.os.Vibrator',
      'android.webkit.JavascriptInterface',
      'android.webkit.WebView',
      'com.getcapacitor.Bridge',
    ],
    true
  );

  updated = updated.replace(/(class\s+\w+[^{]*)\{\s*\}/, '$1{\n}');

  const hasOnCreate = /\bvoid\s+onCreate\s*\(\s*Bundle\b/.test(updated);
  if (hasOnCreate) {
    if (/super\.onCreate\([^)]*\)\s*;/.test(updated)) {
      updated = updated.replace(
        /(super\.onCreate\([^)]*\)\s*;)/,
        `$1\n        setupMeriVibrationBridge(); ${MERI_VIBRATION_MARKER}`
      );
    } else {
      updated = updated.replace(
        /(\bvoid\s+onCreate\s*\(\s*Bundle\b[^{]*\{)/,
        `$1\n        setupMeriVibrationBridge(); ${MERI_VIBRATION_MARKER}`
      );
    }
  }

  const onCreateSnippet = hasOnCreate
    ? ''
    : `    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setupMeriVibrationBridge(); ${MERI_VIBRATION_MARKER}
    }

`;

  const bridgeSnippet = `${onCreateSnippet}    private static final class MeriVibrationBridge {
        private final Context appContext;

        MeriVibrationBridge(Context appContext) {
            this.appContext = appContext.getApplicationContext();
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public boolean vibratePattern(String csv) {
            try {
                if (csv == null || csv.trim().isEmpty()) {
                    return false;
                }
                String[] parts = csv.split(",");
                long[] webDurations = new long[parts.length];
                for (int i = 0; i < parts.length; i++) {
                    long val = Long.parseLong(parts[i].trim());
                    if (val < 0) val = 0;
                    if (val > 30000) val = 30000;
                    webDurations[i] = val;
                }
                Vibrator vibrator = (Vibrator) appContext.getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator == null || !vibrator.hasVibrator()) {
                    return false;
                }
                if (webDurations.length == 1) {
                    long ms = webDurations[0];
                    if (ms <= 0) {
                        vibrator.cancel();
                        return true;
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        vibrator.vibrate(ms);
                    }
                    return true;
                }
                long[] androidTimings = new long[webDurations.length + 1];
                androidTimings[0] = 0L;
                for (int i = 0; i < webDurations.length; i++) {
                    androidTimings[i + 1] = webDurations[i];
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(androidTimings, -1));
                } else {
                    vibrator.vibrate(androidTimings, -1);
                }
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void cancel() {
            try {
                Vibrator vibrator = (Vibrator) appContext.getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator != null) {
                    vibrator.cancel();
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private void setupMeriVibrationBridge() { ${MERI_VIBRATION_MARKER}
        try {
            Bridge bridge = getBridge();
            WebView webView = bridge != null ? bridge.getWebView() : null;
            if (webView != null) {
                webView.addJavascriptInterface(new MeriVibrationBridge(this), "MeriNativeVibrate");
            }
        } catch (Throwable ignored) {
        }
    }
`;

  const lastBraceIdx = updated.lastIndexOf('}');
  if (lastBraceIdx === -1) {
    return { content: source, status: 'preserved-custom' };
  }

  const beforeClosing = updated.slice(0, lastBraceIdx).replace(/[ \t]*$/, '');
  const prefixNewline = beforeClosing.endsWith('\n') ? '' : '\n';
  updated = `${beforeClosing}${prefixNewline}\n${bridgeSnippet}${updated.slice(lastBraceIdx)}`;
  return { content: updated, status: 'injected' };
}

export function patchMainActivityVibrationKotlin(source: string): {
  content: string;
  status: Exclude<AndroidBackButtonHandlerStatus, 'not-applicable'>;
} {
  if (source.includes(MERI_VIBRATION_MARKER)) {
    return { content: source, status: 'already-configured' };
  }
  if (/\bMeriNativeVibrate\b/.test(source) || /\bfun\s+vibratePattern\s*\(/.test(source)) {
    return { content: source, status: 'preserved-custom' };
  }

  let updated = addMissingImports(
    source,
    [
      'android.content.Context',
      'android.os.Build',
      'android.os.Bundle',
      'android.os.VibrationEffect',
      'android.os.Vibrator',
      'android.webkit.JavascriptInterface',
      'android.webkit.WebView',
      'com.getcapacitor.Bridge',
    ],
    false
  );

  if (/class\s+\w+\s*:[^{\r\n]*\(\s*\)\s*(?:\r?\n|$)/.test(updated)) {
    updated = updated.replace(
      /(class\s+\w+\s*:[^{\r\n]*\(\s*\))[ \t]*(?=\r?\n|$)/,
      '$1 {\n}'
    );
  } else {
    updated = updated.replace(/(class\s+\w+[^{]*)\{\s*\}/, '$1{\n}');
  }

  const hasOnCreate = /\bfun\s+onCreate\s*\(\s*\w+\s*:\s*Bundle\b/.test(updated);
  if (hasOnCreate) {
    if (/super\.onCreate\([^)]*\)/.test(updated)) {
      updated = updated.replace(
        /(super\.onCreate\([^)]*\)[ \t]*;?)/,
        `$1\n        setupMeriVibrationBridge() ${MERI_VIBRATION_MARKER}`
      );
    } else {
      updated = updated.replace(
        /(\bfun\s+onCreate\s*\([^)]*\)[^{]*\{)/,
        `$1\n        setupMeriVibrationBridge() ${MERI_VIBRATION_MARKER}`
      );
    }
  }

  const onCreateSnippet = hasOnCreate
    ? ''
    : `    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setupMeriVibrationBridge() ${MERI_VIBRATION_MARKER}
    }

`;

  const bridgeSnippet = `${onCreateSnippet}    private class MeriVibrationBridge(context: Context) {
        private val appContext: Context = context.applicationContext

        @JavascriptInterface
        @Suppress("DEPRECATION")
        fun vibratePattern(csv: String?): Boolean {
            return try {
                if (csv == null || csv.trim().isEmpty()) {
                    return false
                }
                val parts = csv.split(",")
                val webDurations = LongArray(parts.size)
                for (i in parts.indices) {
                    var value = parts[i].trim().toLong()
                    if (value < 0L) value = 0L
                    if (value > 30000L) value = 30000L
                    webDurations[i] = value
                }
                val vibrator = appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (vibrator == null || !vibrator.hasVibrator()) {
                    return false
                }
                if (webDurations.size == 1) {
                    val ms = webDurations[0]
                    if (ms <= 0L) {
                        vibrator.cancel()
                        return true
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                    } else {
                        vibrator.vibrate(ms)
                    }
                    return true
                }
                val androidTimings = LongArray(webDurations.size + 1)
                androidTimings[0] = 0L
                for (i in webDurations.indices) {
                    androidTimings[i + 1] = webDurations[i]
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(androidTimings, -1))
                } else {
                    vibrator.vibrate(androidTimings, -1)
                }
                true
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        @Suppress("DEPRECATION")
        fun cancel() {
            try {
                val vibrator = appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                vibrator?.cancel()
            } catch (_: Throwable) {
            }
        }
    }

    private fun setupMeriVibrationBridge() { ${MERI_VIBRATION_MARKER}
        try {
            val webView: WebView? = getBridge()?.webView
            webView?.addJavascriptInterface(MeriVibrationBridge(this), "MeriNativeVibrate")
        } catch (_: Throwable) {
        }
    }
`;

  const lastBraceIdx = updated.lastIndexOf('}');
  if (lastBraceIdx === -1) {
    return { content: source, status: 'preserved-custom' };
  }

  const beforeClosing = updated.slice(0, lastBraceIdx).replace(/[ \t]*$/, '');
  const prefixNewline = beforeClosing.endsWith('\n') ? '' : '\n';
  updated = `${beforeClosing}${prefixNewline}\n${bridgeSnippet}${updated.slice(lastBraceIdx)}`;
  return { content: updated, status: 'injected' };
}

export function ensureAndroidVibrationBridge(workspaceRoot: string): {
  status: AndroidBackButtonHandlerStatus;
  mainActivityPath: string | null;
} {
  const mainActivityPath = findMainActivityFile(workspaceRoot);
  if (!mainActivityPath) {
    return { status: 'not-applicable', mainActivityPath: null };
  }

  const original = fs.readFileSync(mainActivityPath, 'utf8');
  const result = mainActivityPath.endsWith('.kt')
    ? patchMainActivityVibrationKotlin(original)
    : patchMainActivityVibrationJava(original);

  if (result.status === 'injected' && result.content !== original) {
    fs.writeFileSync(mainActivityPath, result.content, 'utf8');
  }

  return {
    status: result.status,
    mainActivityPath,
  };
}

export function injectVibrationWebViewShimIntoHtml(htmlPath: string): boolean {
  if (!fs.existsSync(htmlPath) || !fs.statSync(htmlPath).isFile()) {
    return false;
  }
  const orig = fs.readFileSync(htmlPath, 'utf8');
  if (orig.includes(MERI_VIBRATION_SHIM_MARKER)) {
    return false;
  }

  let updated = orig;
  if (/<head(\s[^>]*)?>/i.test(updated)) {
    updated = updated.replace(/<head(\s[^>]*)?>/i, `$&${MERI_VIBRATION_HTML_SHIM}`);
  } else if (/<\/head>/i.test(updated)) {
    updated = updated.replace(/<\/head>/i, `${MERI_VIBRATION_HTML_SHIM}$&`);
  } else if (/<body(\s[^>]*)?>/i.test(updated)) {
    updated = updated.replace(/<body(\s[^>]*)?>/i, `${MERI_VIBRATION_HTML_SHIM}$&`);
  } else {
    updated = `${MERI_VIBRATION_HTML_SHIM}${updated}`;
  }

  if (updated !== orig) {
    fs.writeFileSync(htmlPath, updated, 'utf8');
    return true;
  }
  return false;
}

export function prepareAndroidFilesWithReport(
  project: ProjectRecord,
  config: AndroidPlatformConfig,
  workspaceRoot = project.sourcePath
): PrepareAndroidFilesReport {
  const createdOrUpdated: string[] = [];
  const webDir = config.webDir || project.techInfo.detectedWebDir || 'dist';
  const settings = getSettings();
  const toolchain = resolveEffectiveAndroidToolchain(settings);
  const manualPermissions = resolveEffectiveAndroidPermissions(
    config.permissions,
    config.customPermissions
  );
  const vibrationDetection = detectProjectVibrationUsage(project.sourcePath, workspaceRoot, webDir);
  const configuredPermissions = [...manualPermissions];
  if (vibrationDetection.detected && !configuredPermissions.includes('android.permission.VIBRATE')) {
    configuredPermissions.push('android.permission.VIBRATE');
  }

  let injectedPermissions: string[] = [];
  let removedPermissions: string[] = [];
  let manifestExists = false;
  let backButtonHandlerStatus: AndroidBackButtonHandlerStatus = 'not-applicable';
  let mainActivityPath: string | null = null;
  let copiedNotificationSounds: CopiedNotificationSoundInfo[] = [];
  let firebaseApplied = false;
  let firebaseGoogleServicesSource: string | null = null;
  let vibrationBridgeStatus: AndroidBackButtonHandlerStatus = 'not-applicable';
  let vibrationShimInjected = false;

  const capJsonPath = path.join(workspaceRoot, 'capacitor.config.json');
  const capJson = {
    appId: config.appId,
    appName: config.appName,
    webDir,
    bundledWebRuntime: false,
    plugins: {
      StatusBar: {
        style: config.statusBarStyle === 'light' ? 'LIGHT' : 'DARK',
        overlaysWebView: config.statusBarStyle === 'hidden',
      },
      SplashScreen: {
        launchAutoHide: true,
      },
    },
  };

  fs.writeFileSync(capJsonPath, JSON.stringify(capJson, null, 2), 'utf8');
  createdOrUpdated.push(capJsonPath);

  // Remove stale capacitor.config.ts inside managed workspace if typescript isn't installed so Capacitor CLI uses capacitor.config.json cleanly
  const capTsPath = path.join(workspaceRoot, 'capacitor.config.ts');
  if (
    fs.existsSync(capTsPath) &&
    path.resolve(workspaceRoot) !== path.resolve(project.sourcePath) &&
    !fs.existsSync(path.join(workspaceRoot, 'node_modules', 'typescript'))
  ) {
    fs.rmSync(capTsPath, { force: true });
  }

  // Ensure android/local.properties points to resolved ANDROID_HOME when android/ exists
  const androidDir = path.join(workspaceRoot, 'android');
  const configuredSdk = toolchain.androidHome || '';
  if (fs.existsSync(androidDir) && configuredSdk && fs.existsSync(configuredSdk)) {
    const localPropsPath = path.join(androidDir, 'local.properties');
    const normalizedSdk = configuredSdk.replaceAll('\\', '/');
    fs.writeFileSync(localPropsPath, `sdk.dir=${normalizedSdk}\n`, 'utf8');
    createdOrUpdated.push(localPropsPath);
  }

  // Sync Android native Gradle / Manifest / strings.xml metadata when android/ exists
  const appGradlePath = path.join(workspaceRoot, 'android', 'app', 'build.gradle');
  if (fs.existsSync(appGradlePath)) {
    let gradle = fs.readFileSync(appGradlePath, 'utf8');
    gradle = gradle
      .replace(/applicationId\s+"[^"]*"/, `applicationId ${JSON.stringify(config.appId)}`)
      .replace(/versionCode\s+\d+/, `versionCode ${Math.max(1, Math.floor(config.versionCode))}`)
      .replace(/versionName\s+"[^"]*"/, `versionName ${JSON.stringify(config.versionName)}`);
    fs.writeFileSync(appGradlePath, gradle, 'utf8');
    createdOrUpdated.push(appGradlePath);
  }
  const appGradleKtsPath = path.join(workspaceRoot, 'android', 'app', 'build.gradle.kts');
  if (fs.existsSync(appGradleKtsPath)) {
    let gradleKts = fs.readFileSync(appGradleKtsPath, 'utf8');
    gradleKts = gradleKts
      .replace(/applicationId\s*=\s*"[^"]*"/, `applicationId = ${JSON.stringify(config.appId)}`)
      .replace(/versionCode\s*=\s*\d+/, `versionCode = ${Math.max(1, Math.floor(config.versionCode))}`)
      .replace(/versionName\s*=\s*"[^"]*"/, `versionName = ${JSON.stringify(config.versionName)}`);
    fs.writeFileSync(appGradleKtsPath, gradleKts, 'utf8');
    createdOrUpdated.push(appGradleKtsPath);
  }

  const stringsXmlPath = path.join(
    workspaceRoot,
    'android',
    'app',
    'src',
    'main',
    'res',
    'values',
    'strings.xml'
  );
  if (fs.existsSync(stringsXmlPath)) {
    const safeAppName = escapeXmlText(config.appName || project.name || 'Meri App');
    let stringsXml = fs.readFileSync(stringsXmlPath, 'utf8');
    stringsXml = stringsXml
      .replace(
        /(<string name="app_name">)[\s\S]*?(<\/string>)/,
        `$1${safeAppName}$2`
      )
      .replace(
        /(<string name="title_activity_main">)[\s\S]*?(<\/string>)/,
        `$1${safeAppName}$2`
      );
    fs.writeFileSync(stringsXmlPath, stringsXml, 'utf8');
    createdOrUpdated.push(stringsXmlPath);
  }

  const manifestPath = path.join(
    workspaceRoot,
    'android',
    'app',
    'src',
    'main',
    'AndroidManifest.xml'
  );
  if (fs.existsSync(manifestPath)) {
    manifestExists = true;
    const originalManifest = fs.readFileSync(manifestPath, 'utf8');
    let manifest = originalManifest;
    const orientationVal =
      config.orientation === 'landscape'
        ? 'sensorLandscape'
        : config.orientation === 'portrait'
          ? 'portrait'
          : 'unspecified';
    if (manifest.includes('android:screenOrientation=')) {
      manifest = manifest.replace(
        /android:screenOrientation="[^"]*"/,
        `android:screenOrientation="${orientationVal}"`
      );
    } else {
      manifest = manifest.replace(
        /<activity\s/,
        `<activity android:screenOrientation="${orientationVal}" `
      );
    }

    const permResult = injectAndroidPermissionsIntoManifest(manifest, configuredPermissions);
    manifest = permResult.manifest;
    injectedPermissions = permResult.injectedPermissions;
    removedPermissions = permResult.removedPermissions;

    if (manifest !== originalManifest) {
      fs.writeFileSync(manifestPath, manifest, 'utf8');
    }
    createdOrUpdated.push(manifestPath);
  }

  // Prepare Capacitor assets & sync Android launcher icons when configured
  const resolvedAndroidIcon =
    resolveProjectIconSource(project.sourcePath, config.iconPath) ??
    resolveProjectIconSource(workspaceRoot, config.iconPath);
  if (resolvedAndroidIcon) {
    const iconExt = path.extname(resolvedAndroidIcon).toLowerCase() || '.png';
    const capAssetsDir = path.join(workspaceRoot, 'assets');
    fs.mkdirSync(capAssetsDir, { recursive: true });
    const primaryAssetIcon = path.join(capAssetsDir, `icon${iconExt}`);
    if (path.resolve(resolvedAndroidIcon) !== path.resolve(primaryAssetIcon)) {
      fs.copyFileSync(resolvedAndroidIcon, primaryAssetIcon);
    }
    createdOrUpdated.push(primaryAssetIcon);

    if (iconExt === '.png') {
      const iconOnly = path.join(capAssetsDir, 'icon-only.png');
      const iconFg = path.join(capAssetsDir, 'icon-foreground.png');
      fs.copyFileSync(resolvedAndroidIcon, iconOnly);
      fs.copyFileSync(resolvedAndroidIcon, iconFg);
      createdOrUpdated.push(iconOnly, iconFg);

      const androidResDir = path.join(workspaceRoot, 'android', 'app', 'src', 'main', 'res');
      if (fs.existsSync(androidResDir)) {
        for (const density of [
          'mipmap-mdpi',
          'mipmap-hdpi',
          'mipmap-xhdpi',
          'mipmap-xxhdpi',
          'mipmap-xxxhdpi',
        ]) {
          const densityDir = path.join(androidResDir, density);
          if (fs.existsSync(densityDir)) {
            const launcherTarget = path.join(densityDir, 'ic_launcher.png');
            const roundTarget = path.join(densityDir, 'ic_launcher_round.png');
            const fgTarget = path.join(densityDir, 'ic_launcher_foreground.png');
            fs.copyFileSync(resolvedAndroidIcon, launcherTarget);
            fs.copyFileSync(resolvedAndroidIcon, roundTarget);
            createdOrUpdated.push(launcherTarget, roundTarget);
            if (fs.existsSync(fgTarget)) {
              fs.copyFileSync(resolvedAndroidIcon, fgTarget);
              createdOrUpdated.push(fgTarget);
            }
          }
        }
      }
    }
  }

  // Optional Firebase / Push Notifications (google-services.json)
  if (fs.existsSync(androidDir)) {
    const rootBuildGradle = path.join(androidDir, 'build.gradle');
    const rootBuildGradleKts = path.join(androidDir, 'build.gradle.kts');
    const appBuildGradle = path.join(androidDir, 'app', 'build.gradle');
    const appBuildGradleKts = path.join(androidDir, 'app', 'build.gradle.kts');
    const targetGoogleServices = path.join(androidDir, 'app', 'google-services.json');
    const firebaseMarkerPath = path.join(androidDir, '.meri-firebase-managed');
    const isIsolatedWorkspace = path.resolve(workspaceRoot) !== path.resolve(project.sourcePath);

    if (config.enableFirebase) {
      const gsStatus = resolveGoogleServicesJson(project, config.googleServicesPath, workspaceRoot);
      if (gsStatus.found && gsStatus.resolvedPath) {
        fs.mkdirSync(path.dirname(targetGoogleServices), { recursive: true });
        if (path.resolve(gsStatus.resolvedPath) !== path.resolve(targetGoogleServices)) {
          fs.copyFileSync(gsStatus.resolvedPath, targetGoogleServices);
          fs.writeFileSync(firebaseMarkerPath, gsStatus.resolvedPath, 'utf8');
        }
        firebaseApplied = true;
        firebaseGoogleServicesSource = gsStatus.resolvedPath;
        createdOrUpdated.push(targetGoogleServices);

        if (fs.existsSync(rootBuildGradle)) {
          const rootContent = fs.readFileSync(rootBuildGradle, 'utf8');
          if (!rootContent.includes('com.google.gms:google-services') && !rootContent.includes('com.google.gms.google-services')) {
            let replaced = rootContent.replace(
              /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/,
              `$1\n        classpath 'com.google.gms:google-services:4.4.2' // meri-firebase`
            );
            if (replaced === rootContent && /\bplugins\s*\{/.test(rootContent)) {
              replaced = rootContent.replace(
                /(\bplugins\s*\{)/,
                `$1\n    id 'com.google.gms.google-services' version '4.4.2' apply false // meri-firebase`
              );
            }
            if (replaced !== rootContent) {
              fs.writeFileSync(rootBuildGradle, replaced, 'utf8');
              createdOrUpdated.push(rootBuildGradle);
            }
          }
        } else if (fs.existsSync(rootBuildGradleKts)) {
          const rootKts = fs.readFileSync(rootBuildGradleKts, 'utf8');
          if (!rootKts.includes('com.google.gms:google-services') && !rootKts.includes('com.google.gms.google-services')) {
            let replaced = rootKts.replace(
              /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/,
              `$1\n        classpath("com.google.gms:google-services:4.4.2") // meri-firebase`
            );
            if (replaced === rootKts && /\bplugins\s*\{/.test(rootKts)) {
              replaced = rootKts.replace(
                /(\bplugins\s*\{)/,
                `$1\n    id("com.google.gms.google-services") version "4.4.2" apply false // meri-firebase`
              );
            }
            if (replaced !== rootKts) {
              fs.writeFileSync(rootBuildGradleKts, replaced, 'utf8');
              createdOrUpdated.push(rootBuildGradleKts);
            }
          }
        }

        if (fs.existsSync(appBuildGradle)) {
          let appContent = fs.readFileSync(appBuildGradle, 'utf8');
          if (!appContent.includes('com.google.gms.google-services')) {
            appContent = `${appContent.trimEnd()}\n\napply plugin: 'com.google.gms.google-services' // meri-firebase\n`;
            fs.writeFileSync(appBuildGradle, appContent, 'utf8');
            createdOrUpdated.push(appBuildGradle);
          }
        } else if (fs.existsSync(appBuildGradleKts)) {
          let appKts = fs.readFileSync(appBuildGradleKts, 'utf8');
          if (!appKts.includes('com.google.gms.google-services')) {
            appKts = `${appKts.trimEnd()}\n\napply(plugin = "com.google.gms.google-services") // meri-firebase\n`;
            fs.writeFileSync(appBuildGradleKts, appKts, 'utf8');
            createdOrUpdated.push(appBuildGradleKts);
          }
        }
      }
    } else {
      // Standard Android build: never apply Firebase / Google Services when toggle is OFF
      if ((isIsolatedWorkspace || fs.existsSync(firebaseMarkerPath)) && fs.existsSync(targetGoogleServices)) {
        fs.rmSync(targetGoogleServices, { force: true });
      }
      if (fs.existsSync(firebaseMarkerPath)) {
        fs.rmSync(firebaseMarkerPath, { force: true });
      }
      for (const f of [rootBuildGradle, rootBuildGradleKts, appBuildGradle, appBuildGradleKts]) {
        if (fs.existsSync(f)) {
          const orig = fs.readFileSync(f, 'utf8');
          const stripped = orig
            .replace(/^\s*.*\/\/ meri-firebase\r?\n?/gm, '')
            .replace(/\n{3,}/g, '\n\n');
          if (stripped !== orig) {
            fs.writeFileSync(f, stripped, 'utf8');
          }
        }
      }
    }

    // Universal custom notification sound sync (public/sounds/, public/raw/, public/ -> android/app/src/main/res/raw/)
    copiedNotificationSounds = syncAndroidNotificationSounds(project.sourcePath, workspaceRoot);
    for (const sound of copiedNotificationSounds) {
      createdOrUpdated.push(sound.targetPath);
    }

    const backButtonResult = ensureAndroidBackButtonHandling(workspaceRoot);
    backButtonHandlerStatus = backButtonResult.status;
    mainActivityPath = backButtonResult.mainActivityPath;
    if (backButtonResult.status === 'injected' && backButtonResult.mainActivityPath) {
      createdOrUpdated.push(backButtonResult.mainActivityPath);
    }

    if (vibrationDetection.detected) {
      const vibBridgeResult = ensureAndroidVibrationBridge(workspaceRoot);
      vibrationBridgeStatus = vibBridgeResult.status;
      if (vibBridgeResult.status === 'injected' && vibBridgeResult.mainActivityPath) {
        createdOrUpdated.push(vibBridgeResult.mainActivityPath);
      }

      const webIndexHtml = path.join(workspaceRoot, webDir, 'index.html');
      const capPublicIndexHtml = path.join(
        androidDir,
        'app',
        'src',
        'main',
        'assets',
        'public',
        'index.html'
      );
      if (injectVibrationWebViewShimIntoHtml(webIndexHtml)) {
        vibrationShimInjected = true;
        createdOrUpdated.push(webIndexHtml);
      }
      if (injectVibrationWebViewShimIntoHtml(capPublicIndexHtml)) {
        vibrationShimInjected = true;
        createdOrUpdated.push(capPublicIndexHtml);
      }
    }
  }

  // Never create a keystore automatically if an existing path is expected and missing
  if (config.keystorePath && !fs.existsSync(config.keystorePath)) {
    throw new Error(`Configured Android keystore file was not found: ${config.keystorePath}`);
  }

  return {
    files: createdOrUpdated,
    configuredPermissions,
    injectedPermissions,
    removedPermissions,
    manifestExists,
    backButtonHandlerStatus,
    mainActivityPath,
    copiedNotificationSounds,
    firebaseApplied,
    firebaseGoogleServicesSource,
    vibrationDetected: vibrationDetection.detected,
    vibrationReasons: vibrationDetection.reasons,
    vibrationBridgeStatus,
    vibrationShimInjected,
  };
}

export function prepareAndroidFiles(
  project: ProjectRecord,
  config: AndroidPlatformConfig,
  workspaceRoot = project.sourcePath
): string[] {
  return prepareAndroidFilesWithReport(project, config, workspaceRoot).files;
}

export function prepareAppleFiles(
  project: ProjectRecord,
  platform: 'ios' | 'macos',
  config: ApplePlatformConfig,
  workspaceRoot = project.sourcePath
): string[] {
  const prepDir = path.join(workspaceRoot, 'meri-apple-prep');
  fs.mkdirSync(prepDir, { recursive: true });
  const created: string[] = [];

  let preparedIconPath: string | null = null;
  const resolvedAppleIcon =
    resolveProjectIconSource(project.sourcePath, config.iconPath) ??
    resolveProjectIconSource(workspaceRoot, config.iconPath);
  if (resolvedAppleIcon) {
    const ext = path.extname(resolvedAppleIcon).toLowerCase() || '.png';
    const dest = path.join(prepDir, `app-icon${ext}`);
    fs.copyFileSync(resolvedAppleIcon, dest);
    created.push(dest);
    preparedIconPath = dest;
  }

  const manifestPath = path.join(prepDir, `${platform}-export-prep.json`);
  const payload = {
    platform,
    framework: platform === 'ios' ? 'Capacitor' : 'Electron',
    bundleId: config.bundleId,
    appName: config.appName,
    version: config.version,
    buildNumber: config.buildNumber,
    teamId: config.teamId || 'REQUIRED_ON_MACOS',
    packageFormat: config.packageFormat,
    notarizeReady: config.notarizeReady,
    iconPath: preparedIconPath,
    requirements:
      platform === 'ios'
        ? ['macOS host', 'Xcode 15+', 'CocoaPods', 'Apple Developer Provisioning Profile']
        : ['macOS host', 'Apple Developer ID Certificate', 'xcrun notarytool'],
    preparedAt: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2), 'utf8');
  created.push(manifestPath);

  if (platform === 'ios') {
    const exportPlistPath = path.join(prepDir, 'ExportOptions.plist');
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store</string>
  <key>teamID</key>
  <string>${config.teamId || 'YOUR_TEAM_ID'}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>stripSwiftSymbols</key>
  <true/>
</dict>
</plist>
`;
    fs.writeFileSync(exportPlistPath, plist, 'utf8');
    created.push(exportPlistPath);
  } else {
    const entitlementsPath = path.join(prepDir, 'entitlements.mac.plist');
    const entitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
</dict>
</plist>
`;
    const macBuilderPath = path.join(prepDir, 'electron-builder.mac.meri.json');
    const macConfig = {
      appId: config.bundleId,
      productName: config.appName,
      mac: {
        category: 'public.app-category.utilities',
        target: [config.packageFormat],
        hardenedRuntime: true,
        entitlements: 'meri-apple-prep/entitlements.mac.plist',
        entitlementsInherit: 'meri-apple-prep/entitlements.mac.plist',
      },
    };
    fs.writeFileSync(entitlementsPath, entitlements, 'utf8');
    fs.writeFileSync(macBuilderPath, JSON.stringify(macConfig, null, 2), 'utf8');
    created.push(entitlementsPath, macBuilderPath);
  }

  return created;
}

export function createBuildPlan(
  project: ProjectRecord,
  platform: PlatformId,
  buildMode: BuildMode,
  config: AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig,
  options?: BuildExecutionOptions
): BuildCommandPlan {
  const settings = getSettings();
  const { workspacePath, isIsolated } = resolveEffectiveWorkspacePath(project, buildMode, settings);
  const useLegacyPeerDeps = options?.useLegacyPeerDeps ?? settings.useLegacyPeerDeps;
  const customNpmFlags = parseSafeNpmInstallFlags(
    options?.customNpmInstallFlags ?? settings.customNpmInstallFlags
  );

  const buildNpmInstallArgs = (extraArgs: string[]): string[] => {
    const flags = ['--no-audit', '--no-fund'];
    if (useLegacyPeerDeps && !customNpmFlags.includes('--legacy-peer-deps')) {
      flags.push('--legacy-peer-deps');
    }
    for (const f of customNpmFlags) {
      if (!flags.includes(f)) {
        flags.push(f);
      }
    }
    return ['install', ...flags, ...extraArgs];
  };

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const commands: BuildCommandPlan['commands'] = [];
  const warnings: string[] = [];
  const missingDependencies: string[] = [];

  let canExecuteOnCurrentHost = true;
  let blockerReason: string | null = null;

  if (platform === 'ios' || platform === 'macos') {
    if (process.platform !== 'darwin') {
      canExecuteOnCurrentHost = false;
      blockerReason =
        platform === 'ios'
          ? 'Final iOS/iPadOS IPA compilation requires macOS with Xcode installed. Use Web Build + Config Prep to generate ExportOptions.plist and Capacitor manifests.'
          : 'Final macOS APP/DMG/PKG packaging requires a macOS host environment. Use Web Build + Config Prep to generate macOS packaging manifests.';
    }
  }

  const webDirName =
    platform === 'android'
      ? (config as AndroidPlatformConfig).webDir
      : platform === 'windows'
        ? (config as WindowsPlatformConfig).webDir
        : project.techInfo.detectedWebDir;
  const normalizedWebDir = (webDirName || project.techInfo.detectedWebDir || 'dist').trim() || 'dist';

  if (buildMode === 'prebuilt-native') {
    let prebuiltOk = false;
    try {
      const candidate = resolveConfinedPath(project.sourcePath, normalizedWebDir);
      prebuiltOk =
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isDirectory() &&
        fs.existsSync(path.join(candidate, 'index.html'));
    } catch {
      prebuiltOk = false;
    }
    if (!prebuiltOk) {
      canExecuteOnCurrentHost = false;
      blockerReason = `Pre-built web output folder "${normalizedWebDir}" with index.html was not found inside "${project.sourcePath}". Run "npm run build" first or switch to Full Native Binary.`;
    }
  } else {
    // Install project dependencies if missing inside effective workspace
    if (
      project.techInfo.hasPackageJson &&
      !fs.existsSync(path.join(workspacePath, 'node_modules'))
    ) {
      commands.push({
        stage: 'Installing Dependencies',
        executable: npmBin,
        args: buildNpmInstallArgs([]),
        cwd: workspacePath,
        description: `Install project npm dependencies into local build workspace${useLegacyPeerDeps ? ' (with --legacy-peer-deps)' : ''}.`,
        isLifecycleScript: true,
      });
    }
  }

  const isNativePackagingMode = buildMode === 'full-native' || buildMode === 'prebuilt-native';

  // Add platform packaging packages only if missing and user confirms native packaging build
  if (isNativePackagingMode) {
    if (platform === 'windows') {
      const hasElec = hasProjectDependency(workspacePath, 'electron');
      const hasBuilder = hasProjectDependency(workspacePath, 'electron-builder');
      if (!hasElec || !hasBuilder) {
        const pkgs: string[] = [];
        if (!hasElec) {
          pkgs.push('electron');
          missingDependencies.push('electron');
        }
        if (!hasBuilder) {
          pkgs.push('electron-builder');
          missingDependencies.push('electron-builder');
        }
        commands.push({
          stage: 'Installing Dependencies',
          executable: npmBin,
          args: buildNpmInstallArgs(['--save-dev', ...pkgs]),
          cwd: workspacePath,
          description: `Install missing Windows packaging dependencies (${pkgs.join(', ')}).`,
          isLifecycleScript: true,
        });
      }
    } else if (platform === 'android') {
      const toolchain = resolveEffectiveAndroidToolchain(settings);
      let capMajorTag = '';

      // Match existing @capacitor/core major version from package.json if present
      const refPkgDir = fs.existsSync(path.join(workspacePath, 'package.json'))
        ? workspacePath
        : project.sourcePath;
      const pkgJsonFile = path.join(refPkgDir, 'package.json');
      if (buildMode !== 'prebuilt-native' && fs.existsSync(pkgJsonFile)) {
        try {
          const pkgObj = JSON.parse(fs.readFileSync(pkgJsonFile, 'utf8'));
          const allDeps = { ...(pkgObj.dependencies ?? {}), ...(pkgObj.devDependencies ?? {}) };
          const coreSpec = typeof allDeps['@capacitor/core'] === 'string' ? allDeps['@capacitor/core'] : '';
          const m = coreSpec.match(/(\d+)/);
          if (m) {
            capMajorTag = `@^${m[1]}`;
          }
        } catch {
          // ignore
        }
      }
      if (!capMajorTag) {
        const jdkMajor = detectJavaMajorVersionSync(toolchain.javaHome);
        if (jdkMajor !== null && jdkMajor >= 17 && jdkMajor < 21) {
          // Capacitor 6 compiles cleanly on JDK 17; Capacitor 7+ targets JDK 21
          capMajorTag = '@^6';
        }
      }

      const needCore = !hasProjectDependency(workspacePath, '@capacitor/core');
      const needCli = !hasProjectDependency(workspacePath, '@capacitor/cli');
      const needAndroid = !hasProjectDependency(workspacePath, '@capacitor/android');
      if (needCore || needCli || needAndroid) {
        const pkgs: string[] = [];
        if (needCore) {
          pkgs.push(`@capacitor/core${capMajorTag}`);
          missingDependencies.push('@capacitor/core');
        }
        if (needCli) {
          pkgs.push(`@capacitor/cli${capMajorTag}`);
          missingDependencies.push('@capacitor/cli');
        }
        if (needAndroid) {
          pkgs.push(`@capacitor/android${capMajorTag}`);
          missingDependencies.push('@capacitor/android');
        }
        commands.push({
          stage: 'Installing Dependencies',
          executable: npmBin,
          args: buildNpmInstallArgs(pkgs),
          cwd: workspacePath,
          description: `Install missing Capacitor Android packages (${pkgs.join(', ')}) inside workspace.`,
          isLifecycleScript: true,
        });
      }
    }
  }

  // Web asset build step (skipped in Package Pre-built Web Output mode)
  if (buildMode !== 'prebuilt-native') {
    if (project.techInfo.hasPackageJson && project.techInfo.scripts.build) {
      commands.push({
        stage: 'Building Web Assets',
        executable: npmBin,
        args: ['run', 'build'],
        cwd: workspacePath,
        description: `Run project web build script ("${project.techInfo.scripts.build}").`,
        isLifecycleScript: true,
      });
    } else if (!project.techInfo.hasIndexHtml) {
      canExecuteOnCurrentHost = false;
      blockerReason = 'Project has neither a package.json build script nor an index.html file.';
    }
  }

  if (isNativePackagingMode) {
    if (platform === 'windows') {
      const winCfg = config as WindowsPlatformConfig;
      const targets =
        winCfg.installerType === 'both' ? ['nsis', 'portable'] : [winCfg.installerType];
      commands.push({
        stage: 'Packaging',
        executable: npxBin,
        args: [
          '--no-install',
          'electron-builder',
          '--win',
          ...targets,
          `--${winCfg.arch}`,
          '--config',
          'electron-builder.meri.json',
        ],
        cwd: workspacePath,
        description: `Package Windows ${winCfg.installerType.toUpperCase()} executable via Electron Builder.`,
        isLifecycleScript: true,
      });
      if (process.platform !== 'win32') {
        warnings.push(
          'Current host OS is not Windows. Native NSIS EXE packaging requires Windows (or Wine on Linux).'
        );
      }
    } else if (platform === 'android') {
      const androidCfg = config as AndroidPlatformConfig;
      const probeRoot =
        fs.existsSync(workspacePath) || buildMode === 'prebuilt-native'
          ? workspacePath
          : project.sourcePath;
      const hasCapConfig =
        fs.existsSync(path.join(probeRoot, 'capacitor.config.json')) ||
        (buildMode !== 'prebuilt-native' &&
          fs.existsSync(path.join(probeRoot, 'capacitor.config.ts')));
      if (!hasCapConfig) {
        commands.push({
          stage: 'Preparing Native Project',
          executable: npxBin,
          args: [
            '--no-install',
            'cap',
            'init',
            androidCfg.appName || project.name,
            androidCfg.appId,
            '--web-dir',
            normalizedWebDir,
          ],
          cwd: workspacePath,
          description: 'Initialize Capacitor configuration (npx cap init) inside workspace.',
          isLifecycleScript: true,
        });
      }

      const wrapperName = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
      const androidDirExists = fs.existsSync(path.join(probeRoot, 'android', wrapperName));
      if (!androidDirExists) {
        commands.push({
          stage: 'Preparing Native Project',
          executable: npxBin,
          args: ['--no-install', 'cap', 'add', 'android'],
          cwd: workspacePath,
          description: 'Generate Capacitor Android native project & gradlew.bat wrapper.',
          isLifecycleScript: true,
        });
      }

      commands.push({
        stage: 'Preparing Native Project',
        executable: npxBin,
        args: ['--no-install', 'cap', 'sync', 'android'],
        cwd: workspacePath,
        description: 'Sync compiled web assets and Capacitor plugins into Android project.',
        isLifecycleScript: true,
      });

      const gradleTask =
        androidCfg.buildVariant === 'aab-release'
          ? 'bundleRelease'
          : androidCfg.buildVariant === 'apk-release'
            ? 'assembleRelease'
            : 'assembleDebug';

      if (
        (androidCfg.buildVariant === 'apk-release' ||
          androidCfg.buildVariant === 'aab-release') &&
        !androidCfg.keystorePath
      ) {
        warnings.push(
          'Release variant selected without a keystore path. Signed release output requires an existing .jks/.keystore file.'
        );
      }

      if (androidCfg.enableFirebase) {
        const gsStatus = resolveGoogleServicesJson(
          project,
          androidCfg.googleServicesPath,
          workspacePath
        );
        if (!gsStatus.found) {
          warnings.push(
            'Firebase / Push Notifications is enabled, but google-services.json was not found in the selected path, project root, public/, or android/app/. Standard Android build will continue without Google Services plugin unless you provide google-services.json.'
          );
        } else if (
          gsStatus.packageNames &&
          gsStatus.packageNames.length > 0 &&
          !gsStatus.packageNames.includes(androidCfg.appId.trim())
        ) {
          warnings.push(
            `Package ID mismatch: Android App ID "${androidCfg.appId}" does not match package_name in google-services.json (${gsStatus.packageNames.join(', ')}). Update App ID to match Firebase Console before building.`
          );
        }
      }

      const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
      commands.push({
        stage: 'Compiling',
        executable: gradlew,
        args: [gradleTask, '--no-daemon'],
        cwd: path.join(workspacePath, 'android'),
        description: `Compile Android ${androidCfg.buildVariant.toUpperCase()} via Gradle Wrapper (${gradleTask}).`,
        isLifecycleScript: true,
      });
    }
  }

  return {
    projectId: project.id,
    projectName: project.name,
    platform,
    buildMode,
    effectiveWorkspacePath: workspacePath,
    isIsolatedWorkspace: isIsolated,
    commands,
    warnings,
    missingDependencies,
    autoInstallAvailable: missingDependencies.length > 0,
    canExecuteOnCurrentHost,
    blockerReason,
  };
}

function resolveKeytoolBinary(): string {
  const settings = getSettings();
  const exe = process.platform === 'win32' ? 'keytool.exe' : 'keytool';
  if (settings.javaHome) {
    const candidate = path.join(settings.javaHome, 'bin', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exe;
}

export async function inspectAndroidKeystore(keystorePath: string): Promise<KeystoreInfo> {
  const resolved = path.resolve(keystorePath.trim());
  if (!keystorePath.trim() || !fs.existsSync(resolved)) {
    return {
      exists: false,
      path: resolved,
      valid: false,
      aliases: [],
      summary: 'Keystore file does not exist on disk.',
      error: 'File not found.',
    };
  }
  const stat = fs.statSync(resolved);
  return {
    exists: true,
    path: resolved,
    valid: stat.isFile() && stat.size > 0,
    aliases: [],
    summary: `Keystore file verified (${stat.size} bytes). Enter password at build time to sign.`,
    error: null,
  };
}

export async function generateAndroidKeystore(params: {
  outputPath: string;
  alias: string;
  storePassword: string;
  keyPassword: string;
  commonName: string;
  organization?: string;
}): Promise<KeystoreInfo> {
  const resolved = path.resolve(params.outputPath.trim());
  if (fs.existsSync(resolved)) {
    throw new Error(
      `Refusing to overwrite existing keystore at "${resolved}". Choose a new filename.`
    );
  }
  if (params.storePassword.length < 6 || params.keyPassword.length < 6) {
    throw new Error('Keystore and key passwords must be at least 6 characters.');
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const keytool = resolveKeytoolBinary();
  const dname = `CN=${params.commonName.replace(/[,=]/g, ' ')}, O=${(params.organization || 'Meri App').replace(/[,=]/g, ' ')}`;

  await execFileAsync(
    keytool,
    [
      '-genkeypair',
      '-v',
      '-keystore',
      resolved,
      '-alias',
      params.alias,
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '10000',
      '-storepass',
      params.storePassword,
      '-keypass',
      params.keyPassword,
      '-dname',
      dname,
    ],
    { timeout: 15000, windowsHide: true }
  );

  return {
    exists: true,
    path: resolved,
    valid: true,
    aliases: [params.alias],
    summary: `Created new RSA-2048 keystore with alias "${params.alias}".`,
    error: null,
  };
}
