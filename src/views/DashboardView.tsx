import {
  ArrowRight,
  CheckCircle2,
  FolderKanban,
  Hammer,
  PackageCheck,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type {
  BuildRecord,
  DashboardSummary,
  DependencyCheckResult,
  ProjectRecord,
} from '../shared/types.ts';
import { formatBytes, formatDateTime, formatDuration, platformLabel } from '../utils/format.ts';
import { GuideTooltip } from '../components/GuideTooltip.tsx';

export type NavTab =
  | 'dashboard'
  | 'projects'
  | 'build'
  | 'monitor'
  | 'dependencies'
  | 'history'
  | 'artifacts'
  | 'settings';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  dependencies: DependencyCheckResult[];
  depsLoading: boolean;
  onRefresh: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenProject: (project: ProjectRecord) => void;
  onInspectBuild: (build: BuildRecord) => void;
  onOpenImport: () => void;
}

export function DashboardView({
  summary,
  dependencies,
  depsLoading,
  onRefresh,
  onNavigate,
  onOpenProject,
  onInspectBuild,
  onOpenImport,
}: DashboardViewProps) {
  const installedCount = dependencies.filter(
    (d) => d.status === 'Installed' || d.status === 'Auto-Managed'
  ).length;
  const issueCount = dependencies.filter(
    (d) => d.status === 'Not Installed' || d.status === 'Configuration Error' || d.status === 'Outdated'
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Studio Overview
            </h1>
            <GuideTooltip textId="Ringkasan lokal jumlah proyek, riwayat build, aktivitas terbaru, dan status kesiapan SDK pada komputer Anda." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Local packaging status · Host {summary?.hostPlatform ?? 'unknown'} ({summary?.hostArch ?? 'x64'})
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${depsLoading ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white transition-colors whitespace-nowrap"
          >
            Import Project
          </button>
        </div>
      </div>

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Projects</span>
            <FolderKanban className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
            {summary?.totalProjects ?? 0}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Indexed local web workspaces
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Builds</span>
            <Hammer className="w-4 h-4 text-slate-500 dark:text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
            {summary?.totalBuilds ?? 0}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Persisted in local SQLite
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Successful Builds</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {summary?.successfulBuilds ?? 0}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Verified output artifacts
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Failed Builds</span>
            <XCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-red-700 dark:text-red-400">
            {summary?.failedBuilds ?? 0}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Logged for diagnostics
          </p>
        </div>
      </div>

      {/* Main 2-column Split: Recent Projects + Dependency Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Projects
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="inline-flex items-center gap-1 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline whitespace-nowrap"
            >
              Manage All
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {!summary || summary.recentProjects.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                No projects imported yet.
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Import a local web project folder or ZIP archive to analyze compatibility and package it.
              </p>
              <button
                type="button"
                onClick={onOpenImport}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white"
              >
                Import First Project
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {summary.recentProjects.map((proj) => (
                <div
                  key={proj.id}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenProject(proj)}
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 hover:text-cyan-600 dark:hover:text-cyan-400 truncate block text-left"
                    >
                      {proj.name}
                    </button>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <span>{proj.techInfo.framework.join(' / ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{proj.techInfo.language}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(proj.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{proj.compatibility.overallScore}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 hidden sm:inline">
                      {formatDateTime(proj.lastOpenedAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenProject(proj)}
                      className="px-3 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 hover:border-cyan-500 text-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      Open
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Toolchain Readiness
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('dependencies')}
              className="inline-flex items-center gap-1 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline whitespace-nowrap"
            >
              Inspect
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Detected Local Tools
              </span>
              <span className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {installedCount} / {dependencies.length || 10}
              </span>
            </div>

            {depsLoading ? (
              <div className="space-y-2">
                <div className="h-7 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-7 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-7 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {dependencies.slice(0, 6).map((dep) => (
                  <div key={dep.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-700 dark:text-slate-200 truncate">{dep.name}</span>
                    <span
                      className={`font-mono tabular-nums shrink-0 ${
                        dep.status === 'Installed'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : dep.status === 'Auto-Managed'
                            ? 'text-cyan-700 dark:text-cyan-400'
                            : dep.status === 'Outdated'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {dep.status === 'Installed' || dep.status === 'Auto-Managed'
                        ? dep.version || dep.status
                        : dep.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {issueCount > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {issueCount} toolchain item{issueCount === 1 ? '' : 's'} missing or require configuration for native APK/EXE targets.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Recent Build Activities Table */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Recent Build Activities
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="inline-flex items-center gap-1 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline whitespace-nowrap"
          >
            Full History
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {!summary || summary.recentBuilds.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No local builds executed yet. Configure a project under Build Application to start packaging.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50">
                <tr>
                  <th className="py-2.5 px-5 font-medium">Project</th>
                  <th className="py-2.5 px-4 font-medium">Target</th>
                  <th className="py-2.5 px-4 font-medium">Version</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Duration</th>
                  <th className="py-2.5 px-5 font-medium text-right">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {summary.recentBuilds.map((b) => (
                  <tr
                    key={b.id}
                    onClick={() => onInspectBuild(b)}
                    className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-slate-100">
                      {b.projectName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                      {platformLabel(b.platform)}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {b.version}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          b.status === 'Completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : b.status === 'Failed'
                              ? 'text-red-700 dark:text-red-400'
                              : b.status === 'Cancelled'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-cyan-700 dark:text-cyan-400'
                        }`}
                      >
                        <PackageCheck className="w-3.5 h-3.5" />
                        {b.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-right text-slate-600 dark:text-slate-300">
                      {formatDuration(b.durationMs)}
                    </td>
                    <td className="py-2.5 px-5 font-mono tabular-nums text-right text-slate-500 dark:text-slate-400">
                      {formatDateTime(b.startedAt)}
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
