import fs from 'node:fs';
import path from 'node:path';
import type { BuildDiagnostic, BuildLogEntry, CacheStats } from '../src/shared/types.ts';
import { getDefaultDirectories, getSettings } from './db.ts';

interface DiagnosticRule {
  code: string;
  pattern: RegExp;
  severity: 'error' | 'warning';
  title: string;
  remediationEn: string;
  remediationId: string;
}

const DIAGNOSTIC_RULES: DiagnosticRule[] = [
  {
    code: 'DIAG_JAVA_HOME',
    pattern: /JAVA_HOME is not set|No Java runtime|Unsupported class file major version|invalid source release/i,
    severity: 'error',
    title: 'Java JDK Version or JAVA_HOME Mismatch',
    remediationEn: 'Install Eclipse Temurin JDK 17 or 21 and configure JAVA_HOME in Studio Settings.',
    remediationId: 'Pasang Java JDK 17 atau 21 lalu atur path JAVA_HOME pada menu Settings.',
  },
  {
    code: 'DIAG_ANDROID_SDK_MISSING',
    pattern: /SDK location not found|ANDROID_HOME|ANDROID_SDK_ROOT|Define location with an ANDROID_SDK_ROOT/i,
    severity: 'error',
    title: 'Android SDK Location Not Found',
    remediationEn: 'Set ANDROID_HOME in Settings to your Android SDK directory (e.g. AppData\\Local\\Android\\Sdk).',
    remediationId: 'Arahkan ANDROID_HOME di Settings ke folder Android SDK yang valid.',
  },
  {
    code: 'DIAG_ANDROID_LICENSE',
    pattern: /You have not accepted the license agreements|Failed to install the following Android SDK packages/i,
    severity: 'error',
    title: 'Android SDK License Not Accepted',
    remediationEn: 'Open a terminal and run "sdkmanager --licenses" (or accept licenses in Android Studio SDK Manager).',
    remediationId: 'Jalankan "sdkmanager --licenses" atau setujui lisensi SDK melalui Android Studio SDK Manager.',
  },
  {
    code: 'DIAG_GRADLE_MEMORY',
    pattern: /Java heap space|Metaspace|GC overhead limit exceeded/i,
    severity: 'error',
    title: 'Gradle JVM Out of Memory',
    remediationEn: 'Increase org.gradle.jvmargs in android/gradle.properties (e.g. -Xmx2048m).',
    remediationId: 'Naikkan batas memori Gradle pada android/gradle.properties menjadi -Xmx2048m.',
  },
  {
    code: 'DIAG_ELECTRON_BUILDER_WIN',
    pattern: /electron-builder.*not found|Cannot find module 'electron-builder'|wine is required|NSIS.*failed/i,
    severity: 'error',
    title: 'Electron Builder / Windows NSIS Toolchain Missing',
    remediationEn: 'Enable auto-install for electron & electron-builder or run this build on a Windows host.',
    remediationId: 'Aktifkan pemasangan otomatis electron-builder atau jalankan proses packaging EXE di sistem operasi Windows.',
  },
  {
    code: 'DIAG_KEYSTORE_AUTH',
    pattern: /Keystore was tampered with|password was incorrect|Cannot recover key|keystore.*not found/i,
    severity: 'error',
    title: 'Android Release Keystore Authentication Failed',
    remediationEn: 'Verify keystore file path, key alias, and keystore password before running release signing.',
    remediationId: 'Periksa kembali file .jks/.keystore, nama key alias, dan password keystore Anda.',
  },
  {
    code: 'DIAG_NPM_NETWORK_OFFLINE',
    pattern: /ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ERR_PNPM_FETCH|network request.*failed/i,
    severity: 'error',
    title: 'Network Error While Fetching Dependencies',
    remediationEn: 'Check internet access for first-time package download, or populate the local offline cache first.',
    remediationId: 'Pastikan koneksi internet tersedia untuk unduhan pertama, setelah itu cache lokal dapat dipakai secara offline.',
  },
  {
    code: 'DIAG_NPM_ERESOLVE',
    pattern: /ERESOLVE|unable to resolve dependency tree|could not resolve dependency/i,
    severity: 'error',
    title: 'npm Peer Dependency Conflict (ERESOLVE)',
    remediationEn:
      'Enable "Use --legacy-peer-deps on npm install" in Build Application or Settings, or click Clean Workspace & Retry Build.',
    remediationId:
      'Aktifkan opsi "--legacy-peer-deps" pada halaman Build Application / Settings, atau klik "Clean Workspace & Retry Build".',
  },
  {
    code: 'DIAG_NATIVE_BINDING',
    pattern: /cannot find native binding|@rollup\/rollup-|@esbuild\/|lightningcss.*win32|optionalDependencies/i,
    severity: 'error',
    title: 'Missing Windows Native Optional Binding (npm optionalDependencies bug)',
    remediationEn:
      'Click "Clean Workspace & Retry Build" to remove stale node_modules and package-lock.json inside Meri temporary workspace and reinstall cleanly.',
    remediationId:
      'Klik tombol "Clean Workspace & Retry Build" untuk membersihkan node_modules & package-lock.json di workspace sementara Meri sebelum mengulang instalasi.',
  },
  {
    code: 'DIAG_WEB_BUILD_MISSING',
    pattern: /Compiled web output directory was not found|Missing script: "build"|vite: not found/i,
    severity: 'error',
    title: 'Web Assets Output Missing',
    remediationEn: 'Ensure package.json defines a working "build" script and the webDir matches the generated output folder.',
    remediationId: 'Pastikan script "build" di package.json berjalan normal dan webDir sesuai dengan folder hasil build (dist/build).',
  },
];

export function analyzeBuildLogsForDiagnostics(
  entries: BuildLogEntry[],
  errorSummary?: string | null
): BuildDiagnostic[] {
  const combinedLines = entries.map((e) => e.message);
  if (errorSummary) {
    combinedLines.push(errorSummary);
  }
  const fullText = combinedLines.join('\n');
  const diagnostics: BuildDiagnostic[] = [];

  for (const rule of DIAGNOSTIC_RULES) {
    const match = fullText.match(rule.pattern);
    if (match) {
      const matchedLine =
        combinedLines.find((l) => rule.pattern.test(l))?.slice(0, 220) ?? match[0];
      diagnostics.push({
        code: rule.code,
        severity: rule.severity,
        title: rule.title,
        detail: matchedLine,
        remediationEn: rule.remediationEn,
        remediationId: rule.remediationId,
      });
    }
  }

  return diagnostics;
}

function getDirByteSize(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  function walk(current: string, depth: number): void {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore
        }
      }
    }
  }
  walk(dirPath, 0);
  return total;
}

export function inspectOfflineCache(): CacheStats {
  const settings = getSettings();
  const cacheDir = settings.cacheDir || getDefaultDirectories().cacheDir;
  const npmBytes = getDirByteSize(path.join(cacheDir, 'npm'));
  const gradleBytes = getDirByteSize(path.join(cacheDir, 'gradle'));
  const electronBytes = getDirByteSize(path.join(cacheDir, 'electron'));
  return {
    cacheDir,
    npmBytes,
    gradleBytes,
    electronBytes,
    totalBytes: npmBytes + gradleBytes + electronBytes,
  };
}

export function clearOfflineCache(target: 'all' | 'npm' | 'gradle' | 'electron' = 'all'): CacheStats {
  const settings = getSettings();
  const cacheDir = settings.cacheDir || getDefaultDirectories().cacheDir;
  const targets = target === 'all' ? ['npm', 'gradle', 'electron'] : [target];
  for (const sub of targets) {
    const dir = path.join(cacheDir, sub);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    fs.mkdirSync(dir, { recursive: true });
  }
  return inspectOfflineCache();
}
