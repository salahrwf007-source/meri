import { CheckCircle2, HardDrive, Moon, Save, Sun, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import { studioBridge } from '../services/studioBridge.ts';
import type { CacheStats, StudioSettings } from '../shared/types.ts';
import { formatBytes } from '../utils/format.ts';

interface SettingsViewProps {
  settings: StudioSettings;
  onSettingsUpdated: (next: StudioSettings) => void;
}

export function SettingsView({ settings, onSettingsUpdated }: SettingsViewProps) {
  const [form, setForm] = useState<StudioSettings>(settings);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    studioBridge
      .inspectCache()
      .then(setCacheStats)
      .catch(() => {});
  }, []);

  async function handleClearCache(target: 'all' | 'npm' | 'gradle' | 'electron') {
    const next = await studioBridge.clearCache(target);
    setCacheStats(next);
    setSavedMsg(`Cleared ${target} offline cache.`);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const updated = await studioBridge.updateSettings(form);
      onSettingsUpdated(updated);
      setSavedMsg('Studio settings persisted to local SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Studio Settings
          </h1>
          <GuideTooltip textId="Atur tema tampilan, lokasi SDK lokal (JAVA_HOME, ANDROID_HOME, GRADLE_HOME), folder cache offline, dan kebijakan konfirmasi script." />
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Local environment paths, offline cache, and security preferences
        </p>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {savedMsg && (
        <div className="rounded-md border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {savedMsg}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] divide-y divide-slate-200 dark:divide-slate-800"
      >
        <div className="p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Appearance Theme
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Deep slate dark mode is the default studio theme with a full light mode option.
            </div>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setForm({ ...form, theme: 'dark' })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                form.theme === 'dark'
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              Dark
            </button>
            <button
              type="button"
              onClick={() => setForm({ ...form, theme: 'light' })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                form.theme === 'light'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              Light
            </button>
          </div>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          <SettingInput
            label="Managed Workspaces Directory"
            value={form.workspaceDir}
            onChange={(v) => setForm({ ...form, workspaceDir: v })}
          />
          <SettingInput
            label="Build Output Artifacts Directory"
            value={form.outputDir}
            onChange={(v) => setForm({ ...form, outputDir: v })}
          />
          <SettingInput
            label="Local Offline Dependency Cache Directory"
            value={form.cacheDir}
            onChange={(v) => setForm({ ...form, cacheDir: v })}
          />
          <SettingInput
            label="JAVA_HOME (JDK 17 / 21)"
            value={form.javaHome}
            placeholder="e.g. C:\\Program Files\\Eclipse Adoptium\\jdk-21"
            onChange={(v) => setForm({ ...form, javaHome: v })}
          />
          <SettingInput
            label="ANDROID_HOME (Android SDK)"
            value={form.androidHome}
            placeholder="e.g. C:\\Users\\You\\AppData\\Local\\Android\\Sdk"
            onChange={(v) => setForm({ ...form, androidHome: v })}
          />
          <SettingInput
            label="GRADLE_HOME (Optional)"
            value={form.gradleHome}
            placeholder="Optional if using project gradlew"
            onChange={(v) => setForm({ ...form, gradleHome: v })}
          />
        </div>

        <div className="p-5 space-y-3">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={form.confirmLifecycleScripts}
              onChange={(e) =>
                setForm({ ...form, confirmLifecycleScripts: e.target.checked })
              }
              className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
            />
            <span className="text-xs">
              <span className="block font-medium text-slate-900 dark:text-slate-100">
                Require Explicit Confirmation Before Running Project Scripts
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Recommended security guard preventing unreviewed npm lifecycle execution.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={form.offlineCacheEnabled}
              onChange={(e) => setForm({ ...form, offlineCacheEnabled: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
            />
            <span className="text-xs">
              <span className="block font-medium text-slate-900 dark:text-slate-100">
                Enable Local Dependency Cache (npm / Gradle / Electron)
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Caches downloaded build dependencies locally so repeat builds run offline.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={form.useLegacyPeerDeps}
              onChange={(e) => setForm({ ...form, useLegacyPeerDeps: e.target.checked })}
              className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
            />
            <span className="text-xs">
              <span className="block font-medium text-slate-900 dark:text-slate-100">
                Use --legacy-peer-deps on npm install
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Recommended default to prevent ERESOLVE peer dependency conflicts (e.g. Vite vs esbuild or React 19 packages).
              </span>
            </span>
          </label>

          <div className="pt-2">
            <SettingInput
              label="Custom npm install flags (Optional)"
              value={form.customNpmInstallFlags}
              placeholder="e.g. --prefer-offline --no-optional"
              onChange={(v) => setForm({ ...form, customNpmInstallFlags: v })}
            />
          </div>
        </div>

        <div className="px-5 py-4 flex justify-end bg-slate-50 dark:bg-slate-900/40">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Offline Dependency Cache Storage Inspector */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Local Offline Dependency Cache
            </h2>
          </div>
          <button
            type="button"
            onClick={() => handleClearCache('all')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-red-700 dark:text-red-400 hover:border-red-500"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear All Cache
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">npm Cache</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
              {formatBytes(cacheStats?.npmBytes ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Gradle Cache</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
              {formatBytes(cacheStats?.gradleBytes ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Electron Cache</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
              {formatBytes(cacheStats?.electronBytes ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Total Disk Usage</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-cyan-700 dark:text-cyan-400">
              {formatBytes(cacheStats?.totalBytes ?? 0)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SettingInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
        {label}
      </label>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono focus:border-cyan-500 focus:outline-none"
      />
    </div>
  );
}
