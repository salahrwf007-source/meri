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

  // 6. package.json explicit IDs or scoped / reverse-domain name
  const pkgPath = path.join(root, 'package.json');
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
            trySetAndroidId(scopedId);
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

export function prepareAndroidFiles(
  project: ProjectRecord,
  config: AndroidPlatformConfig,
  workspaceRoot = project.sourcePath
): string[] {
  const createdOrUpdated: string[] = [];
  const webDir = config.webDir || project.techInfo.detectedWebDir || 'dist';
  const settings = getSettings();
  const toolchain = resolveEffectiveAndroidToolchain(settings);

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
    let manifest = fs.readFileSync(manifestPath, 'utf8');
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
    fs.writeFileSync(manifestPath, manifest, 'utf8');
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
    const isIsolatedWorkspace = path.resolve(workspaceRoot) !== path.resolve(project.sourcePath);

    if (config.enableFirebase) {
      const gsStatus = resolveGoogleServicesJson(project, config.googleServicesPath, workspaceRoot);
      if (gsStatus.found && gsStatus.resolvedPath) {
        fs.mkdirSync(path.dirname(targetGoogleServices), { recursive: true });
        if (path.resolve(gsStatus.resolvedPath) !== path.resolve(targetGoogleServices)) {
          fs.copyFileSync(gsStatus.resolvedPath, targetGoogleServices);
        }
        createdOrUpdated.push(targetGoogleServices);

        if (fs.existsSync(rootBuildGradle)) {
          let rootContent = fs.readFileSync(rootBuildGradle, 'utf8');
          if (!rootContent.includes('com.google.gms:google-services')) {
            const replaced = rootContent.replace(
              /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/,
              `$1\n        classpath 'com.google.gms:google-services:4.4.2' // meri-firebase`
            );
            if (replaced !== rootContent) {
              fs.writeFileSync(rootBuildGradle, replaced, 'utf8');
              createdOrUpdated.push(rootBuildGradle);
            }
          }
        } else if (fs.existsSync(rootBuildGradleKts)) {
          let rootKts = fs.readFileSync(rootBuildGradleKts, 'utf8');
          if (!rootKts.includes('com.google.gms:google-services')) {
            const replaced = rootKts.replace(
              /(buildscript\s*\{[\s\S]*?dependencies\s*\{)/,
              `$1\n        classpath("com.google.gms:google-services:4.4.2") // meri-firebase`
            );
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
      if (isIsolatedWorkspace && fs.existsSync(targetGoogleServices)) {
        fs.rmSync(targetGoogleServices, { force: true });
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
  }

  // Never create a keystore automatically if an existing path is expected and missing
  if (config.keystorePath && !fs.existsSync(config.keystorePath)) {
    throw new Error(`Configured Android keystore file was not found: ${config.keystorePath}`);
  }

  return createdOrUpdated;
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
