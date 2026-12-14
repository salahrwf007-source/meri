import type {
  ArtifactRecord,
  BuildCommandPlan,
  BuildDiagnostic,
  BuildExecutionOptions,
  BuildLogEntry,
  BuildMode,
  BuildRecord,
  CacheStats,
  ConfigPreset,
  DashboardSummary,
  DependencyCheckResult,
  GoogleServicesStatus,
  KeystoreInfo,
  PlatformId,
  ProjectPlatformConfig,
  ProjectRecord,
  StudioSettings,
} from '../src/shared/types.ts';

export interface MeriDesktopBridge {
  isElectron: true;
  selectFolder: () => Promise<string | null>;
  selectFile: (filters?: Array<{ name: string; extensions: string[] }>) => Promise<string | null>;
  revealInFolder: (targetPath: string) => Promise<boolean>;
  getDashboard: () => Promise<DashboardSummary>;
  listProjects: () => Promise<ProjectRecord[]>;
  importFolder: (folderPath: string, customName?: string) => Promise<ProjectRecord>;
  importZipBytes: (bytes: ArrayBuffer, fileName: string) => Promise<ProjectRecord>;
  createStarterProject: () => Promise<ProjectRecord>;
  openProject: (id: string) => Promise<ProjectRecord>;
  refreshProject: (id: string) => Promise<ProjectRecord>;
  removeProject: (id: string) => Promise<boolean>;
  uploadProjectIcon: (
    projectId: string,
    bytes: ArrayBuffer,
    fileName: string
  ) => Promise<{ iconPath: string; fileName: string; previewDataUrl: string }>;
  saveProjectIconFromPath: (
    projectId: string,
    sourcePath: string
  ) => Promise<{ iconPath: string; fileName: string; previewDataUrl: string }>;
  getProjectIconPreview: (
    projectId: string,
    iconPath: string
  ) => Promise<{ exists: boolean; previewDataUrl: string | null }>;
  uploadProjectGoogleServices: (
    projectId: string,
    bytes: ArrayBuffer,
    fileName: string
  ) => Promise<{ filePath: string; fileName: string; status: GoogleServicesStatus }>;
  saveProjectGoogleServicesFromPath: (
    projectId: string,
    sourcePath: string
  ) => Promise<{ filePath: string; fileName: string; status: GoogleServicesStatus }>;
  inspectProjectGoogleServices: (
    projectId: string,
    customPath?: string
  ) => Promise<GoogleServicesStatus>;
  getProjectConfig: (projectId: string, platform: PlatformId) => Promise<ProjectPlatformConfig>;
  saveProjectConfig: (
    projectId: string,
    platform: PlatformId,
    config: ProjectPlatformConfig['config']
  ) => Promise<ProjectPlatformConfig>;
  listPresets: (platform?: PlatformId) => Promise<ConfigPreset[]>;
  savePreset: (preset: ConfigPreset) => Promise<ConfigPreset>;
  deletePreset: (id: string) => Promise<boolean>;
  getBuildPlan: (
    projectId: string,
    platform: PlatformId,
    buildMode: BuildMode,
    options?: BuildExecutionOptions
  ) => Promise<BuildCommandPlan>;
  startBuild: (payload: {
    projectId: string;
    platform: PlatformId;
    buildMode: BuildMode;
    confirmedScripts: boolean;
    runtimeSecrets?: string[];
    options?: BuildExecutionOptions;
  }) => Promise<BuildRecord>;
  cleanRetryBuild: (
    buildId: string,
    confirmedScripts: boolean,
    runtimeSecrets?: string[]
  ) => Promise<{ cleanedWorkspace: string; removed: string[]; build: BuildRecord }>;
  cancelBuild: (buildId: string) => Promise<boolean>;
  listBuilds: () => Promise<BuildRecord[]>;
  getBuildLogs: (buildId: string) => Promise<BuildLogEntry[]>;
  getBuildDiagnostics: (buildId: string) => Promise<BuildDiagnostic[]>;
  onBuildEvent: (
    buildId: string,
    listener: (event: Record<string, unknown>) => void
  ) => () => void;
  auditDependencies: (activeProjectPath?: string) => Promise<DependencyCheckResult[]>;
  listArtifacts: () => Promise<ArtifactRecord[]>;
  copyArtifact: (artifactId: string, destDir: string) => Promise<string>;
  deleteArtifact: (artifactId: string) => Promise<boolean>;
  zipArtifacts: (artifactIds: string[], label?: string) => Promise<string>;
  getSettings: () => Promise<StudioSettings>;
  updateSettings: (partial: Partial<StudioSettings>) => Promise<StudioSettings>;
  inspectCache: () => Promise<CacheStats>;
  clearCache: (target?: 'all' | 'npm' | 'gradle' | 'electron') => Promise<CacheStats>;
  inspectKeystore: (keystorePath: string) => Promise<KeystoreInfo>;
  generateKeystore: (params: {
    outputPath: string;
    alias: string;
    storePassword: string;
    keyPassword: string;
    commonName: string;
    organization?: string;
  }) => Promise<KeystoreInfo>;
}

declare global {
  interface Window {
    meriBridge?: MeriDesktopBridge;
  }
}
