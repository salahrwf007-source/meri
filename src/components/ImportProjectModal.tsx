import {
  ArrowRight,
  CheckCircle2,
  FileArchive,
  FolderOpen,
  Monitor,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { studioBridge } from '../services/studioBridge.ts';
import type { ProjectRecord } from '../shared/types.ts';
import { formatBytes } from '../utils/format.ts';
import { GuideTooltip } from './GuideTooltip.tsx';

interface ImportProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (project: ProjectRecord) => void;
  onSelectBuildTarget: (project: ProjectRecord, target: 'windows' | 'android') => void;
}

export function ImportProjectModal({
  isOpen,
  onClose,
  onImported,
  onSelectBuildTarget,
}: ImportProjectModalProps) {
  const isElectron = studioBridge.isElectron();
  const [mode, setMode] = useState<'folder' | 'zip'>(isElectron ? 'folder' : 'zip');
  const [step, setStep] = useState<'input' | 'choose-target'>('input');
  const [importedProject, setImportedProject] = useState<ProjectRecord | null>(null);

  const [folderPath, setFolderPath] = useState('');
  const [customName, setCustomName] = useState('');
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMode(studioBridge.isElectron() ? 'folder' : 'zip');
      setStep('input');
      setImportedProject(null);
      setError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function resetAndClose() {
    setStep('input');
    setImportedProject(null);
    setFolderPath('');
    setCustomName('');
    setZipFile(null);
    setError(null);
    onClose();
  }

  function handleImportSuccess(proj: ProjectRecord) {
    setImportedProject(proj);
    setStep('choose-target');
    setFolderPath('');
    setCustomName('');
    setZipFile(null);
    setError(null);
  }

  async function handleBrowseFolder() {
    setError(null);
    try {
      const picked = await studioBridge.selectFolder();
      if (picked) {
        setFolderPath(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open folder picker.');
    }
  }

  async function handleSubmitFolder(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const proj = await studioBridge.importFolder(folderPath, customName || undefined);
      handleImportSuccess(proj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Folder import failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmitZip(e: FormEvent) {
    e.preventDefault();
    if (!zipFile) {
      setError('Select a .zip archive first.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const proj = await studioBridge.importZipFile(zipFile);
      handleImportSuccess(proj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ZIP import failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateStarter() {
    setError(null);
    setLoading(true);
    try {
      const proj = await studioBridge.createStarterProject();
      handleImportSuccess(proj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create starter workspace.');
    } finally {
      setLoading(false);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setZipFile(file);
    setError(null);
    e.target.value = '';
  }

  function handleChooseTarget(target: 'windows' | 'android') {
    if (!importedProject) return;
    const project = importedProject;
    resetAndClose();
    onSelectBuildTarget(project, target);
  }

  function handleInspectProject() {
    if (!importedProject) return;
    const project = importedProject;
    resetAndClose();
    onImported(project);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="w-full max-w-xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <h2 id="import-modal-title" className="text-base font-semibold">
              {step === 'input'
                ? 'Import Existing Project'
                : 'Project Ready — Choose Build Target'}
            </h2>
            <GuideTooltip
              textId={
                step === 'input'
                  ? 'Impor folder source code aplikasi web yang sudah jadi atau unggah arsip ZIP untuk dianalisis kompatibilitasnya.'
                  : 'Proyek berhasil diimpor. Pilih langsung apakah Anda ingin mengemas proyek ini menjadi aplikasi Windows (.exe) atau Android (.apk / .aab).'
              }
            />
          </div>
          <button
            type="button"
            onClick={step === 'choose-target' ? handleInspectProject : resetAndClose}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'input' ? (
          <div className="p-6 space-y-5">
            <div className="flex items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setMode('zip');
                  setError(null);
                }}
                className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  mode === 'zip'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <FileArchive className="w-3.5 h-3.5" />
                ZIP Archive
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('folder');
                  setError(null);
                }}
                className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  mode === 'folder'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Local Folder Path
              </button>
            </div>

            {error && (
              <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            {mode === 'folder' ? (
              <form onSubmit={handleSubmitFolder} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Source Directory Path
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={folderPath}
                      onChange={(e) => setFolderPath(e.target.value)}
                      placeholder={isElectron ? 'C:\\Projects\\my-web-app' : '/path/to/your/web-project'}
                      className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-mono focus:border-cyan-500 focus:outline-none"
                      required
                    />
                    {isElectron && (
                      <button
                        type="button"
                        onClick={handleBrowseFolder}
                        className="px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        Browse...
                      </button>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    {isElectron
                      ? 'Meri App Builder indexes the folder non-destructively. Removing it later never deletes your files.'
                      : 'Reads a folder on the host running the studio server. In browser preview, use ZIP Archive to upload from your device.'}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Display Name (optional)
                  </label>
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Auto-detected from package.json"
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm focus:border-cyan-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={handleCreateStarter}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline disabled:opacity-50 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Create Local Test Web App
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50 whitespace-nowrap"
                    >
                      {loading ? 'Analyzing...' : 'Import & Analyze'}
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <form onSubmit={handleSubmitZip} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Select Project ZIP Archive
                  </label>
                  <label className="flex flex-col items-center justify-center rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-4 py-8 cursor-pointer hover:border-cyan-500 transition-colors">
                    <FileArchive className="w-6 h-6 text-slate-400 mb-2" />
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300 text-center">
                      {zipFile ? zipFile.name : 'Choose a .zip file containing your web project'}
                    </span>
                    <span className="text-[11px] text-slate-500 mt-1 text-center">
                      Extracted safely inside studio workspace with path-traversal protection
                    </span>
                    <input
                      type="file"
                      accept=".zip,application/zip"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={handleCreateStarter}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline disabled:opacity-50 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Create Local Test Web App
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={loading || !zipFile}
                      className="px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50 whitespace-nowrap"
                    >
                      {loading ? 'Extracting...' : 'Extract & Analyze'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        ) : (
          importedProject && (
            <div className="p-6 space-y-5">
              <div className="rounded-md border border-emerald-300/80 dark:border-emerald-900/60 bg-emerald-50/80 dark:bg-emerald-950/30 px-4 py-3.5 flex items-start gap-3">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {importedProject.name}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <span>{importedProject.techInfo.framework.join(' / ')}</span>
                    <span aria-hidden="true">·</span>
                    <span>{importedProject.techInfo.language}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatBytes(importedProject.sizeBytes)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{importedProject.compatibility.overallScore}</span>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Select target platform to continue directly to Build Application:
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => handleChooseTarget('windows')}
                    className="group text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 hover:border-cyan-500 hover:bg-cyan-500/5 p-4 transition-colors"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                        <Monitor className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                        Build for Windows
                      </span>
                      <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-cyan-500 transition-colors" />
                    </div>
                    <div className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                      Electron + Electron Builder
                    </div>
                    <div className="mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      EXE (NSIS Installer / Portable)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleChooseTarget('android')}
                    className="group text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 hover:border-cyan-500 hover:bg-cyan-500/5 p-4 transition-colors"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                        <Smartphone className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                        Build for Android
                      </span>
                      <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-cyan-500 transition-colors" />
                    </div>
                    <div className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                      Capacitor + Gradle
                    </div>
                    <div className="mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      APK (Debug / Release) · AAB
                    </div>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Panduan: Pilih Windows atau Android untuk langsung membuka halaman Build.
                </span>
                <button
                  type="button"
                  onClick={handleInspectProject}
                  className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-cyan-600 dark:hover:text-cyan-400 hover:underline whitespace-nowrap"
                >
                  Inspect in My Projects
                </button>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}
