import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { buildElectron } from './build-electron.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function resolveElectronBinary() {
  try {
    const mod = await import('electron');
    const binaryPath = typeof mod.default === 'string' ? mod.default : null;
    if (!binaryPath) {
      throw new Error('Electron module did not export a valid binary path.');
    }
    return binaryPath;
  } catch (err) {
    console.error(
      '\n[Meri App Builder] Electron binary is not installed in node_modules.\n' +
        'Run "npm install" on your Windows machine first to download Electron and Electron Builder.\n'
    );
    throw err;
  }
}

async function main() {
  await buildElectron();

  const viteServer = await createServer({
    root: rootDir,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: false,
    },
  });

  await viteServer.listen();
  const devUrl =
    viteServer.resolvedUrls?.local?.[0] ||
    `http://127.0.0.1:${viteServer.config.server.port || 5173}`;

  console.log(`[Meri App Builder] Vite dev renderer ready at ${devUrl}`);

  const electronBinary = await resolveElectronBinary();
  const mainEntry = path.join(rootDir, 'dist-electron', 'main.mjs');

  console.log(`[Meri App Builder] Launching Electron desktop shell: ${mainEntry}`);

  const child = spawn(electronBinary, [mainEntry], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: false,
    env: {
      ...process.env,
      MERI_DEV_URL: devUrl,
    },
  });

  const shutdown = async (code = 0) => {
    await viteServer.close();
    process.exit(code);
  };

  child.on('exit', (code) => {
    void shutdown(code ?? 0);
  });

  child.on('error', (err) => {
    console.error('[Meri App Builder] Failed to start Electron process:', err);
    void shutdown(1);
  });

  process.on('SIGINT', () => {
    if (!child.killed) child.kill('SIGINT');
  });
  process.on('SIGTERM', () => {
    if (!child.killed) child.kill('SIGTERM');
  });
}

main().catch(() => {
  process.exit(1);
});
