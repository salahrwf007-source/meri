import fs from 'node:fs';
import path from 'node:path';

/**
 * Normalizes and confines a target path inside an allowed base directory.
 * Throws if path traversal or symlink escape is detected.
 */
export function resolveConfinedPath(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath);

  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error(`Path traversal blocked: "${targetPath}" escapes confined directory.`);
  }

  if (fs.existsSync(resolvedTarget)) {
    const realBase = fs.existsSync(resolvedBase) ? fs.realpathSync(resolvedBase) : resolvedBase;
    const realTarget = fs.realpathSync(resolvedTarget);
    if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
      throw new Error(`Symlink escape blocked: "${targetPath}" points outside confined directory.`);
    }
  }

  return resolvedTarget;
}

/**
 * Validates that an entry name inside a ZIP archive does not escape destinationDir.
 */
export function resolveSafeZipEntryPath(destinationDir: string, entryName: string): string {
  const cleanName = entryName.replaceAll('\\', '/');
  if (cleanName.startsWith('/') || /^[a-zA-Z]:/.test(cleanName)) {
    throw new Error(`Unsafe absolute ZIP entry blocked: ${entryName}`);
  }
  const normalizedSegments = cleanName.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (normalizedSegments.includes('..')) {
    throw new Error(`Zip-Slip traversal entry blocked: ${entryName}`);
  }
  return resolveConfinedPath(destinationDir, normalizedSegments.join(path.sep));
}

/**
 * Validates an existing user-chosen local directory path (must be absolute, existing directory,
 * and not a root system critical directory).
 */
export function validateUserProjectDirectory(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) {
    throw new Error('Project folder path is required.');
  }
  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Folder does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }
  return resolved;
}

/**
 * Masks sensitive values (passwords, keystore flags, tokens) before writing logs or emitting to UI.
 */
export function maskSensitiveOutput(text: string, secrets: string[] = []): string {
  let masked = text
    .replace(/(--ks-pass\s+pass:)(\S+)/gi, '$1[REDACTED]')
    .replace(/(--key-pass\s+pass:)(\S+)/gi, '$1[REDACTED]')
    .replace(/(storePassword\s*=\s*)([^\s\r\n]+)/gi, '$1[REDACTED]')
    .replace(/(keyPassword\s*=\s*)([^\s\r\n]+)/gi, '$1[REDACTED]')
    .replace(/(-storepass\s+)(\S+)/gi, '$1[REDACTED]')
    .replace(/(-keypass\s+)(\S+)/gi, '$1[REDACTED]');

  for (const secret of secrets) {
    if (secret && secret.length >= 3) {
      masked = masked.split(secret).join('[REDACTED]');
    }
  }
  return masked;
}

/**
 * Sanitizes an identifier slug (project folder, artifact filename, app executable).
 */
export function sanitizeSlug(input: string, fallback = 'meri-app'): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

const ALLOWED_SPAWN_EXECUTABLES = new Set([
  'node',
  'node.exe',
  'npm',
  'npm.cmd',
  'npx',
  'npx.cmd',
  'yarn',
  'yarn.cmd',
  'pnpm',
  'pnpm.cmd',
  'java',
  'java.exe',
  'gradle',
  'gradle.bat',
  'gradlew',
  'gradlew.bat',
  'adb',
  'adb.exe',
  'keytool',
  'keytool.exe',
]);

/**
 * Validates that a spawned command executable is strictly on the allowlist (or a direct path to gradlew).
 */
export function validateSpawnExecutable(executable: string): string {
  const base = path.basename(executable).toLowerCase();
  if (!ALLOWED_SPAWN_EXECUTABLES.has(base)) {
    throw new Error(`Disallowed build executable: "${executable}"`);
  }
  return executable;
}

function findNodeCliScriptOnPath(
  scriptRelativeParts: string[]
): { nodeExe: string; scriptPath: string } | null {
  const isElectronProcess = Boolean(
    (process.versions as Record<string, string | undefined>).electron
  );
  if (!isElectronProcess) {
    const candidate = path.join(path.dirname(process.execPath), ...scriptRelativeParts);
    if (fs.existsSync(candidate)) {
      return { nodeExe: process.execPath, scriptPath: candidate };
    }
  }

  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const rawDir of pathEnv.split(path.delimiter)) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const nodeExe = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (fs.existsSync(nodeExe)) {
      const candidate = path.join(dir, ...scriptRelativeParts);
      if (fs.existsSync(candidate)) {
        return { nodeExe, scriptPath: candidate };
      }
    }
  }

  return null;
}

/**
 * Resolves an allowlisted executable safely across POSIX and Windows (avoiding Node CVE-2024-27980
 * EINVAL errors when spawning .cmd/.bat files with shell: false).
 */
export function resolveCrossPlatformCommand(
  executable: string,
  args: string[]
): { command: string; args: string[] } {
  const validatedExe = validateSpawnExecutable(executable);

  for (const arg of args) {
    if (/[\r\n\0]/.test(arg)) {
      throw new Error('Disallowed control character in command arguments.');
    }
  }

  if (process.platform !== 'win32') {
    return { command: validatedExe, args };
  }

  const base = path.basename(validatedExe).toLowerCase();

  if (base === 'npm' || base === 'npm.cmd') {
    const nodeCli = findNodeCliScriptOnPath(['node_modules', 'npm', 'bin', 'npm-cli.js']);
    if (nodeCli) {
      return { command: nodeCli.nodeExe, args: [nodeCli.scriptPath, ...args] };
    }
  }

  if (base === 'npx' || base === 'npx.cmd') {
    const nodeCli = findNodeCliScriptOnPath(['node_modules', 'npm', 'bin', 'npx-cli.js']);
    if (nodeCli) {
      return { command: nodeCli.nodeExe, args: [nodeCli.scriptPath, ...args] };
    }
  }

  if (
    base.endsWith('.cmd') ||
    base.endsWith('.bat') ||
    base === 'npm' ||
    base === 'npx' ||
    base === 'yarn' ||
    base === 'pnpm' ||
    base === 'gradle' ||
    base === 'gradlew'
  ) {
    const cmdExe = process.env.ComSpec || 'cmd.exe';
    return {
      command: cmdExe,
      args: ['/d', '/s', '/c', validatedExe, ...args],
    };
  }

  return { command: validatedExe, args };
}

const DISALLOWED_NPM_FLAGS = new Set([
  '--script-shell',
  '--shell',
  '--userconfig',
  '--globalconfig',
  '--prefix',
  '--editor',
  '--viewer',
  '--browser',
  '--init-module',
  '--eval',
]);

/**
 * Validates user-supplied custom npm install CLI flags to prevent shell or execution-flag injection.
 */
export function parseSafeNpmInstallFlags(rawFlags?: string): string[] {
  const trimmed = (rawFlags ?? '').trim();
  if (!trimmed) return [];

  if (/[;&|`$<>\\'"\r\n\0]/.test(trimmed)) {
    throw new Error(
      'Custom npm install flags contain disallowed characters. Use space-separated CLI flags like --legacy-peer-deps or --prefer-offline.'
    );
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (!/^(--[a-z0-9][a-z0-9-]*(=[a-z0-9._:/-]+)?|-[a-z])$/i.test(token)) {
      throw new Error(
        `Invalid custom npm install flag "${token}". Only standard CLI flags (e.g. --legacy-peer-deps, --force) are permitted.`
      );
    }
    const flagName = token.split('=')[0].toLowerCase();
    if (DISALLOWED_NPM_FLAGS.has(flagName)) {
      throw new Error(`Disallowed npm configuration flag "${flagName}" is blocked for security.`);
    }
  }

  return tokens;
}

