import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  archiveArtifactsAsZip,
  copyArtifactToDirectory,
  getVerifiedArtifacts,
  removeArtifact,
} from './server/artifactManager.ts';
import {
  buildEvents,
  cancelBuildJob,
  cleanAndRetryBuildJob,
  getAllBuilds,
  getBuildDiagnostics,
  readBuildLogs,
  startBuildJob,
} from './server/buildEngine.ts';
import { parseSafeNpmInstallFlags } from './server/security.ts';
import {
  deletePreset,
  getArtifactById,
  getBuildById,
  getBuildStats,
  getProjectById,
  getProjectConfig,
  getSettings,
  listPresets,
  savePreset,
  saveProjectConfig,
  updateSettings,
} from './server/db.ts';
import { runDependencyAudit } from './server/dependencyManager.ts';
import { clearOfflineCache, inspectOfflineCache } from './server/diagnostics.ts';
import {
  createBuildPlan,
  generateAndroidKeystore,
  getDefaultPlatformConfig,
  inspectAndroidKeystore,
} from './server/platformAdapters.ts';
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
} from './server/projectManager.ts';
import type {
  BuildExecutionOptions,
  BuildMode,
  ConfigPreset,
  PlatformId,
  ProjectPlatformConfig,
  StudioSettings,
} from './src/shared/types.ts';

const PORT = 3000;
const app = express();
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 150 * 1024 * 1024 },
});

const iconUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const jsonUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

app.get('/api/dashboard', (_req, res) => {
  try {
    const stats = getBuildStats();
    res.json({
      ...stats,
      recentProjects: getAllProjects().slice(0, 5),
      recentBuilds: getAllBuilds(6),
      hostPlatform: process.platform,
      hostArch: process.arch,
      isElectronRuntime: false,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load dashboard' });
  }
});

app.get('/api/projects', (_req, res) => {
  res.json(getAllProjects());
});

app.post('/api/projects/import-folder', (req, res) => {
  try {
    const { folderPath, customName } = req.body as { folderPath?: string; customName?: string };
    if (!folderPath || typeof folderPath !== 'string') {
      res.status(400).json({ error: 'folderPath is required.' });
      return;
    }
    const project = importProjectFromFolder(folderPath, customName);
    res.json(project);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Folder import failed' });
  }
});

app.post('/api/projects/import-zip', upload.single('archive'), (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'ZIP file is required.' });
      return;
    }
    const project = importProjectFromZip(req.file.buffer, req.file.originalname);
    res.json(project);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ZIP import failed' });
  }
});

app.post('/api/projects/starter', (_req, res) => {
  try {
    const project = createSampleStarterProject();
    res.json(project);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create starter project' });
  }
});

app.post('/api/projects/:id/open', (req, res) => {
  try {
    res.json(openProject(req.params.id));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Project not found' });
  }
});

app.post('/api/projects/:id/refresh', (req, res) => {
  try {
    res.json(refreshProjectAnalysis(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Refresh failed' });
  }
});

app.delete('/api/projects/:id', (req, res) => {
  const removed = removeProjectFromList(req.params.id);
  res.json({ removed });
});

app.post('/api/projects/:id/icon', iconUpload.single('icon'), (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Icon image file is required.' });
      return;
    }
    const result = saveProjectIconUpload(
      req.params.id,
      req.file.buffer,
      req.file.originalname
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Icon upload failed' });
  }
});

app.post('/api/projects/:id/icon-from-path', (req, res) => {
  try {
    const { sourcePath } = req.body as { sourcePath?: string };
    if (!sourcePath || typeof sourcePath !== 'string') {
      res.status(400).json({ error: 'sourcePath is required.' });
      return;
    }
    res.json(saveProjectIconFromFile(req.params.id, sourcePath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Icon import failed' });
  }
});

app.get('/api/projects/:id/icon-preview', (req, res) => {
  const iconPath = typeof req.query.path === 'string' ? req.query.path : '';
  res.json(readProjectIconDataUrl(req.params.id, iconPath));
});

app.post('/api/projects/:id/google-services', jsonUpload.single('googleServices'), (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'google-services.json file is required.' });
      return;
    }
    const result = saveProjectGoogleServicesUpload(
      req.params.id,
      req.file.buffer,
      req.file.originalname
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'google-services.json upload failed',
    });
  }
});

app.post('/api/projects/:id/google-services-from-path', (req, res) => {
  try {
    const { sourcePath } = req.body as { sourcePath?: string };
    if (!sourcePath || typeof sourcePath !== 'string') {
      res.status(400).json({ error: 'sourcePath is required.' });
      return;
    }
    res.json(saveProjectGoogleServicesFromFile(req.params.id, sourcePath));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'google-services.json import failed',
    });
  }
});

app.get('/api/projects/:id/google-services-status', (req, res) => {
  const customPath = typeof req.query.path === 'string' ? req.query.path : '';
  res.json(inspectProjectGoogleServices(req.params.id, customPath));
});

app.get('/api/projects/:id/configs/:platform', (req, res) => {
  try {
    const platform = req.params.platform as PlatformId;
    const project = getProjectById(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const existing = getProjectConfig(project.id, platform);
    if (existing) {
      res.json(existing);
      return;
    }
    res.json({
      id: crypto.randomUUID(),
      projectId: project.id,
      platform,
      config: getDefaultPlatformConfig(project, platform),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Config load failed' });
  }
});

app.put('/api/projects/:id/configs/:platform', (req, res) => {
  try {
    const platform = req.params.platform as PlatformId;
    const project = getProjectById(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const config = req.body as ProjectPlatformConfig['config'];
    const saved = saveProjectConfig({
      id: crypto.randomUUID(),
      projectId: project.id,
      platform,
      config,
      updatedAt: new Date().toISOString(),
    });
    res.json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Config save failed' });
  }
});

app.post('/api/builds/plan', (req, res) => {
  try {
    const { projectId, platform, buildMode, options } = req.body as {
      projectId: string;
      platform: PlatformId;
      buildMode: BuildMode;
      options?: BuildExecutionOptions;
    };
    const project = getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const cfg = getProjectConfig(projectId, platform)?.config ?? getDefaultPlatformConfig(project, platform);
    res.json(createBuildPlan(project, platform, buildMode, cfg, options));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Plan generation failed' });
  }
});

app.post('/api/builds', (req, res) => {
  try {
    const { projectId, platform, buildMode, confirmedScripts, runtimeSecrets, options } = req.body as {
      projectId: string;
      platform: PlatformId;
      buildMode: BuildMode;
      confirmedScripts: boolean;
      runtimeSecrets?: string[];
      options?: BuildExecutionOptions;
    };
    const record = startBuildJob({
      projectId,
      platform,
      buildMode,
      confirmedScripts: Boolean(confirmedScripts),
      runtimeSecrets,
      options,
    });
    res.json(record);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Build start failed' });
  }
});

app.post('/api/builds/:id/clean-retry', (req, res) => {
  try {
    const { confirmedScripts, runtimeSecrets } = req.body as {
      confirmedScripts?: boolean;
      runtimeSecrets?: string[];
    };
    const result = cleanAndRetryBuildJob(
      req.params.id,
      Boolean(confirmedScripts),
      runtimeSecrets
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Clean workspace and retry failed',
    });
  }
});

app.post('/api/builds/:id/cancel', (req, res) => {
  const cancelled = cancelBuildJob(req.params.id);
  res.json({ cancelled });
});

app.get('/api/builds', (_req, res) => {
  res.json(getAllBuilds(100));
});

app.get('/api/builds/:id', (req, res) => {
  const build = getBuildById(req.params.id);
  if (!build) {
    res.status(404).json({ error: 'Build not found.' });
    return;
  }
  res.json(build);
});

app.get('/api/builds/:id/logs', (req, res) => {
  res.json(readBuildLogs(req.params.id));
});

app.get('/api/builds/:id/stream', (req, res) => {
  const buildId = req.params.id;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const onUpdate = (payload: Record<string, unknown>) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  buildEvents.on(`build:${buildId}`, onUpdate);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    buildEvents.off(`build:${buildId}`, onUpdate);
  });
});

app.get('/api/dependencies', async (req, res) => {
  try {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const project = projectId ? getProjectById(projectId) : null;
    const results = await runDependencyAudit(project?.sourcePath);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Dependency audit failed' });
  }
});

app.get('/api/artifacts', (_req, res) => {
  res.json(getVerifiedArtifacts());
});

app.get('/api/artifacts/:id/download', (req, res) => {
  const artifact = getArtifactById(req.params.id);
  if (!artifact || !artifact.existsOnDisk) {
    res.status(404).json({ error: 'Artifact file not found on disk.' });
    return;
  }
  res.download(artifact.filePath, artifact.fileName);
});

app.post('/api/artifacts/:id/copy', (req, res) => {
  try {
    const { destDir } = req.body as { destDir?: string };
    if (!destDir) {
      res.status(400).json({ error: 'destDir is required.' });
      return;
    }
    const copiedTo = copyArtifactToDirectory(req.params.id, destDir);
    res.json({ copiedTo });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Copy failed' });
  }
});

app.post('/api/artifacts/zip', async (req, res) => {
  try {
    const { artifactIds, label } = req.body as { artifactIds?: string[]; label?: string };
    const zipPath = await archiveArtifactsAsZip(artifactIds ?? [], label);
    res.download(zipPath, path.basename(zipPath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ZIP creation failed' });
  }
});

app.delete('/api/artifacts/:id', (req, res) => {
  try {
    const deleted = removeArtifact(req.params.id);
    res.json({ deleted });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

app.get('/api/settings', (_req, res) => {
  res.json(getSettings());
});

app.put('/api/settings', (req, res) => {
  try {
    const body = req.body as Partial<StudioSettings>;
    if (body.customNpmInstallFlags !== undefined) {
      parseSafeNpmInstallFlags(body.customNpmInstallFlags);
    }
    const updated = updateSettings(body);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update settings' });
  }
});

app.get('/api/builds/:id/diagnostics', (req, res) => {
  res.json(getBuildDiagnostics(req.params.id));
});

app.get('/api/presets', (req, res) => {
  const platform = typeof req.query.platform === 'string' ? (req.query.platform as PlatformId) : undefined;
  res.json(listPresets(platform));
});

app.post('/api/presets', (req, res) => {
  try {
    const body = req.body as Partial<ConfigPreset>;
    if (!body.name || !body.platform || !body.config) {
      res.status(400).json({ error: 'name, platform, and config are required.' });
      return;
    }
    const saved = savePreset({
      id: body.id || crypto.randomUUID(),
      name: body.name,
      platform: body.platform,
      description: body.description || 'Custom studio configuration preset',
      config: body.config,
      isBuiltIn: false,
      createdAt: body.createdAt || new Date().toISOString(),
    });
    res.json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save preset' });
  }
});

app.delete('/api/presets/:id', (req, res) => {
  res.json({ deleted: deletePreset(req.params.id) });
});

app.get('/api/cache', (_req, res) => {
  res.json(inspectOfflineCache());
});

app.post('/api/cache/clear', (req, res) => {
  const target = (req.body as { target?: 'all' | 'npm' | 'gradle' | 'electron' })?.target ?? 'all';
  res.json(clearOfflineCache(target));
});

app.post('/api/keystore/inspect', async (req, res) => {
  try {
    const { keystorePath } = req.body as { keystorePath?: string };
    res.json(await inspectAndroidKeystore(keystorePath || ''));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Keystore inspection failed' });
  }
});

app.post('/api/keystore/generate', async (req, res) => {
  try {
    const body = req.body as {
      outputPath: string;
      alias: string;
      storePassword: string;
      keyPassword: string;
      commonName: string;
      organization?: string;
    };
    const info = await generateAndroidKeystore(body);
    res.json(info);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Keystore generation failed' });
  }
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!req.path.startsWith('/api/')) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? req.path.endsWith('/icon')
            ? 'Uploaded icon image exceeds the 10 MB limit.'
            : req.path.endsWith('/google-services')
              ? 'Uploaded google-services.json exceeds the 2 MB limit.'
              : 'Uploaded ZIP archive exceeds the 150 MB limit.'
          : err.message;
      res.status(400).json({ error: msg });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request payload.' });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unexpected server error.',
    });
  }
);

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Meri App Builder studio server listening on http://localhost:${PORT}`);
  });
}

void startServer();
