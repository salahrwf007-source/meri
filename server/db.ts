import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ArtifactRecord,
  BuildRecord,
  BuildStatus,
  ConfigPreset,
  PlatformId,
  ProjectPlatformConfig,
  ProjectRecord,
  StudioSettings,
} from '../src/shared/types.ts';

let dbInstance: Database.Database | null = null;

export function getStudioBaseDir(): string {
  const customDir = process.env.MERI_DATA_DIR;
  const base = customDir
    ? path.resolve(customDir)
    : path.resolve(process.cwd(), '.meri-studio');
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function getDefaultDirectories(): {
  baseDir: string;
  workspaceDir: string;
  outputDir: string;
  cacheDir: string;
  logsDir: string;
} {
  const baseDir = getStudioBaseDir();
  const workspaceDir = path.join(baseDir, 'workspaces');
  const outputDir = path.join(baseDir, 'artifacts');
  const cacheDir = path.join(baseDir, 'cache');
  const logsDir = path.join(baseDir, 'logs');

  for (const dir of [workspaceDir, outputDir, cacheDir, logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return { baseDir, workspaceDir, outputDir, cacheDir, logsDir };
}

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  const dirs = getDefaultDirectories();
  const dbPath = path.join(dirs.baseDir, 'meri-studio.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source_path TEXT NOT NULL UNIQUE,
      import_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      tech_info_json TEXT NOT NULL,
      compatibility_json TEXT NOT NULL,
      last_opened_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_configs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, platform),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS builds (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      project_name TEXT NOT NULL,
      platform TEXT NOT NULL,
      build_mode TEXT NOT NULL,
      version TEXT NOT NULL,
      status TEXT NOT NULL,
      stage_progress INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      duration_ms INTEGER,
      log_path TEXT NOT NULL,
      artifact_path TEXT,
      error_summary TEXT
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      build_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      project_name TEXT NOT NULL,
      platform TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      version TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      description TEXT NOT NULL,
      config_json TEXT NOT NULL,
      is_built_in INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  // Safe schema upgrade for build options_json
  const buildColumns = db
    .prepare(`PRAGMA table_info(builds)`)
    .all() as Array<{ name: string }>;
  if (!buildColumns.some((c) => c.name === 'options_json')) {
    db.exec(`ALTER TABLE builds ADD COLUMN options_json TEXT`);
  }

  // Reconcile any orphaned active builds after unexpected restart
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE builds
     SET status = 'Failed',
         finished_at = ?,
         error_summary = COALESCE(error_summary, 'Interrupted because studio process restarted.')
     WHERE status IN ('Queued', 'Preparing', 'Installing Dependencies', 'Building Web Assets', 'Preparing Native Project', 'Compiling', 'Packaging')`
  ).run(now);

  // Seed default settings if absent
  const defaultSettings: Record<string, string> = {
    theme: 'dark',
    workspaceDir: dirs.workspaceDir,
    outputDir: dirs.outputDir,
    cacheDir: dirs.cacheDir,
    javaHome: process.env.JAVA_HOME ?? '',
    androidHome: process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '',
    gradleHome: process.env.GRADLE_HOME ?? '',
    confirmLifecycleScripts: 'true',
    offlineCacheEnabled: 'true',
    useLegacyPeerDeps: 'true',
    customNpmInstallFlags: '',
  };

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`
  );
  const insertPreset = db.prepare(
    `INSERT OR IGNORE INTO presets (id, name, platform, description, config_json, is_built_in, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  );
  const builtInPresets = [
    {
      id: 'preset-android-debug',
      name: 'Android Debug Testing (APK)',
      platform: 'android',
      description: 'Quick debug APK with portrait orientation and dark status bar icons.',
      config: { buildVariant: 'apk-debug', orientation: 'portrait', statusBarStyle: 'dark' },
    },
    {
      id: 'preset-android-playstore',
      name: 'Play Store Release (AAB)',
      platform: 'android',
      description: 'Signed Android App Bundle (AAB) prepared for Google Play release.',
      config: { buildVariant: 'aab-release', orientation: 'sensor', statusBarStyle: 'dark' },
    },
    {
      id: 'preset-win-nsis-x64',
      name: 'Windows Standard Installer (NSIS x64)',
      platform: 'windows',
      description: 'Standard Windows setup wizard with directory selection and desktop shortcut.',
      config: {
        installerType: 'nsis',
        arch: 'x64',
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
      },
    },
    {
      id: 'preset-win-portable-x64',
      name: 'Windows Portable Standalone (EXE)',
      platform: 'windows',
      description: 'Single-file portable executable that runs without installation.',
      config: { installerType: 'portable', arch: 'x64' },
    },
  ];

  const seedTx = db.transaction(() => {
    for (const [k, v] of Object.entries(defaultSettings)) {
      insertSetting.run(k, v);
    }
    for (const p of builtInPresets) {
      insertPreset.run(p.id, p.name, p.platform, p.description, JSON.stringify(p.config), now);
    }
  });
  seedTx();

  dbInstance = db;
  return db;
}

interface ProjectRow {
  id: string;
  name: string;
  source_path: string;
  import_type: 'folder' | 'zip' | 'starter';
  size_bytes: number;
  tech_info_json: string;
  compatibility_json: string;
  last_opened_at: string;
  created_at: string;
}

function mapProjectRow(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    sourcePath: row.source_path,
    importType: row.import_type,
    sizeBytes: row.size_bytes,
    techInfo: JSON.parse(row.tech_info_json),
    compatibility: JSON.parse(row.compatibility_json),
    lastOpenedAt: row.last_opened_at,
    createdAt: row.created_at,
  };
}

export function listProjects(): ProjectRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM projects ORDER BY last_opened_at DESC`)
    .all() as ProjectRow[];
  return rows.map(mapProjectRow);
}

export function getProjectById(id: string): ProjectRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM projects WHERE id = ?`)
    .get(id) as ProjectRow | undefined;
  return row ? mapProjectRow(row) : null;
}

export function getProjectByPath(sourcePath: string): ProjectRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM projects WHERE source_path = ?`)
    .get(sourcePath) as ProjectRow | undefined;
  return row ? mapProjectRow(row) : null;
}

export function upsertProject(project: ProjectRecord): ProjectRecord {
  const db = getDb();
  db.prepare(
    `INSERT INTO projects (id, name, source_path, import_type, size_bytes, tech_info_json, compatibility_json, last_opened_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_path) DO UPDATE SET
       name = excluded.name,
       size_bytes = excluded.size_bytes,
       tech_info_json = excluded.tech_info_json,
       compatibility_json = excluded.compatibility_json,
       last_opened_at = excluded.last_opened_at`
  ).run(
    project.id,
    project.name,
    project.sourcePath,
    project.importType,
    project.sizeBytes,
    JSON.stringify(project.techInfo),
    JSON.stringify(project.compatibility),
    project.lastOpenedAt,
    project.createdAt
  );
  return getProjectByPath(project.sourcePath) ?? project;
}

export function updateProjectTouch(id: string, sizeBytes?: number, techInfoJson?: string, compatJson?: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  if (sizeBytes !== undefined && techInfoJson && compatJson) {
    db.prepare(
      `UPDATE projects SET last_opened_at = ?, size_bytes = ?, tech_info_json = ?, compatibility_json = ? WHERE id = ?`
    ).run(now, sizeBytes, techInfoJson, compatJson, id);
  } else {
    db.prepare(`UPDATE projects SET last_opened_at = ? WHERE id = ?`).run(now, id);
  }
}

export function deleteProjectRecordOnly(id: string): boolean {
  const db = getDb();
  const result = db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
  return result.changes > 0;
}

interface ConfigRow {
  id: string;
  project_id: string;
  platform: PlatformId;
  config_json: string;
  updated_at: string;
}

export function getProjectConfig(projectId: string, platform: PlatformId): ProjectPlatformConfig | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM project_configs WHERE project_id = ? AND platform = ?`)
    .get(projectId, platform) as ConfigRow | undefined;
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    platform: row.platform,
    config: JSON.parse(row.config_json),
    updatedAt: row.updated_at,
  };
}

export function saveProjectConfig(cfg: ProjectPlatformConfig): ProjectPlatformConfig {
  const db = getDb();
  db.prepare(
    `INSERT INTO project_configs (id, project_id, platform, config_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, platform) DO UPDATE SET
       config_json = excluded.config_json,
       updated_at = excluded.updated_at`
  ).run(cfg.id, cfg.projectId, cfg.platform, JSON.stringify(cfg.config), cfg.updatedAt);
  return getProjectConfig(cfg.projectId, cfg.platform) ?? cfg;
}

interface BuildRow {
  id: string;
  project_id: string;
  project_name: string;
  platform: PlatformId;
  build_mode: string;
  version: string;
  status: BuildStatus;
  stage_progress: number;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  log_path: string;
  artifact_path: string | null;
  error_summary: string | null;
  options_json?: string | null;
}

function mapBuildRow(row: BuildRow): BuildRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    platform: row.platform,
    buildMode: row.build_mode,
    version: row.version,
    status: row.status,
    stageProgress: row.stage_progress,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    logPath: row.log_path,
    artifactPath: row.artifact_path,
    errorSummary: row.error_summary,
    optionsJson: row.options_json ?? null,
  };
}

export function insertBuild(build: BuildRecord): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO builds (id, project_id, project_name, platform, build_mode, version, status, stage_progress, started_at, finished_at, duration_ms, log_path, artifact_path, error_summary, options_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    build.id,
    build.projectId,
    build.projectName,
    build.platform,
    build.buildMode,
    build.version,
    build.status,
    build.stageProgress,
    build.startedAt,
    build.finishedAt,
    build.durationMs,
    build.logPath,
    build.artifactPath,
    build.errorSummary,
    build.optionsJson ?? null
  );
}

export function updateBuildProgress(
  id: string,
  status: BuildStatus,
  stageProgress: number,
  extra?: {
    finishedAt?: string;
    durationMs?: number;
    artifactPath?: string | null;
    errorSummary?: string | null;
  }
): void {
  const db = getDb();
  db.prepare(
    `UPDATE builds
     SET status = ?,
         stage_progress = ?,
         finished_at = COALESCE(?, finished_at),
         duration_ms = COALESCE(?, duration_ms),
         artifact_path = COALESCE(?, artifact_path),
         error_summary = COALESCE(?, error_summary)
     WHERE id = ?`
  ).run(
    status,
    stageProgress,
    extra?.finishedAt ?? null,
    extra?.durationMs ?? null,
    extra?.artifactPath ?? null,
    extra?.errorSummary ?? null,
    id
  );
}

export function listBuilds(limit = 100): BuildRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM builds ORDER BY started_at DESC LIMIT ?`)
    .all(limit) as BuildRow[];
  return rows.map(mapBuildRow);
}

export function getBuildById(id: string): BuildRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM builds WHERE id = ?`)
    .get(id) as BuildRow | undefined;
  return row ? mapBuildRow(row) : null;
}

interface ArtifactRow {
  id: string;
  build_id: string;
  project_id: string;
  project_name: string;
  platform: PlatformId;
  file_name: string;
  file_type: ArtifactRecord['fileType'];
  file_path: string;
  size_bytes: number;
  version: string;
  created_at: string;
}

export function insertArtifact(artifact: Omit<ArtifactRecord, 'existsOnDisk'>): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO artifacts (id, build_id, project_id, project_name, platform, file_name, file_type, file_path, size_bytes, version, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    artifact.id,
    artifact.buildId,
    artifact.projectId,
    artifact.projectName,
    artifact.platform,
    artifact.fileName,
    artifact.fileType,
    artifact.filePath,
    artifact.sizeBytes,
    artifact.version,
    artifact.createdAt
  );
}

export function listArtifacts(): ArtifactRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM artifacts ORDER BY created_at DESC`)
    .all() as ArtifactRow[];
  return rows
    .map((row) => ({
      id: row.id,
      buildId: row.build_id,
      projectId: row.project_id,
      projectName: row.project_name,
      platform: row.platform,
      fileName: row.file_name,
      fileType: row.file_type,
      filePath: row.file_path,
      sizeBytes: row.size_bytes,
      version: row.version,
      createdAt: row.created_at,
      existsOnDisk: fs.existsSync(row.file_path),
    }))
    .filter((a) => a.existsOnDisk);
}

export function getArtifactById(id: string): ArtifactRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM artifacts WHERE id = ?`)
    .get(id) as ArtifactRow | undefined;
  if (!row) return null;
  return {
    id: row.id,
    buildId: row.build_id,
    projectId: row.project_id,
    projectName: row.project_name,
    platform: row.platform,
    fileName: row.file_name,
    fileType: row.file_type,
    filePath: row.file_path,
    sizeBytes: row.size_bytes,
    version: row.version,
    createdAt: row.created_at,
    existsOnDisk: fs.existsSync(row.file_path),
  };
}

export function deleteArtifactRecord(id: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM artifacts WHERE id = ?`).run(id);
}

export function getSettings(): StudioSettings {
  const db = getDb();
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const dirs = getDefaultDirectories();
  return {
    theme: map.get('theme') === 'light' ? 'light' : 'dark',
    workspaceDir: map.get('workspaceDir') || dirs.workspaceDir,
    outputDir: map.get('outputDir') || dirs.outputDir,
    cacheDir: map.get('cacheDir') || dirs.cacheDir,
    javaHome: map.get('javaHome') || '',
    androidHome: map.get('androidHome') || '',
    gradleHome: map.get('gradleHome') || '',
    confirmLifecycleScripts: map.get('confirmLifecycleScripts') !== 'false',
    offlineCacheEnabled: map.get('offlineCacheEnabled') !== 'false',
    useLegacyPeerDeps: map.get('useLegacyPeerDeps') !== 'false',
    customNpmInstallFlags: map.get('customNpmInstallFlags') || '',
  };
}

export function updateSettings(partial: Partial<StudioSettings>): StudioSettings {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );
  const tx = db.transaction(() => {
    for (const [key, val] of Object.entries(partial)) {
      if (val !== undefined) {
        stmt.run(key, String(val));
      }
    }
  });
  tx();
  return getSettings();
}

export function getBuildStats(): {
  totalProjects: number;
  totalBuilds: number;
  successfulBuilds: number;
  failedBuilds: number;
} {
  const db = getDb();
  const projCount = (
    db.prepare(`SELECT COUNT(*) as c FROM projects`).get() as { c: number }
  ).c;
  const buildStats = db
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) as success,
         SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) as failed
       FROM builds`
    )
    .get() as { total: number; success: number | null; failed: number | null };

  return {
    totalProjects: projCount,
    totalBuilds: buildStats.total ?? 0,
    successfulBuilds: buildStats.success ?? 0,
    failedBuilds: buildStats.failed ?? 0,
  };
}

interface PresetRow {
  id: string;
  name: string;
  platform: PlatformId;
  description: string;
  config_json: string;
  is_built_in: number;
  created_at: string;
}

export function listPresets(platform?: PlatformId): ConfigPreset[] {
  const db = getDb();
  const rows = (
    platform
      ? db.prepare(`SELECT * FROM presets WHERE platform = ? ORDER BY is_built_in DESC, created_at DESC`).all(platform)
      : db.prepare(`SELECT * FROM presets ORDER BY is_built_in DESC, created_at DESC`).all()
  ) as PresetRow[];

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    platform: r.platform,
    description: r.description,
    config: JSON.parse(r.config_json),
    isBuiltIn: r.is_built_in === 1,
    createdAt: r.created_at,
  }));
}

export function savePreset(preset: ConfigPreset): ConfigPreset {
  const db = getDb();
  db.prepare(
    `INSERT INTO presets (id, name, platform, description, config_json, is_built_in, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       config_json = excluded.config_json`
  ).run(
    preset.id,
    preset.name,
    preset.platform,
    preset.description,
    JSON.stringify(preset.config),
    preset.isBuiltIn ? 1 : 0,
    preset.createdAt
  );
  return preset;
}

export function deletePreset(id: string): boolean {
  const db = getDb();
  const res = db.prepare(`DELETE FROM presets WHERE id = ? AND is_built_in = 0`).run(id);
  return res.changes > 0;
}
