import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import type { DependencyCheckResult } from '../shared/types.ts';

interface DependenciesViewProps {
  dependencies: DependencyCheckResult[];
  loading: boolean;
  onRescan: () => void;
  hostPlatform?: string;
  hostArch?: string;
  isElectronRuntime?: boolean;
}

export function DependenciesView({
  dependencies,
  loading,
  onRescan,
  hostPlatform,
  hostArch,
  isElectronRuntime,
}: DependenciesViewProps) {
  const [category, setCategory] = useState<'All' | 'Core' | 'Android' | 'Windows'>('All');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    if (category === 'All') return dependencies;
    return dependencies.filter((d) => d.category === category);
  }, [dependencies, category]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Dependencies & SDK Inspector
            </h1>
            <GuideTooltip textId="Memeriksa Node.js, npm, Java JDK, Android SDK, Build Tools, Platform Tools, Gradle, Capacitor, Electron, dan Electron Builder langsung dari komputer lokal Anda." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Real binary & SDK path verification · Host{' '}
            <span className="font-mono">
              {hostPlatform ?? 'unknown'} ({hostArch ?? 'x64'})
            </span>{' '}
            · {isElectronRuntime ? 'Native Electron' : 'Express Preview'}
          </p>
        </div>

        <button
          type="button"
          onClick={onRescan}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Inspecting...' : 'Run Dependency Check'}
        </button>
      </div>

      {/* Category Filter */}
      <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-fit">
        {(['All', 'Core', 'Android', 'Windows'] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategory(cat)}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              category === cat
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-5 font-medium">Tool / SDK</th>
                <th className="py-3 px-4 font-medium">Target</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Detected Version</th>
                <th className="py-3 px-4 font-medium">Required</th>
                <th className="py-3 px-5 font-medium text-right">Guide</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading && dependencies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-500">
                    Probing local system binaries and SDK paths...
                  </td>
                </tr>
              ) : (
                filtered.map((dep) => {
                  const isExpanded = expandedId === dep.id;
                  return (
                    <tr
                      key={dep.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {dep.name}
                        </div>
                        {dep.executablePath && (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-xs mt-0.5">
                            {dep.executablePath}
                          </div>
                        )}
                        {isExpanded && (
                          <div className="mt-2.5 pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-xs text-slate-600 dark:text-slate-300 max-w-xl">
                            {dep.errorDetail && (
                              <div className="text-red-700 dark:text-red-400 font-medium">
                                {dep.errorDetail}
                              </div>
                            )}
                            <div>{dep.guideEn}</div>
                            <div className="text-slate-500 dark:text-slate-400">
                              Panduan: {dep.guideId}
                            </div>
                            <a
                              href={dep.installUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-400 hover:underline font-medium"
                            >
                              Official Documentation
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {dep.category}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${
                            dep.status === 'Installed'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : dep.status === 'Auto-Managed'
                                ? 'text-cyan-700 dark:text-cyan-400'
                                : dep.status === 'Outdated'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {dep.status === 'Installed' || dep.status === 'Auto-Managed' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : dep.status === 'Outdated' ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          {dep.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                        {dep.version || '—'}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                        {dep.requiredVersion}
                      </td>
                      <td className="py-3 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : dep.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:border-cyan-500 text-slate-700 dark:text-slate-200 whitespace-nowrap"
                        >
                          <Wrench className="w-3 h-3" />
                          {isExpanded ? 'Hide' : 'Setup Guide'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
