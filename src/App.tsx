import {
  Activity,
  Box,
  Cpu,
  FolderKanban,
  Hammer,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  Package,
  Plus,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ImportProjectModal } from './components/ImportProjectModal.tsx';
import { studioBridge } from './services/studioBridge.ts';
import type {
  ArtifactRecord,
  BuildRecord,
  DashboardSummary,
  DependencyCheckResult,
  PlatformId,
  ProjectRecord,
  StudioSettings,
} from './shared/types.ts';
import { ArtifactsView } from './views/ArtifactsView.tsx';
import { BuildAppView } from './views/BuildAppView.tsx';
import { BuildHistoryView } from './views/BuildHistoryView.tsx';
import { BuildMonitorView } from './views/BuildMonitorView.tsx';
import { DashboardView, type NavTab } from './views/DashboardView.tsx';
import { DependenciesView } from './views/DependenciesView.tsx';
import { ProjectsView } from './views/ProjectsView.tsx';
import { SettingsView } from './views/SettingsView.tsx';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: ReactNode }> = [
  { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'projects', label: 'My Projects', icon: <FolderKanban className="w-4 h-4" /> },
  { id: 'build', label: 'Build Application', icon: <Hammer className="w-4 h-4" /> },
  { id: 'monitor', label: 'Build Monitor', icon: <Activity className="w-4 h-4" /> },
  { id: 'dependencies', label: 'Dependencies', icon: <Cpu className="w-4 h-4" /> },
  { id: 'history', label: 'Build History', icon: <History className="w-4 h-4" /> },
  { id: 'artifacts', label: 'Artifacts', icon: <Package className="w-4 h-4" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [builds, setBuilds] = useState<BuildRecord[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [dependencies, setDependencies] = useState<DependencyCheckResult[]>([]);
  const [depsLoading, setDepsLoading] = useState(false);
  const [settings, setSettings] = useState<StudioSettings>({
    theme: 'dark',
    workspaceDir: '',
    outputDir: '',
    cacheDir: '',
    javaHome: '',
    androidHome: '',
    gradleHome: '',
    confirmLifecycleScripts: true,
    offlineCacheEnabled: true,
    useLegacyPeerDeps: true,
    customNpmInstallFlags: '',
  });

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [buildPlatform, setBuildPlatform] = useState<PlatformId>('windows');
  const [selectedBuildId, setSelectedBuildId] = useState<string | null>(null);
  const [appError, setAppError] = useState<string | null>(null);

  const applyTheme = useCallback((theme: 'dark' | 'light') => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, []);

  const refreshCoreData = useCallback(async () => {
    try {
      const [dash, projList, buildList, artList, loadedSettings] = await Promise.all([
        studioBridge.getDashboard(),
        studioBridge.listProjects(),
        studioBridge.listBuilds(),
        studioBridge.listArtifacts(),
        studioBridge.getSettings(),
      ]);
      setSummary(dash);
      setProjects(projList);
      setBuilds(buildList);
      setArtifacts(artList);
      setSettings(loadedSettings);
      applyTheme(loadedSettings.theme);
      setActiveProjectId((prev) => prev ?? projList[0]?.id ?? null);
      setSelectedBuildId((prev) => prev ?? buildList[0]?.id ?? null);
      setAppError(null);
      return projList;
    } catch (err) {
      setAppError(err instanceof Error ? err.message : 'Failed to load studio state.');
      return [] as ProjectRecord[];
    }
  }, [applyTheme]);

  const refreshDependencies = useCallback(
    async (projectOverride?: ProjectRecord | null) => {
      setDepsLoading(true);
      try {
        const proj =
          projectOverride ?? projects.find((p) => p.id === activeProjectId) ?? null;
        const res = await studioBridge.auditDependencies(proj?.id, proj?.sourcePath);
        setDependencies(res);
      } catch (err) {
        setAppError(err instanceof Error ? err.message : 'Dependency audit failed.');
      } finally {
        setDepsLoading(false);
      }
    },
    [activeProjectId, projects]
  );

  useEffect(() => {
    void refreshCoreData().then((loadedProjects) =>
      refreshDependencies(loadedProjects[0] ?? null)
    );
  }, []);

  async function handleToggleTheme() {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    setSettings((prev) => ({ ...prev, theme: nextTheme }));
    try {
      const updated = await studioBridge.updateSettings({ theme: nextTheme });
      setSettings(updated);
    } catch {
      // keep optimistic UI state
    }
  }

  async function handleOpenProjectForBuild(
    project: ProjectRecord,
    targetPlatform?: PlatformId
  ) {
    try {
      await studioBridge.openProject(project.id);
    } catch {
      // ignore touch error
    }
    setActiveProjectId(project.id);
    if (targetPlatform) {
      setBuildPlatform(targetPlatform);
    }
    setActiveTab('build');
    void refreshCoreData();
  }

  const activeNavTitle = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Dashboard';

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-[252px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col transition-transform duration-150 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-cyan-600 text-white flex items-center justify-center shrink-0">
              <Box className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate">
              Meri App Builder
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close sidebar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Studio navigation">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-400'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {studioBridge.isElectron() ? 'Electron Desktop Mode' : 'Local Studio Preview'}
          </div>
          <div className="mt-0.5">Local SQLite & Process Engine</div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Top Header Bar */}
        <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
              <span>Studio</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeNavTitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleTheme}
              title={`Switch to ${settings.theme === 'dark' ? 'light' : 'dark'} mode`}
              className="p-2 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              aria-label="Toggle color theme"
            >
              {settings.theme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Import Project
            </button>
          </div>
        </header>

        {/* Active Viewport */}
        <main className="flex-1 p-5 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          {appError && (
            <div className="mb-5 flex items-center justify-between gap-3 rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
              <span>{appError}</span>
              <button
                type="button"
                onClick={() => setAppError(null)}
                className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-900/40"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'dashboard' && (
            <DashboardView
              summary={summary}
              dependencies={dependencies}
              depsLoading={depsLoading}
              onRefresh={() => {
                void refreshCoreData();
                void refreshDependencies();
              }}
              onNavigate={setActiveTab}
              onOpenProject={handleOpenProjectForBuild}
              onInspectBuild={(b) => {
                setSelectedBuildId(b.id);
                setActiveTab('monitor');
              }}
              onOpenImport={() => setImportOpen(true)}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsView
              projects={projects}
              activeProjectId={activeProjectId}
              onSelectForBuild={handleOpenProjectForBuild}
              onOpenImport={() => setImportOpen(true)}
              onProjectsChanged={() => void refreshCoreData()}
            />
          )}

          {activeTab === 'build' && (
            <BuildAppView
              projects={projects}
              activeProjectId={activeProjectId}
              selectedPlatform={buildPlatform}
              settings={settings}
              onSelectPlatform={setBuildPlatform}
              onSelectProjectId={setActiveProjectId}
              onBuildStarted={(build) => {
                setSelectedBuildId(build.id);
                setActiveTab('monitor');
                void refreshCoreData();
              }}
            />
          )}

          {activeTab === 'monitor' && (
            <BuildMonitorView
              builds={builds}
              selectedBuildId={selectedBuildId}
              onSelectBuildId={setSelectedBuildId}
              onBuildsUpdated={() => void refreshCoreData()}
              onRetryBuildStarted={(build) => {
                setSelectedBuildId(build.id);
                void refreshCoreData();
              }}
            />
          )}

          {activeTab === 'dependencies' && (
            <DependenciesView
              dependencies={dependencies}
              loading={depsLoading}
              onRescan={() => void refreshDependencies()}
              hostPlatform={summary?.hostPlatform}
              hostArch={summary?.hostArch}
              isElectronRuntime={summary?.isElectronRuntime}
            />
          )}

          {activeTab === 'history' && (
            <BuildHistoryView
              builds={builds}
              onOpenMonitor={(b) => {
                setSelectedBuildId(b.id);
                setActiveTab('monitor');
              }}
            />
          )}

          {activeTab === 'artifacts' && (
            <ArtifactsView
              artifacts={artifacts}
              onArtifactsChanged={() => void refreshCoreData()}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={settings}
              onSettingsUpdated={(next) => {
                setSettings(next);
                applyTheme(next.theme);
              }}
            />
          )}
        </main>
      </div>

      <ImportProjectModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(proj) => {
          setActiveProjectId(proj.id);
          setActiveTab('projects');
          void refreshCoreData();
          void refreshDependencies(proj);
        }}
        onSelectBuildTarget={(proj, target) => {
          void handleOpenProjectForBuild(proj, target);
          void refreshDependencies(proj);
        }}
      />
    </div>
  );
}
