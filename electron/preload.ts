import { contextBridge, ipcRenderer } from 'electron';
import type { MeriDesktopBridge } from './types.d.ts';

const bridge: MeriDesktopBridge = {
  isElectron: true,
  selectFolder: () => ipcRenderer.invoke('meri:dialog:selectFolder') as Promise<string | null>,
  selectFile: (filters) =>
    ipcRenderer.invoke('meri:dialog:selectFile', filters) as Promise<string | null>,
  revealInFolder: (targetPath) =>
    ipcRenderer.invoke('meri:shell:reveal', targetPath) as Promise<boolean>,
  getDashboard: () =>
    ipcRenderer.invoke('meri:dashboard:summary') as ReturnType<MeriDesktopBridge['getDashboard']>,
  listProjects: () =>
    ipcRenderer.invoke('meri:projects:list') as ReturnType<MeriDesktopBridge['listProjects']>,
  importFolder: (folderPath, customName) =>
    ipcRenderer.invoke('meri:projects:importFolder', folderPath, customName) as ReturnType<
      MeriDesktopBridge['importFolder']
    >,
  importZipBytes: (bytes, fileName) =>
    ipcRenderer.invoke('meri:projects:importZip', bytes, fileName) as ReturnType<
      MeriDesktopBridge['importZipBytes']
    >,
  createStarterProject: () =>
    ipcRenderer.invoke('meri:projects:createStarter') as ReturnType<
      MeriDesktopBridge['createStarterProject']
    >,
  openProject: (id) =>
    ipcRenderer.invoke('meri:projects:open', id) as ReturnType<MeriDesktopBridge['openProject']>,
  refreshProject: (id) =>
    ipcRenderer.invoke('meri:projects:refresh', id) as ReturnType<
      MeriDesktopBridge['refreshProject']
    >,
  removeProject: (id) =>
    ipcRenderer.invoke('meri:projects:remove', id) as Promise<boolean>,
  uploadProjectIcon: (projectId, bytes, fileName) =>
    ipcRenderer.invoke('meri:projects:uploadIcon', projectId, bytes, fileName) as ReturnType<
      MeriDesktopBridge['uploadProjectIcon']
    >,
  saveProjectIconFromPath: (projectId, sourcePath) =>
    ipcRenderer.invoke('meri:projects:iconFromPath', projectId, sourcePath) as ReturnType<
      MeriDesktopBridge['saveProjectIconFromPath']
    >,
  getProjectIconPreview: (projectId, iconPath) =>
    ipcRenderer.invoke('meri:projects:iconPreview', projectId, iconPath) as ReturnType<
      MeriDesktopBridge['getProjectIconPreview']
    >,
  uploadProjectGoogleServices: (projectId, bytes, fileName) =>
    ipcRenderer.invoke(
      'meri:projects:uploadGoogleServices',
      projectId,
      bytes,
      fileName
    ) as ReturnType<MeriDesktopBridge['uploadProjectGoogleServices']>,
  saveProjectGoogleServicesFromPath: (projectId, sourcePath) =>
    ipcRenderer.invoke(
      'meri:projects:googleServicesFromPath',
      projectId,
      sourcePath
    ) as ReturnType<MeriDesktopBridge['saveProjectGoogleServicesFromPath']>,
  inspectProjectGoogleServices: (projectId, customPath) =>
    ipcRenderer.invoke(
      'meri:projects:inspectGoogleServices',
      projectId,
      customPath
    ) as ReturnType<MeriDesktopBridge['inspectProjectGoogleServices']>,
  getProjectConfig: (projectId, platform) =>
    ipcRenderer.invoke('meri:configs:get', projectId, platform) as ReturnType<
      MeriDesktopBridge['getProjectConfig']
    >,
  saveProjectConfig: (projectId, platform, config) =>
    ipcRenderer.invoke('meri:configs:save', projectId, platform, config) as ReturnType<
      MeriDesktopBridge['saveProjectConfig']
    >,
  listPresets: (platform) =>
    ipcRenderer.invoke('meri:presets:list', platform) as ReturnType<
      MeriDesktopBridge['listPresets']
    >,
  savePreset: (preset) =>
    ipcRenderer.invoke('meri:presets:save', preset) as ReturnType<MeriDesktopBridge['savePreset']>,
  deletePreset: (id) =>
    ipcRenderer.invoke('meri:presets:delete', id) as Promise<boolean>,
  getBuildPlan: (projectId, platform, buildMode, options) =>
    ipcRenderer.invoke('meri:builds:plan', projectId, platform, buildMode, options) as ReturnType<
      MeriDesktopBridge['getBuildPlan']
    >,
  startBuild: (payload) =>
    ipcRenderer.invoke('meri:builds:start', payload) as ReturnType<
      MeriDesktopBridge['startBuild']
    >,
  cleanRetryBuild: (buildId, confirmedScripts, runtimeSecrets) =>
    ipcRenderer.invoke(
      'meri:builds:cleanRetry',
      buildId,
      confirmedScripts,
      runtimeSecrets
    ) as ReturnType<MeriDesktopBridge['cleanRetryBuild']>,
  cancelBuild: (buildId) =>
    ipcRenderer.invoke('meri:builds:cancel', buildId) as Promise<boolean>,
  listBuilds: () =>
    ipcRenderer.invoke('meri:builds:list') as ReturnType<MeriDesktopBridge['listBuilds']>,
  getBuildLogs: (buildId) =>
    ipcRenderer.invoke('meri:builds:logs', buildId) as ReturnType<
      MeriDesktopBridge['getBuildLogs']
    >,
  getBuildDiagnostics: (buildId) =>
    ipcRenderer.invoke('meri:builds:diagnostics', buildId) as ReturnType<
      MeriDesktopBridge['getBuildDiagnostics']
    >,
  onBuildEvent: (buildId, listener) => {
    const channel = `meri:build-event:${buildId}`;
    const wrapped = (_event: unknown, payload: unknown) => {
      listener((payload ?? {}) as Record<string, unknown>);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  auditDependencies: (activeProjectPath) =>
    ipcRenderer.invoke('meri:deps:audit', activeProjectPath) as ReturnType<
      MeriDesktopBridge['auditDependencies']
    >,
  listArtifacts: () =>
    ipcRenderer.invoke('meri:artifacts:list') as ReturnType<MeriDesktopBridge['listArtifacts']>,
  copyArtifact: (artifactId, destDir) =>
    ipcRenderer.invoke('meri:artifacts:copy', artifactId, destDir) as Promise<string>,
  deleteArtifact: (artifactId) =>
    ipcRenderer.invoke('meri:artifacts:delete', artifactId) as Promise<boolean>,
  zipArtifacts: (artifactIds, label) =>
    ipcRenderer.invoke('meri:artifacts:zip', artifactIds, label) as Promise<string>,
  getSettings: () =>
    ipcRenderer.invoke('meri:settings:get') as ReturnType<MeriDesktopBridge['getSettings']>,
  updateSettings: (partial) =>
    ipcRenderer.invoke('meri:settings:update', partial) as ReturnType<
      MeriDesktopBridge['updateSettings']
    >,
  inspectCache: () =>
    ipcRenderer.invoke('meri:cache:inspect') as ReturnType<MeriDesktopBridge['inspectCache']>,
  clearCache: (target) =>
    ipcRenderer.invoke('meri:cache:clear', target) as ReturnType<
      MeriDesktopBridge['clearCache']
    >,
  inspectKeystore: (keystorePath) =>
    ipcRenderer.invoke('meri:keystore:inspect', keystorePath) as ReturnType<
      MeriDesktopBridge['inspectKeystore']
    >,
  generateKeystore: (params) =>
    ipcRenderer.invoke('meri:keystore:generate', params) as ReturnType<
      MeriDesktopBridge['generateKeystore']
    >,
};

contextBridge.exposeInMainWorld('meriBridge', bridge);
