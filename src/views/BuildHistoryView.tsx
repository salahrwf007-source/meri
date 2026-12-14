import { Eye, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import type { BuildRecord, BuildStatus, PlatformId } from '../shared/types.ts';
import { formatDateTime, formatDuration, platformLabel } from '../utils/format.ts';

interface BuildHistoryViewProps {
  builds: BuildRecord[];
  onOpenMonitor: (build: BuildRecord) => void;
}

export function BuildHistoryView({ builds, onOpenMonitor }: BuildHistoryViewProps) {
  const [query, setQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformId>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | BuildStatus>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return builds.filter((b) => {
      if (platformFilter !== 'all' && b.platform !== platformFilter) return false;
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (q) {
        return (
          b.projectName.toLowerCase().includes(q) ||
          b.version.toLowerCase().includes(q) ||
          (b.errorSummary ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [builds, query, platformFilter, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Build History
            </h1>
            <GuideTooltip textId="Riwayat seluruh proses build yang tersimpan secara permanen di database SQLite lokal." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Local SQLite audit log · Persists across application restarts
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by project, version, or error summary..."
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
          />
        </div>

        <select
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value as 'all' | PlatformId)}
          className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
        >
          <option value="all">All Platforms</option>
          <option value="android">Android</option>
          <option value="windows">Windows</option>
          <option value="ios">iOS / iPadOS</option>
          <option value="macos">macOS</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | BuildStatus)}
          className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
        >
          <option value="all">All Statuses</option>
          <option value="Completed">Completed</option>
          <option value="Failed">Failed</option>
          <option value="Cancelled">Cancelled</option>
        </select>
      </div>

      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
            No matching build history records found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-5 font-medium">Project</th>
                  <th className="py-3 px-4 font-medium">Platform</th>
                  <th className="py-3 px-4 font-medium">Version</th>
                  <th className="py-3 px-4 font-medium">Date</th>
                  <th className="py-3 px-4 font-medium text-right">Duration</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Artifact / Error Summary</th>
                  <th className="py-3 px-5 font-medium text-right">Logs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((b) => (
                  <tr
                    key={b.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100">
                      {b.projectName}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {platformLabel(b.platform)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {b.version}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(b.startedAt)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-600 dark:text-slate-300">
                      {formatDuration(b.durationMs)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-medium ${
                          b.status === 'Completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : b.status === 'Failed'
                              ? 'text-red-700 dark:text-red-400'
                              : b.status === 'Cancelled'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-cyan-700 dark:text-cyan-400'
                        }`}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      {b.errorSummary ? (
                        <span className="text-red-700 dark:text-red-400 line-clamp-2">
                          {b.errorSummary}
                        </span>
                      ) : b.artifactPath ? (
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate block">
                          {b.artifactPath}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenMonitor(b)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:border-cyan-500 text-slate-700 dark:text-slate-200 whitespace-nowrap"
                      >
                        <Eye className="w-3 h-3" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
