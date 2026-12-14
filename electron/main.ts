import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  archiveArtifactsAsZip,
  copyArtifactToDirectory,
  getVerifiedArtifacts,
  removeArtifact,
} from '../server/artifactManager.ts';
import {
  buildEvents,
  cancelBuildJob,
  cleanAndRetryBuildJob,
  getAllBuilds,
  getBuildDiagnostics,
  readBuildLogs,
  startBuildJob,
} from '../server/buildEngine.ts';
import {
  deletePreset,
  getBuildStats,
  getProjectById,
  getProjectConfig,
  getSettings,
  listPresets,
  savePreset,
  saveProjectConfig,
  updateSettings,
} from '../server/db.ts';
import { runDependencyAudit } from '../server/dependencyManager.ts';
import { clearOfflineCache, inspectOfflineCache } from '../server/diagnostics.ts';
import {
  createBuildPlan,
  generateAndroidKeystore,
  getDefaultPlatformConfig,
  inspectAndroidKeystore,
} from '../server/platformAdapters.ts';
import {
  createSampleStarterProject,
  getAllProjects,
  importProjectFromFolder,
  importProjectFromZip,
  inspectProjectGoogleServices,
  openProject,
  readProjectIconDataUrl,
  refreshProjectAnalysis,
  removeProjectFromList,
  saveProjectGoogleServicesFromFile,
  saveProjectGoogleServicesUpload,
  saveProjectIconFromFile,
  saveProjectIconUpload,
} from '../server/projectManager.ts';
import { parseSafeNpmInstallFlags } from '../server/security.ts';
import type {
  BuildExecutionOptions,
  BuildMode,
  ConfigPreset,
  PlatformId,
  ProjectPlatformConfig,
  StudioSettings,
} from '../src/shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;

function registerIpcHandlers(): void {
  ipcMain.handle('meri:dialog:selectFolder', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select Web Application Source Folder',
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle(
    'meri:dialog:selectFile',
    async (_e, filters?: Array<{ name: string; extensions: string[] }>) => {
      const res = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: filters ?? [{ name: 'All Files', extensions: ['*'] }],
      });
      return res.canceled ? null : res.filePaths[0] ?? null;
    }
  );

  ipcMain.handle('meri:shell:reveal', (_e, targetPath: string) => {
    if (typeof targetPath === 'string' && fs.existsSync(targetPath)) {
      shell.showItemInFolder(path.resolve(targetPath));
      return true;
    }
    return false;
  });

  ipcMain.handle('meri:dashboard:summary', () => {
    const stats = getBuildStats();
    return {
      ...stats,
      recentProjects: getAllProjects().slice(0, 5),
      recentBuilds: getAllBuilds(6),
      hostPlatform: process.platform,
      hostArch: process.arch,
      isElectronRuntime: true,
    };
  });

  ipcMain.handle('meri:projects:list', () => getAllProjects());
  ipcMain.handle('meri:projects:importFolder', (_e, folderPath: string, customName?: string) =>
    importProjectFromFolder(folderPath, customName)
  );
  ipcMain.handle('meri:projects:importZip', (_e, bytes: ArrayBuffer, fileName: string) =>
    importProjectFromZip(Buffer.from(bytes), fileName)
  );
  ipcMain.handle('meri:projects:createStarter', () => createSampleStarterProject());
  ipcMain.handle('meri:projects:open', (_e, id: string) => openProject(id));
  ipcMain.handle('meri:projects:refresh', (_e, id: string) => refreshProjectAnalysis(id));
  ipcMain.handle('meri:projects:remove', (_e, id: string) => removeProjectFromList(id));
  ipcMain.handle(
    'meri:projects:uploadIcon',
    (_e, projectId: string, bytes: ArrayBuffer, fileName: string) =>
      saveProjectIconUpload(projectId, Buffer.from(bytes), fileName)
  );
  ipcMain.handle(
    'meri:projects:iconFromPath',
    (_e, projectId: string, sourcePath: string) =>
      saveProjectIconFromFile(projectId, sourcePath)
  );
  ipcMain.handle(
    'meri:projects:iconPreview',
    (_e, projectId: string, iconPath: string) => readProjectIconDataUrl(projectId, iconPath)
  );
  ipcMain.handle(
    'meri:projects:uploadGoogleServices',
    (_e, projectId: string, bytes: ArrayBuffer, fileName: string) =>
      saveProjectGoogleServicesUpload(projectId, Buffer.from(bytes), fileName)
  );
  ipcMain.handle(
    'meri:projects:googleServicesFromPath',
    (_e, projectId: string, sourcePath: string) =>
      saveProjectGoogleServicesFromFile(projectId, sourcePath)
  );
  ipcMain.handle(
    'meri:projects:inspectGoogleServices',
    (_e, projectId: string, customPath?: string) =>
      inspectProjectGoogleServices(projectId, customPath)
  );

  ipcMain.handle('meri:configs:get', (_e, projectId: string, platform: PlatformId) => {
    const existing = getProjectConfig(projectId, platform);
    if (existing) return existing;
    const project = getProjectById(projectId);
    if (!project) throw new Error('Project not found.');
    return {
      id: crypto.randomUUID(),
      projectId,
      platform,
      config: getDefaultPlatformConfig(project, platform),
      updatedAt: new Date().toISOString(),
    };
  });

  ipcMain.handle(
    'meri:configs:save',
    (_e, projectId: string, platform: PlatformId, config: ProjectPlatformConfig['config']) => {
      return saveProjectConfig({
        id: crypto.randomUUID(),
        projectId,
        platform,
        config,
        updatedAt: new Date().toISOString(),
      });
    }
  );

  ipcMain.handle(
    'meri:builds:plan',
    (
      _e,
      projectId: string,
      platform: PlatformId,
      buildMode: BuildMode,
      options?: BuildExecutionOptions
    ) => {
      const project = getProjectById(projectId);
      if (!project) throw new Error('Project not found.');
      const cfg = getProjectConfig(projectId, platform)?.config ?? getDefaultPlatformConfig(project, platform);
      return createBuildPlan(project, platform, buildMode, cfg, options);
    }
  );

  ipcMain.handle(
    'meri:builds:start',
    (
      _e,
      payload: {
        projectId: string;
        platform: PlatformId;
        buildMode: BuildMode;
        confirmedScripts: boolean;
        runtimeSecrets?: string[];
        options?: BuildExecutionOptions;
      }
    ) => startBuildJob(payload)
  );

  ipcMain.handle(
    'meri:builds:cleanRetry',
    (_e, buildId: string, confirmedScripts: boolean, runtimeSecrets?: string[]) =>
      cleanAndRetryBuildJob(buildId, Boolean(confirmedScripts), runtimeSecrets)
  );

  ipcMain.handle('meri:builds:cancel', (_e, buildId: string) => cancelBuildJob(buildId));
  ipcMain.handle('meri:builds:list', () => getAllBuilds(100));
  ipcMain.handle('meri:builds:logs', (_e, buildId: string) => readBuildLogs(buildId));

  ipcMain.handle('meri:deps:audit', (_e, activeProjectPath?: string) =>
    runDependencyAudit(activeProjectPath)
  );

  ipcMain.handle('meri:artifacts:list', () => getVerifiedArtifacts());
  ipcMain.handle('meri:artifacts:copy', (_e, artifactId: string, destDir: string) =>
    copyArtifactToDirectory(artifactId, destDir)
  );
  ipcMain.handle('meri:artifacts:delete', (_e, artifactId: string) => removeArtifact(artifactId));
  ipcMain.handle('meri:artifacts:zip', (_e, artifactIds: string[], label?: string) =>
    archiveArtifactsAsZip(artifactIds, label)
  );

  ipcMain.handle('meri:settings:get', () => getSettings());
  ipcMain.handle('meri:settings:update', (_e, partial: Partial<StudioSettings>) => {
    if (partial.customNpmInstallFlags !== undefined) {
      parseSafeNpmInstallFlags(partial.customNpmInstallFlags);
    }
    return updateSettings(partial);
  });

  ipcMain.handle('meri:presets:list', (_e, platform?: PlatformId) => listPresets(platform));
  ipcMain.handle('meri:presets:save', (_e, preset: ConfigPreset) => savePreset(preset));
  ipcMain.handle('meri:presets:delete', (_e, id: string) => deletePreset(id));
  ipcMain.handle('meri:builds:diagnostics', (_e, buildId: string) =>
    getBuildDiagnostics(buildId)
  );
  ipcMain.handle('meri:cache:inspect', () => inspectOfflineCache());
  ipcMain.handle(
    'meri:cache:clear',
    (_e, target?: 'all' | 'npm' | 'gradle' | 'electron') => clearOfflineCache(target)
  );
  ipcMain.handle('meri:keystore:inspect', (_e, keystorePath: string) =>
    inspectAndroidKeystore(keystorePath)
  );
  ipcMain.handle(
    'meri:keystore:generate',
    (
      _e,
      params: {
        outputPath: string;
        alias: string;
        storePassword: string;
        keyPassword: string;
        commonName: string;
        organization?: string;
      }
    ) => generateAndroidKeystore(params)
  );

  buildEvents.on('build:any', (payload: Record<string, unknown>) => {
    const buildId = String(payload.buildId ?? '');
    if (mainWindow && !mainWindow.isDestroyed() && buildId) {
      mainWindow.webContents.send(`meri:build-event:${buildId}`, payload);
    }
  });
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: 'Meri App Builder',
    backgroundColor: '#0B1120',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const devUrl = process.env.MERI_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.resolve(__dirname, '../dist/index.html'));
  }
}

app.setName('Meri App Builder');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (!process.env.MERI_DATA_DIR) {
      process.env.MERI_DATA_DIR = path.join(app.getPath('userData'), 'meri-studio-data');
    }
    registerIpcHandlers();
    createMainWindow();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
