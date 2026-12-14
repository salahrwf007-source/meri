import {
  AlertTriangle,
  CheckCircle2,
  FolderPlus,
  Hammer,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import { studioBridge } from '../services/studioBridge.ts';
import type { ProjectRecord } from '../shared/types.ts';
import { formatBytes, formatDateTime } from '../utils/format.ts';

interface ProjectsViewProps {
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectForBuild: (project: ProjectRecord) => void;
  onOpenImport: () => void;
  onProjectsChanged: () => void;
}

export function ProjectsView({
  projects,
  activeProjectId,
  onSelectForBuild,
  onOpenImport,
  onProjectsChanged,
}: ProjectsViewProps) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(activeProjectId ?? projects[0]?.id ?? null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (activeProjectId) {
      setSelectedId(activeProjectId);
    }
  }, [activeProjectId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sourcePath.toLowerCase().includes(q) ||
        p.techInfo.framework.some((f) => f.toLowerCase().includes(q))
    );
  }, [projects, query]);

  const selectedProject =
    projects.find((p) => p.id === selectedId) ?? filtered[0] ?? null;

  async function handleRefreshAnalysis(project: ProjectRecord) {
    setError(null);
    setBusyId(project.id);
    try {
      await studioBridge.refreshProject(project.id);
      onProjectsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to re-analyze project.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemoveFromList(project: ProjectRecord) {
    setError(null);
    setBusyId(project.id);
    try {
      await studioBridge.removeProject(project.id);
      if (selectedId === project.id) setSelectedId(null);
      onProjectsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove project.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              My Projects
            </h1>
            <GuideTooltip textId="Kelola beberapa proyek sekaligus. Menghapus proyek dari daftar tidak akan menghapus file source code asli di disk Anda." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Automatic stack detection · Capacitor & Electron compatibility analysis
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenImport}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white transition-colors whitespace-nowrap"
        >
          <FolderPlus className="w-3.5 h-3.5" />
          Import Folder or ZIP
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Project List */}
        <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] flex flex-col">
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by project name, path, or stack..."
                className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 pl-9 pr-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {projects.length === 0 ? 'No projects registered.' : 'No matching projects.'}
              </p>
              {projects.length === 0 && (
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="mt-3 px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white"
                >
                  Import Project
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
              {filtered.map((proj) => {
                const isSelected = selectedProject?.id === proj.id;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setSelectedId(proj.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      isSelected
                        ? 'bg-cyan-500/10 dark:bg-cyan-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {proj.name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {formatBytes(proj.sizeBytes)}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                      {proj.sourcePath}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{proj.techInfo.framework.join(' / ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{proj.techInfo.language}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          proj.compatibility.overallScore === 'Compatible'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : proj.compatibility.overallScore === 'Needs Configuration'
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : 'text-red-700 dark:text-red-400 font-medium'
                        }
                      >
                        {proj.compatibility.overallScore}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Project Inspector & Compatibility Analysis */}
        <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
          {!selectedProject ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Select a project on the left to inspect its technology stack and packaging compatibility.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              <div className="p-5 flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                    {selectedProject.name}
                  </h2>
                  <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                    {selectedProject.sourcePath}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>Import: {selectedProject.importType}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatBytes(selectedProject.sizeBytes)} ({selectedProject.techInfo.fileCount} files)
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Last opened {formatDateTime(selectedProject.lastOpenedAt)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleRefreshAnalysis(selectedProject)}
                    disabled={busyId === selectedProject.id}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${busyId === selectedProject.id ? 'animate-spin' : ''}`}
                    />
                    Re-Scan
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectForBuild(selectedProject)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white"
                  >
                    <Hammer className="w-3.5 h-3.5" />
                    Configure Build
                  </button>
                </div>
              </div>

              {/* Stack Detection Matrix */}
              <div className="p-5">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
                  Detected Technology Profile
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-xs">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Frameworks</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                      {selectedProject.techInfo.framework.join(', ')}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Language</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                      {selectedProject.techInfo.language}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Bundler</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                      {selectedProject.techInfo.bundler}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Lockfile</div>
                    <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                      {selectedProject.techInfo.lockfile}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Web Output Dir</div>
                    <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                      ./{selectedProject.techInfo.detectedWebDir}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Version</div>
                    <div className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {selectedProject.techInfo.packageVersion}
                    </div>
                  </div>
                </div>
              </div>

              {/* Compatibility Report */}
              <div className="p-5">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Compatibility Analysis
                    </h3>
                    <GuideTooltip textId="Analisis otomatis apakah proyek web sudah siap dikemas oleh Capacitor (Android) dan Electron (Windows)." />
                  </div>
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Capacitor: {selectedProject.compatibility.capacitorReady ? 'Ready' : 'Blocked'} · Electron:{' '}
                    {selectedProject.compatibility.electronReady ? 'Ready' : 'Blocked'}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {selectedProject.compatibility.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="flex items-start gap-3 py-2 border-b last:border-b-0 border-slate-100 dark:border-slate-800/80"
                    >
                      {chk.status === 'pass' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : chk.status === 'warn' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs font-medium text-slate-900 dark:text-slate-100">
                          <span>{chk.label}</span>
                          <GuideTooltip textId={chk.guideId} />
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                          {chk.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between bg-slate-50 dark:bg-slate-900/40">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Removing only unregisters this project from studio SQLite.
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveFromList(selectedProject)}
                  disabled={busyId === selectedProject.id}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:underline disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove from List
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
