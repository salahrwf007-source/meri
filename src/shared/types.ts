export type PlatformId = 'android' | 'windows' | 'ios' | 'macos';

export type BuildStatus =
  | 'Queued'
  | 'Preparing'
  | 'Installing Dependencies'
  | 'Building Web Assets'
  | 'Preparing Native Project'
  | 'Compiling'
  | 'Packaging'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export type BuildMode = 'web-verify' | 'full-native' | 'prebuilt-native';

export type DependencyStatus =
  | 'Installed'
  | 'Auto-Managed'
  | 'Not Installed'
  | 'Outdated'
  | 'Configuration Error';

export type LockfileType = 'package-lock.json' | 'yarn.lock' | 'pnpm-lock.yaml' | 'none';

export interface ProjectTechInfo {
  hasPackageJson: boolean;
  packageName: string;
  packageVersion: string;
  framework: string[];
  language: 'TypeScript' | 'JavaScript' | 'Static HTML' | 'Unknown';
  bundler: string;
  lockfile: LockfileType;
  packageManager: 'npm' | 'yarn' | 'pnpm';
  scripts: Record<string, string>;
  hasIndexHtml: boolean;
  detectedWebDir: string;
  hasCapacitor: boolean;
  hasElectron: boolean;
  fileCount: number;
}

export interface CompatibilityCheckItem {
  id: string;
  target: 'general' | 'capacitor' | 'electron';
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  guideId: string;
}

export interface CompatibilityReport {
  capacitorReady: boolean;
  electronReady: boolean;
  overallScore: 'Compatible' | 'Needs Configuration' | 'Incompatible';
  checks: CompatibilityCheckItem[];
  analyzedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  sourcePath: string;
  importType: 'folder' | 'zip' | 'starter';
  sizeBytes: number;
  techInfo: ProjectTechInfo;
  compatibility: CompatibilityReport;
  lastOpenedAt: string;
  createdAt: string;
}

export interface AndroidPlatformConfig {
  appId: string;
  appName: string;
  versionName: string;
  versionCode: number;
  webDir: string;
  buildVariant: 'apk-debug' | 'apk-release' | 'aab-release';
  orientation: 'portrait' | 'landscape' | 'sensor';
  statusBarStyle: 'dark' | 'light' | 'hidden';
  iconPath: string;
  splashPath: string;
  keystorePath: string;
  keyAlias: string;
  hasKeystore: boolean;
  enableFirebase?: boolean;
  googleServicesPath?: string;
  permissions?: string[];
  customPermissions?: string;
}

export interface GoogleServicesStatus {
  found: boolean;
  resolvedPath: string | null;
  source: 'custom' | 'auto-root' | 'auto-public' | 'auto-android' | 'auto-assets' | 'missing';
  message: string;
  packageNames?: string[];
  primaryPackageName?: string | null;
}

export interface WindowsPlatformConfig {
  appId: string;
  appName: string;
  version: string;
  executableName: string;
  webDir: string;
  installerType: 'nsis' | 'portable' | 'both';
  iconPath: string;
  arch: 'x64' | 'arm64';
  perMachine?: boolean;
  allowToChangeInstallationDirectory?: boolean;
  createDesktopShortcut?: boolean;
}

export interface ApplePlatformConfig {
  bundleId: string;
  appName: string;
  version: string;
  buildNumber: string;
  teamId: string;
  packageFormat: 'ipa' | 'app' | 'dmg' | 'pkg';
  iconPath: string;
  notarizeReady: boolean;
}

export interface ProjectPlatformConfig {
  id: string;
  projectId: string;
  platform: PlatformId;
  config: AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig;
  updatedAt: string;
}

export interface ConfigPreset {
  id: string;
  name: string;
  platform: PlatformId;
  description: string;
  config: Partial<AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig>;
  isBuiltIn: boolean;
  createdAt: string;
}

export interface BuildLogEntry {
  timestamp: string;
  stream: 'system' | 'stdout' | 'stderr';
  stage: BuildStatus;
  message: string;
}

export interface BuildDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  title: string;
  detail: string;
  remediationEn: string;
  remediationId: string;
}

export interface BuildExecutionOptions {
  useLegacyPeerDeps?: boolean;
  customNpmInstallFlags?: string;
}

export interface BuildRecord {
  id: string;
  projectId: string;
  projectName: string;
  platform: PlatformId;
  buildMode: BuildMode | string;
  version: string;
  status: BuildStatus;
  stageProgress: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  logPath: string;
  artifactPath: string | null;
  errorSummary: string | null;
  optionsJson?: string | null;
}

export interface ArtifactRecord {
  id: string;
  buildId: string;
  projectId: string;
  projectName: string;
  platform: PlatformId;
  fileName: string;
  fileType: 'apk' | 'aab' | 'exe' | 'app' | 'dmg' | 'pkg' | 'zip';
  filePath: string;
  sizeBytes: number;
  version: string;
  createdAt: string;
  existsOnDisk: boolean;
}

export interface DependencyCheckResult {
  id: string;
  name: string;
  category: 'Core' | 'Android' | 'Windows';
  status: DependencyStatus;
  version: string | null;
  requiredVersion: string;
  executablePath: string | null;
  errorDetail: string | null;
  guideEn: string;
  guideId: string;
  installUrl: string;
}

export interface StudioSettings {
  theme: 'dark' | 'light';
  workspaceDir: string;
  outputDir: string;
  cacheDir: string;
  javaHome: string;
  androidHome: string;
  gradleHome: string;
  confirmLifecycleScripts: boolean;
  offlineCacheEnabled: boolean;
  useLegacyPeerDeps: boolean;
  customNpmInstallFlags: string;
}

export interface CacheStats {
  cacheDir: string;
  npmBytes: number;
  gradleBytes: number;
  electronBytes: number;
  totalBytes: number;
}

export interface KeystoreInfo {
  exists: boolean;
  path: string;
  valid: boolean;
  aliases: string[];
  summary: string;
  error: string | null;
}

export interface DashboardSummary {
  totalProjects: number;
  totalBuilds: number;
  successfulBuilds: number;
  failedBuilds: number;
  recentProjects: ProjectRecord[];
  recentBuilds: BuildRecord[];
  hostPlatform: string;
  hostArch: string;
  isElectronRuntime: boolean;
}

export interface BuildCommandPlan {
  projectId: string;
  projectName: string;
  platform: PlatformId;
  buildMode: BuildMode | string;
  effectiveWorkspacePath: string;
  isIsolatedWorkspace: boolean;
  commands: Array<{
    stage: BuildStatus;
    executable: string;
    args: string[];
    cwd: string;
    description: string;
    isLifecycleScript: boolean;
  }>;
  warnings: string[];
  missingDependencies: string[];
  autoInstallAvailable: boolean;
  canExecuteOnCurrentHost: boolean;
  blockerReason: string | null;
}
