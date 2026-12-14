import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BuildMode,
  CompatibilityCheckItem,
  CompatibilityReport,
  GoogleServicesStatus,
  LockfileType,
  ProjectRecord,
  ProjectTechInfo,
} from '../src/shared/types.ts';
import {
  deleteProjectRecordOnly,
  getDefaultDirectories,
  getProjectById,
  getProjectByPath,
  getSettings,
  listProjects,
  updateProjectTouch,
  upsertProject,
} from './db.ts';
import {
  resolveConfinedPath,
  resolveSafeZipEntryPath,
  sanitizeSlug,
  validateUserProjectDirectory,
} from './security.ts';

function computeDirectoryStats(dirPath: string): { sizeBytes: number; fileCount: number } {
  let sizeBytes = 0;
  let fileCount = 0;
  const ignoreDirs = new Set(['node_modules', '.git', '.gradle', 'dist', 'build', '.next']);

  function walk(current: string, depth: number): void {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) {
          walk(full, depth + 1);
        } else {
          // Count top-level node_modules presence without traversing 50,000 files synchronously
          try {
            const st = fs.statSync(full);
            sizeBytes += st.size;
          } catch {
            // ignore
          }
        }
      } else if (entry.isFile()) {
        fileCount += 1;
        try {
          sizeBytes += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  }

  walk(dirPath, 0);
  return { sizeBytes, fileCount };
}

export function inspectProjectDirectory(projectPath: string): {
  sizeBytes: number;
  techInfo: ProjectTechInfo;
  compatibility: CompatibilityReport;
} {
  const resolved = validateUserProjectDirectory(projectPath);
  const { sizeBytes, fileCount } = computeDirectoryStats(resolved);

  const pkgJsonPath = path.join(resolved, 'package.json');
  const hasPackageJson = fs.existsSync(pkgJsonPath);
  let pkg: {
    name?: string;
    version?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } = {};

  if (hasPackageJson) {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      pkg = {};
    }
  }

  const allDeps: Record<string, string> = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
  };

  const framework: string[] = [];
  if (allDeps.react || allDeps['react-dom']) framework.push('React');
  if (allDeps.vue) framework.push('Vue');
  if (allDeps.svelte) framework.push('Svelte');
  if (allDeps.next) framework.push('Next.js');
  if (allDeps.vite) framework.push('Vite');
  if (allDeps.tailwindcss || allDeps['@tailwindcss/vite']) framework.push('Tailwind CSS');
  if (allDeps['@capacitor/core'] || allDeps['@capacitor/cli']) framework.push('Capacitor');
  if (allDeps.electron || allDeps['electron-builder']) framework.push('Electron');
  if (allDeps.express && !allDeps.vite && !allDeps.react) framework.push('Express Server');

  const hasTsConfig = fs.existsSync(path.join(resolved, 'tsconfig.json'));
  const hasTsDep = Boolean(allDeps.typescript);
  const hasIndexHtml = fs.existsSync(path.join(resolved, 'index.html'));

  let language: ProjectTechInfo['language'] = 'Unknown';
  if (hasTsConfig || hasTsDep) {
    language = 'TypeScript';
  } else if (hasPackageJson) {
    language = 'JavaScript';
  } else if (hasIndexHtml) {
    language = 'Static HTML';
  }

  let bundler = 'None detected';
  if (allDeps.vite || fs.existsSync(path.join(resolved, 'vite.config.ts')) || fs.existsSync(path.join(resolved, 'vite.config.js'))) {
    bundler = 'Vite';
  } else if (allDeps.next) {
    bundler = 'Next.js';
  } else if (allDeps['react-scripts']) {
    bundler = 'Create React App';
  } else if (allDeps.webpack) {
    bundler = 'Webpack';
  } else if (hasIndexHtml) {
    bundler = 'Static Assets';
  }

  let lockfile: LockfileType = 'none';
  let packageManager: ProjectTechInfo['packageManager'] = 'npm';
  if (fs.existsSync(path.join(resolved, 'pnpm-lock.yaml'))) {
    lockfile = 'pnpm-lock.yaml';
    packageManager = 'pnpm';
  } else if (fs.existsSync(path.join(resolved, 'yarn.lock'))) {
    lockfile = 'yarn.lock';
    packageManager = 'yarn';
  } else if (fs.existsSync(path.join(resolved, 'package-lock.json'))) {
    lockfile = 'package-lock.json';
    packageManager = 'npm';
  }

  let detectedWebDir = 'dist';
  if (fs.existsSync(path.join(resolved, 'dist'))) {
    detectedWebDir = 'dist';
  } else if (fs.existsSync(path.join(resolved, 'build'))) {
    detectedWebDir = 'build';
  } else if (fs.existsSync(path.join(resolved, 'out'))) {
    detectedWebDir = 'out';
  } else if (allDeps.next) {
    detectedWebDir = 'out';
  } else if (allDeps['react-scripts']) {
    detectedWebDir = 'build';
  } else if (!hasPackageJson && hasIndexHtml) {
    detectedWebDir = '.';
  }

  const hasCapacitor = Boolean(
    allDeps['@capacitor/core'] ||
      fs.existsSync(path.join(resolved, 'capacitor.config.ts')) ||
      fs.existsSync(path.join(resolved, 'capacitor.config.json'))
  );
  const hasElectron = Boolean(
    allDeps.electron ||
      fs.existsSync(path.join(resolved, 'electron')) ||
      fs.existsSync(path.join(resolved, 'electron-builder.yml'))
  );

  const techInfo: ProjectTechInfo = {
    hasPackageJson,
    packageName: pkg.name || path.basename(resolved),
    packageVersion: pkg.version || '1.0.0',
    framework: framework.length > 0 ? framework : hasIndexHtml ? ['Static Web'] : ['Unclassified'],
    language,
    bundler,
    lockfile,
    packageManager,
    scripts: pkg.scripts ?? {},
    hasIndexHtml,
    detectedWebDir,
    hasCapacitor,
    hasElectron,
    fileCount,
  };

  // Compatibility Audit (Never blindly assumes every web project works out of the box)
  const checks: CompatibilityCheckItem[] = [];

  if (hasPackageJson && techInfo.scripts.build) {
    checks.push({
      id: 'pkg-build-script',
      target: 'general',
      label: 'Web Build Script',
      status: 'pass',
      detail: `Found "build": "${techInfo.scripts.build}" in package.json.`,
      guideId: 'Script build terdeteksi di package.json untuk menghasilkan aset produksi.',
    });
  } else if (!hasPackageJson && hasIndexHtml) {
    checks.push({
      id: 'static-entry',
      target: 'general',
      label: 'Static HTML Entry',
      status: 'warn',
      detail: 'No package.json detected; project will be packaged directly from static index.html.',
      guideId: 'Tidak ada package.json. Proyek akan dikemas langsung sebagai aset HTML statis.',
    });
  } else {
    checks.push({
      id: 'pkg-build-script',
      target: 'general',
      label: 'Web Build Script',
      status: 'fail',
      detail: 'Missing package.json "build" script and root index.html. Packaging cannot produce web assets.',
      guideId: 'Script "build" di package.json atau index.html tidak ditemukan. Tambahkan script build terlebih dahulu.',
    });
  }

  const isNextJs = Boolean(allDeps.next);
  const isPureBackend = Boolean(allDeps.express && !allDeps.vite && !allDeps.react && !hasIndexHtml);

  if (isPureBackend) {
    checks.push({
      id: 'ssr-backend-check',
      target: 'general',
      label: 'Frontend Asset Architecture',
      status: 'fail',
      detail: 'Detected standalone backend server without client web UI bundle. Capacitor requires static frontend assets.',
      guideId: 'Proyek terdeteksi sebagai server backend murni tanpa bundle UI frontend statis.',
    });
  } else if (isNextJs) {
    checks.push({
      id: 'nextjs-export-check',
      target: 'capacitor',
      label: 'Next.js Static Export Check',
      status: 'warn',
      detail: 'Next.js projects require output: "export" in next.config.* for Capacitor APK/AAB packaging.',
      guideId: 'Proyek Next.js memerlukan output: "export" agar menghasilkan folder statis untuk Capacitor.',
    });
  } else {
    checks.push({
      id: 'spa-architecture',
      target: 'general',
      label: 'Frontend Asset Architecture',
      status: 'pass',
      detail: `Client-side ${bundler} structure is suitable for local static bundle packaging.`,
      guideId: 'Struktur aplikasi frontend client-side kompatibel untuk dikemas ke Capacitor dan Electron.',
    });
  }

  // Capacitor compatibility checks
  checks.push({
    id: 'capacitor-config',
    target: 'capacitor',
    label: 'Capacitor Integration',
    status: hasCapacitor ? 'pass' : 'warn',
    detail: hasCapacitor
      ? 'Capacitor configuration or package already present in project.'
      : 'Capacitor not yet configured. Meri App Builder will generate capacitor.config.ts and prepare native Android structure.',
    guideId: hasCapacitor
      ? 'Capacitor sudah terkonfigurasi di proyek ini.'
      : 'Capacitor belum terpasang. Studio akan menyiapkan capacitor.config.ts saat konfigurasi Android.',
  });

  // Electron compatibility checks (base path check for Vite)
  let viteBaseWarn = false;
  for (const cfgFile of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
    const cfgPath = path.join(resolved, cfgFile);
    if (fs.existsSync(cfgPath)) {
      const content = fs.readFileSync(cfgPath, 'utf8');
      if (!content.includes("base: './'") && !content.includes('base: "./"')) {
        viteBaseWarn = true;
      }
      break;
    }
  }

  checks.push({
    id: 'electron-relative-assets',
    target: 'electron',
    label: 'Electron Asset Path Compatibility',
    status: viteBaseWarn ? 'warn' : 'pass',
    detail: viteBaseWarn
      ? 'Vite config uses default "/" base path. Electron file:// loading works best with relative "./" base or custom protocol.'
      : 'Asset paths or Electron wrapper entry are compatible with local desktop loading.',
    guideId: viteBaseWarn
      ? 'Vite memakai base "/". Untuk Electron file://, gunakan base "./" atau protokol khusus saat packaging.'
      : 'Path aset kompatibel untuk dijalankan dalam jendela produksi Electron.',
  });

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');

  const compatibility: CompatibilityReport = {
    capacitorReady: !isPureBackend && !hasFail,
    electronReady: !hasFail,
    overallScore: hasFail
      ? 'Incompatible'
      : hasWarn
        ? 'Needs Configuration'
        : 'Compatible',
    checks,
    analyzedAt: new Date().toISOString(),
  };

  return { sizeBytes, techInfo, compatibility };
}

export function importProjectFromFolder(folderPath: string, customName?: string): ProjectRecord {
  const resolved = validateUserProjectDirectory(folderPath);
  const { sizeBytes, techInfo, compatibility } = inspectProjectDirectory(resolved);
  const existing = getProjectByPath(resolved);
  const now = new Date().toISOString();

  const record: ProjectRecord = {
    id: existing?.id ?? crypto.randomUUID(),
    name: customName?.trim() || existing?.name || techInfo.packageName || path.basename(resolved),
    sourcePath: resolved,
    importType: 'folder',
    sizeBytes,
    techInfo,
    compatibility,
    lastOpenedAt: now,
    createdAt: existing?.createdAt ?? now,
  };

  return upsertProject(record);
}

export function importProjectFromZip(zipBuffer: Buffer, originalFilename: string): ProjectRecord {
  const settings = getSettings();
  const baseWorkspaces = settings.workspaceDir || getDefaultDirectories().workspaceDir;
  fs.mkdirSync(baseWorkspaces, { recursive: true });

  const baseName = path.basename(originalFilename, path.extname(originalFilename));
  const slug = sanitizeSlug(baseName, 'imported-app');
  const targetDir = resolveConfinedPath(baseWorkspaces, `${slug}-${Date.now()}`);
  fs.mkdirSync(targetDir, { recursive: true });

  try {
    const zip = new AdmZip(zipBuffer);
    const entries = zip.getEntries();

    if (entries.length === 0) {
      throw new Error('Uploaded ZIP archive is empty.');
    }

    for (const entry of entries) {
      const destPath = resolveSafeZipEntryPath(targetDir, entry.entryName);
      if (entry.isDirectory) {
        fs.mkdirSync(destPath, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, entry.getData());
      }
    }

    // If ZIP wrapped everything inside a single root folder (like GitHub zip exports), inspect inside it
    let projectRoot = targetDir;
    const topEntries = fs
      .readdirSync(targetDir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('__MACOSX'));
    if (topEntries.length === 1 && topEntries[0].isDirectory()) {
      const nested = path.join(targetDir, topEntries[0].name);
      if (
        fs.existsSync(path.join(nested, 'package.json')) ||
        fs.existsSync(path.join(nested, 'index.html'))
      ) {
        projectRoot = nested;
      }
    }

    const { sizeBytes, techInfo, compatibility } = inspectProjectDirectory(projectRoot);
    const now = new Date().toISOString();

    const record: ProjectRecord = {
      id: crypto.randomUUID(),
      name: techInfo.packageName || baseName,
      sourcePath: projectRoot,
      importType: 'zip',
      sizeBytes,
      techInfo,
      compatibility,
      lastOpenedAt: now,
      createdAt: now,
    };

    return upsertProject(record);
  } catch (err) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    throw err;
  }
}

export function createSampleStarterProject(): ProjectRecord {
  const settings = getSettings();
  const baseWorkspaces = settings.workspaceDir || getDefaultDirectories().workspaceDir;
  fs.mkdirSync(baseWorkspaces, { recursive: true });

  const folderName = `meri-sample-web-${Date.now()}`;
  const projectDir = resolveConfinedPath(baseWorkspaces, folderName);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });

  const pkgJson = {
    name: 'meri-starter-web',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: {
      build: 'node scripts/bundle.mjs',
    },
  };

  fs.mkdirSync(path.join(projectDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify(pkgJson, null, 2));
  fs.writeFileSync(
    path.join(projectDir, 'index.html'),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Meri Starter Web App</title>
  </head>
  <body>
    <main id="app">
      <h1>Meri Starter App</h1>
      <p>Ready for local packaging via Meri App Builder.</p>
    </main>
    <script type="module" src="./src/app.js"></script>
  </body>
</html>
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'src', 'app.js'),
    `console.log('Meri Starter Web App initialized');\n`
  );
  fs.writeFileSync(
    path.join(projectDir, 'scripts', 'bundle.mjs'),
    `import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist');
fs.mkdirSync(path.join(outDir, 'src'), { recursive: true });
fs.copyFileSync('index.html', path.join(outDir, 'index.html'));
fs.copyFileSync(path.join('src', 'app.js'), path.join(outDir, 'src', 'app.js'));
console.log('[meri-starter-web] Built production web assets to ./dist');
`
  );

  const { sizeBytes, techInfo, compatibility } = inspectProjectDirectory(projectDir);
  const now = new Date().toISOString();

  return upsertProject({
    id: crypto.randomUUID(),
    name: 'meri-starter-web',
    sourcePath: projectDir,
    importType: 'starter',
    sizeBytes,
    techInfo,
    compatibility,
    lastOpenedAt: now,
    createdAt: now,
  });
}

export function refreshProjectAnalysis(id: string): ProjectRecord {
  const existing = getProjectById(id);
  if (!existing) {
    throw new Error('Project not found.');
  }
  const { sizeBytes, techInfo, compatibility } = inspectProjectDirectory(existing.sourcePath);
  updateProjectTouch(
    id,
    sizeBytes,
    JSON.stringify(techInfo),
    JSON.stringify(compatibility)
  );
  return getProjectById(id) ?? existing;
}

export function openProject(id: string): ProjectRecord {
  const existing = getProjectById(id);
  if (!existing) {
    throw new Error('Project not found.');
  }
  updateProjectTouch(id);
  return getProjectById(id) ?? existing;
}

export function removeProjectFromList(id: string): boolean {
  // Intentionally removes database record ONLY; never deletes user's source files
  return deleteProjectRecordOnly(id);
}

export function getAllProjects(): ProjectRecord[] {
  return listProjects();
}

const ALLOWED_ICON_EXTENSIONS = new Set(['.png', '.ico', '.jpg', '.jpeg', '.webp']);

function validateIconExtension(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (!ALLOWED_ICON_EXTENSIONS.has(ext)) {
    throw new Error('Unsupported icon format. Please upload a PNG, ICO, JPG, or WEBP image.');
  }
  return ext;
}

function getIconMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

export function saveProjectIconUpload(
  projectId: string,
  buffer: Buffer,
  originalFilename: string
): { iconPath: string; fileName: string; previewDataUrl: string } {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded icon file is empty.');
  }
  if (buffer.length > 10 * 1024 * 1024) {
    throw new Error('Icon file exceeds the 10 MB limit.');
  }

  const ext = validateIconExtension(originalFilename || 'icon.png');
  const assetsDir = resolveConfinedPath(project.sourcePath, 'meri-assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  const baseSlug = sanitizeSlug(
    path.basename(originalFilename, path.extname(originalFilename)),
    'app-icon'
  );
  const fileName = `${baseSlug}${ext}`;
  const destPath = resolveConfinedPath(assetsDir, fileName);
  fs.writeFileSync(destPath, buffer);

  const previewDataUrl = `data:${getIconMimeType(ext)};base64,${buffer.toString('base64')}`;
  return { iconPath: destPath, fileName, previewDataUrl };
}

export function saveProjectIconFromFile(
  projectId: string,
  sourceFilePath: string
): { iconPath: string; fileName: string; previewDataUrl: string } {
  const resolvedSource = path.resolve(sourceFilePath.trim());
  if (!sourceFilePath.trim() || !fs.existsSync(resolvedSource)) {
    throw new Error('Selected icon file does not exist on disk.');
  }
  const stat = fs.statSync(resolvedSource);
  if (!stat.isFile()) {
    throw new Error('Selected icon path is not a file.');
  }
  if (stat.size > 10 * 1024 * 1024) {
    throw new Error('Icon file exceeds the 10 MB limit.');
  }
  const buffer = fs.readFileSync(resolvedSource);
  return saveProjectIconUpload(projectId, buffer, path.basename(resolvedSource));
}

export function readProjectIconDataUrl(
  projectId: string,
  iconPath: string
): { exists: boolean; previewDataUrl: string | null } {
  const project = getProjectById(projectId);
  const trimmed = iconPath.trim();
  if (!project || !trimmed) {
    return { exists: false, previewDataUrl: null };
  }

  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(project.sourcePath, trimmed);

  let safePath: string;
  try {
    safePath = resolveConfinedPath(project.sourcePath, path.relative(project.sourcePath, candidate));
  } catch {
    return { exists: false, previewDataUrl: null };
  }

  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    return { exists: false, previewDataUrl: null };
  }

  const ext = path.extname(safePath).toLowerCase();
  if (!ALLOWED_ICON_EXTENSIONS.has(ext)) {
    return { exists: false, previewDataUrl: null };
  }

  const buf = fs.readFileSync(safePath);
  return {
    exists: true,
    previewDataUrl: `data:${getIconMimeType(ext)};base64,${buf.toString('base64')}`,
  };
}

function extractGoogleServicesPackageNames(parsed: unknown): string[] {
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as { client?: unknown };
  if (!Array.isArray(obj.client)) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of obj.client) {
    if (!item || typeof item !== 'object') continue;
    const clientObj = item as {
      client_info?: { android_client_info?: { package_name?: unknown } };
      android_client_info?: { package_name?: unknown };
    };
    const candidates = [
      clientObj.client_info?.android_client_info?.package_name,
      clientObj.android_client_info?.package_name,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          result.push(trimmed);
        }
      }
    }
  }

  return result;
}

function readGoogleServicesPackageNamesFromFile(filePath: string): string[] {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return extractGoogleServicesPackageNames(parsed);
  } catch {
    return [];
  }
}

function validateGoogleServicesBuffer(buffer: Buffer): string[] {
  if (!buffer || buffer.length === 0) {
    throw new Error('Selected google-services.json file is empty.');
  }
  if (buffer.length > 2 * 1024 * 1024) {
    throw new Error('google-services.json exceeds the 2 MB limit.');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('Invalid google-services.json: file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || (!parsed.project_info && !parsed.client)) {
    throw new Error(
      'Invalid google-services.json format: missing "project_info" or "client" fields from Firebase Console.'
    );
  }
  return extractGoogleServicesPackageNames(parsed);
}

export function resolveGoogleServicesJson(
  project: ProjectRecord,
  customPath?: string,
  extraRoot?: string
): GoogleServicesStatus {
  const buildFoundStatus = (
    resolvedPath: string,
    source: GoogleServicesStatus['source'],
    message: string
  ): GoogleServicesStatus => {
    const packageNames = readGoogleServicesPackageNamesFromFile(resolvedPath);
    return {
      found: true,
      resolvedPath,
      source,
      message,
      packageNames,
      primaryPackageName: packageNames[0] ?? null,
    };
  };

  const trimmed = (customPath ?? '').trim();
  if (trimmed) {
    const candidates = path.isAbsolute(trimmed)
      ? [path.resolve(trimmed)]
      : [
          path.resolve(project.sourcePath, trimmed),
          ...(extraRoot ? [path.resolve(extraRoot, trimmed)] : []),
        ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return buildFoundStatus(
          candidate,
          'custom',
          `Using selected google-services.json: ${candidate}`
        );
      }
    }
    return {
      found: false,
      resolvedPath: null,
      source: 'missing',
      message: `Selected google-services.json path was not found: ${trimmed}`,
      packageNames: [],
      primaryPackageName: null,
    };
  }

  const managedAssetCandidate = path.join(
    getManagedWorkspaceBase(),
    'meri-project-assets',
    project.id,
    'google-services.json'
  );
  if (fs.existsSync(managedAssetCandidate) && fs.statSync(managedAssetCandidate).isFile()) {
    return buildFoundStatus(
      managedAssetCandidate,
      'auto-assets',
      `Using uploaded google-services.json: ${managedAssetCandidate}`
    );
  }

  const roots = [project.sourcePath];
  if (extraRoot && path.resolve(extraRoot) !== path.resolve(project.sourcePath)) {
    roots.push(extraRoot);
  }

  const relChecks: Array<{ rel: string; source: GoogleServicesStatus['source'] }> = [
    { rel: 'google-services.json', source: 'auto-root' },
    { rel: path.join('public', 'google-services.json'), source: 'auto-public' },
    { rel: path.join('android', 'app', 'google-services.json'), source: 'auto-android' },
    { rel: path.join('meri-assets', 'google-services.json'), source: 'auto-assets' },
  ];

  for (const root of roots) {
    for (const check of relChecks) {
      const candidate = path.join(root, check.rel);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return buildFoundStatus(
          candidate,
          check.source,
          `Auto-detected google-services.json at ${check.rel}`
        );
      }
    }
  }

  return {
    found: false,
    resolvedPath: null,
    source: 'missing',
    message:
      'google-services.json not found in project root, public/, or android/app/. Upload or select your Firebase google-services.json file.',
    packageNames: [],
    primaryPackageName: null,
  };
}

export function inspectProjectGoogleServices(
  projectId: string,
  customPath?: string
): GoogleServicesStatus {
  const project = getProjectById(projectId);
  if (!project) {
    return {
      found: false,
      resolvedPath: null,
      source: 'missing',
      message: 'Project not found.',
      packageNames: [],
      primaryPackageName: null,
    };
  }
  return resolveGoogleServicesJson(project, customPath);
}

export function saveProjectGoogleServicesUpload(
  projectId: string,
  buffer: Buffer,
  originalFilename: string
): { filePath: string; fileName: string; status: GoogleServicesStatus } {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  const ext = path.extname(originalFilename || 'google-services.json').toLowerCase();
  if (ext !== '.json') {
    throw new Error('Please select a valid .json file (google-services.json).');
  }
  const packageNames = validateGoogleServicesBuffer(buffer);

  // Never mutate user's original folder for folder-imported projects
  const targetDir =
    project.importType === 'folder'
      ? resolveConfinedPath(getManagedWorkspaceBase(), path.join('meri-project-assets', project.id))
      : resolveConfinedPath(project.sourcePath, 'meri-assets');
  fs.mkdirSync(targetDir, { recursive: true });

  const destPath = resolveConfinedPath(targetDir, 'google-services.json');
  fs.writeFileSync(destPath, buffer);

  return {
    filePath: destPath,
    fileName: 'google-services.json',
    status: {
      found: true,
      resolvedPath: destPath,
      source: 'custom',
      message: `Loaded google-services.json (${buffer.length} bytes)`,
      packageNames,
      primaryPackageName: packageNames[0] ?? null,
    },
  };
}

export function saveProjectGoogleServicesFromFile(
  projectId: string,
  sourceFilePath: string
): { filePath: string; fileName: string; status: GoogleServicesStatus } {
  const resolvedSource = path.resolve(sourceFilePath.trim());
  if (!sourceFilePath.trim() || !fs.existsSync(resolvedSource)) {
    throw new Error('Selected google-services.json file does not exist on disk.');
  }
  const stat = fs.statSync(resolvedSource);
  if (!stat.isFile()) {
    throw new Error('Selected path is not a file.');
  }
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error('google-services.json exceeds the 2 MB limit.');
  }
  const buffer = fs.readFileSync(resolvedSource);
  return saveProjectGoogleServicesUpload(projectId, buffer, path.basename(resolvedSource));
}

function getManagedWorkspaceBase(settings = getSettings()): string {
  const base = path.resolve(settings.workspaceDir || getDefaultDirectories().workspaceDir);
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function resolveEffectiveWorkspacePath(
  project: ProjectRecord,
  buildMode: BuildMode | string,
  settings = getSettings()
): { workspacePath: string; isIsolated: boolean } {
  const managedBase = getManagedWorkspaceBase(settings);
  const slug = sanitizeSlug(project.name, 'app');
  const shortId = project.id.slice(0, 8);

  if (buildMode === 'prebuilt-native') {
    const prebuiltDir = resolveConfinedPath(managedBase, `prebuilt-${slug}-${shortId}`);
    return { workspacePath: prebuiltDir, isIsolated: true };
  }

  if (project.importType === 'folder') {
    const stagingDir = resolveConfinedPath(managedBase, `staging-${slug}-${shortId}`);
    return { workspacePath: stagingDir, isIsolated: true };
  }

  // ZIP / starter projects are already extracted inside managedBase
  try {
    const confined = resolveConfinedPath(
      managedBase,
      path.relative(managedBase, path.resolve(project.sourcePath))
    );
    return { workspacePath: confined, isIsolated: false };
  } catch {
    const stagingDir = resolveConfinedPath(managedBase, `staging-${slug}-${shortId}`);
    return { workspacePath: stagingDir, isIsolated: true };
  }
}

function copyFilteredDirectory(
  srcDir: string,
  destDir: string,
  skipTopLevelNames: Set<string>,
  skipRecursiveNames: Set<string>
): void {
  fs.mkdirSync(destDir, { recursive: true });

  function walk(currSrc: string, currDest: string, depth: number): void {
    const entries = fs.readdirSync(currSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (depth === 0 && skipTopLevelNames.has(entry.name)) continue;
      if (skipRecursiveNames.has(entry.name)) continue;

      const srcPath = path.join(currSrc, entry.name);
      const destPath = path.join(currDest, entry.name);

      if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        walk(srcPath, destPath, depth + 1);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }

  walk(srcDir, destDir, 0);
}

function ensureMinimalPackageJson(targetDir: string, project: ProjectRecord): void {
  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) return;
  const minimal = {
    name: sanitizeSlug(project.name, 'meri-app'),
    version: project.techInfo.packageVersion || '1.0.0',
    private: true,
    type: 'module',
  };
  fs.writeFileSync(pkgPath, JSON.stringify(minimal, null, 2), 'utf8');
}

export function syncManagedBuildWorkspace(
  project: ProjectRecord,
  buildMode: BuildMode | string,
  webDir: string,
  settings = getSettings()
): { workspacePath: string; isIsolated: boolean } {
  const { workspacePath, isIsolated } = resolveEffectiveWorkspacePath(project, buildMode, settings);
  fs.mkdirSync(workspacePath, { recursive: true });

  if (buildMode === 'prebuilt-native') {
    const normalizedWebDir = (webDir || project.techInfo.detectedWebDir || 'dist').trim() || 'dist';
    if (normalizedWebDir === '.' || normalizedWebDir === './') {
      copyFilteredDirectory(
        project.sourcePath,
        workspacePath,
        new Set(['node_modules', '.git', 'meri-output', 'package-lock.json', 'package.json']),
        new Set(['node_modules', '.git', '.gradle'])
      );
    } else {
      const srcWebDir = resolveConfinedPath(project.sourcePath, normalizedWebDir);
      if (!fs.existsSync(srcWebDir) || !fs.statSync(srcWebDir).isDirectory()) {
        throw new Error(
          `Pre-built web folder "${normalizedWebDir}" was not found inside "${project.sourcePath}".`
        );
      }
      const destWebDir = resolveConfinedPath(workspacePath, normalizedWebDir);
      fs.rmSync(destWebDir, { recursive: true, force: true });
      fs.cpSync(srcWebDir, destWebDir, { recursive: true, force: true });

      for (const extraDir of ['meri-assets', 'assets']) {
        const srcExtra = path.join(project.sourcePath, extraDir);
        if (fs.existsSync(srcExtra)) {
          fs.cpSync(srcExtra, path.join(workspacePath, extraDir), { recursive: true, force: true });
        }
      }
    }

    // Write clean packaging-only package.json (strips project web devDependencies/dependencies so npm won't fail on web peer deps)
    const pkgPath = path.join(workspacePath, 'package.json');
    let existingPackagingDeps: Record<string, string> = {};
    let existingPackagingDevDeps: Record<string, string> = {};
    if (fs.existsSync(pkgPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        for (const k of ['@capacitor/core', '@capacitor/cli', '@capacitor/android']) {
          if (prev.dependencies?.[k]) existingPackagingDeps[k] = prev.dependencies[k];
        }
        for (const k of ['electron', 'electron-builder']) {
          if (prev.devDependencies?.[k]) existingPackagingDevDeps[k] = prev.devDependencies[k];
        }
      } catch {
        // ignore
      }
    }
    const cleanPkg = {
      name: sanitizeSlug(project.name, 'meri-app'),
      version: project.techInfo.packageVersion || '1.0.0',
      private: true,
      type: 'module',
      ...(Object.keys(existingPackagingDeps).length > 0 ? { dependencies: existingPackagingDeps } : {}),
      ...(Object.keys(existingPackagingDevDeps).length > 0
        ? { devDependencies: existingPackagingDevDeps }
        : {}),
    };
    fs.writeFileSync(pkgPath, JSON.stringify(cleanPkg, null, 2), 'utf8');
    return { workspacePath, isIsolated: true };
  }

  if (isIsolated && path.resolve(workspacePath) !== path.resolve(project.sourcePath)) {
    const lockCleanedMarker = path.join(workspacePath, '.meri-lock-cleaned');
    const skipTop = new Set([
      'node_modules',
      '.git',
      'meri-output',
      'electron-meri',
      'electron-builder.meri.json',
      'meri-apple-prep',
    ]);
    if (fs.existsSync(lockCleanedMarker)) {
      skipTop.add('package-lock.json');
    }
    copyFilteredDirectory(
      project.sourcePath,
      workspacePath,
      skipTop,
      new Set(['node_modules', '.git', '.gradle'])
    );
  }

  ensureMinimalPackageJson(workspacePath, project);
  return { workspacePath, isIsolated };
}

export function cleanManagedBuildWorkspace(
  project: ProjectRecord,
  buildMode: BuildMode | string,
  settings = getSettings()
): { workspacePath: string; removed: string[] } {
  const managedBase = getManagedWorkspaceBase(settings);
  const { workspacePath } = resolveEffectiveWorkspacePath(project, buildMode, settings);

  // Strict guard: NEVER clean inside user's original local folder
  if (
    project.importType === 'folder' &&
    path.resolve(workspacePath) === path.resolve(project.sourcePath)
  ) {
    throw new Error('Refusing to modify user original folder during workspace clean.');
  }

  // Ensure workspacePath is strictly confined inside Meri's managed workspace directory
  const safeWorkspace = resolveConfinedPath(
    managedBase,
    path.relative(managedBase, path.resolve(workspacePath))
  );
  fs.mkdirSync(safeWorkspace, { recursive: true });

  const removed: string[] = [];
  for (const targetName of ['node_modules', 'package-lock.json']) {
    const targetPath = resolveConfinedPath(safeWorkspace, targetName);
    if (fs.existsSync(targetPath)) {
      fs.rmSync(targetPath, { recursive: true, force: true });
      removed.push(targetPath);
    }
  }

  if (project.importType === 'folder') {
    fs.writeFileSync(path.join(safeWorkspace, '.meri-lock-cleaned'), new Date().toISOString(), 'utf8');
  }

  return { workspacePath: safeWorkspace, removed };
}

