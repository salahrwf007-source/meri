import {
  Archive,
  Copy,
  Download,
  FolderOpen,
  PackageCheck,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import { studioBridge } from '../services/studioBridge.ts';
import type { ArtifactRecord } from '../shared/types.ts';
import { formatBytes, formatDateTime, platformLabel } from '../utils/format.ts';

interface ArtifactsViewProps {
  artifacts: ArtifactRecord[];
  onArtifactsChanged: () => void;
}

export function ArtifactsView({ artifacts, onArtifactsChanged }: ArtifactsViewProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [copyTargetId, setCopyTargetId] = useState<string | null>(null);
  const [copyDestDir, setCopyDestDir] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isElectron = studioBridge.isElectron();

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleZipSelected() {
    if (selectedIds.length === 0) return;
    setError(null);
    setMessage(null);
    try {
      await studioBridge.zipArtifacts(selectedIds);
      setMessage('Artifact ZIP archive prepared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ZIP creation failed.');
    }
  }

  async function handleCopyConfirm() {
    if (!copyTargetId || !copyDestDir.trim()) return;
    setError(null);
    setMessage(null);
    try {
      const copiedTo = await studioBridge.copyArtifact(copyTargetId, copyDestDir.trim());
      setMessage(`Copied artifact to ${copiedTo}`);
      setCopyTargetId(null);
      setCopyDestDir('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Copy failed.');
    }
  }

  async function handleDelete(artifact: ArtifactRecord) {
    setError(null);
    setMessage(null);
    try {
      await studioBridge.deleteArtifact(artifact.id);
      setSelectedIds((prev) => prev.filter((id) => id !== artifact.id));
      onArtifactsChanged();
      setMessage(`Deleted ${artifact.fileName} from disk and registry.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Artifacts
            </h1>
            <GuideTooltip textId="Menampilkan hasil build yang benar-benar tersedia di disk (APK, AAB, EXE, APP, DMG, PKG, atau bundel ZIP). File gagal tidak pernah ditampilkan." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Disk-verified build outputs · APK, AAB, EXE, APP, DMG, PKG & ZIP bundles
          </p>
        </div>

        <button
          type="button"
          disabled={selectedIds.length === 0}
          onClick={handleZipSelected}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40 whitespace-nowrap"
        >
          <Archive className="w-3.5 h-3.5" />
          Archive Selected ({selectedIds.length})
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {message && (
        <div className="rounded-md border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {message}
        </div>
      )}

      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {artifacts.length === 0 ? (
          <div className="p-10 text-center">
            <PackageCheck className="w-8 h-8 text-slate-400 mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              No verified build artifacts on disk yet.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Completed builds appear here only after output files are verified in the output folder.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4 w-10"></th>
                  <th className="py-3 px-4 font-medium">File Name</th>
                  <th className="py-3 px-4 font-medium">Project · Target</th>
                  <th className="py-3 px-4 font-medium">Version</th>
                  <th className="py-3 px-4 font-medium text-right">Size</th>
                  <th className="py-3 px-4 font-medium">Built</th>
                  <th className="py-3 px-5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {artifacts.map((art) => (
                  <tr
                    key={art.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(art.id)}
                        onChange={() => toggleSelect(art.id)}
                        aria-label={`Select ${art.fileName}`}
                        className="rounded border-slate-300 dark:border-slate-700"
                      />
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300">
                          .{art.fileType}
                        </span>
                        <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          {art.fileName}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-sm mt-0.5">
                        {art.filePath}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                      {art.projectName} · {platformLabel(art.platform)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {art.version}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-200">
                      {formatBytes(art.sizeBytes)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(art.createdAt)}
                    </td>
                    <td className="py-3 px-5">
                      <div className="flex items-center justify-end gap-1.5">
                        {isElectron ? (
                          <button
                            type="button"
                            onClick={() => studioBridge.revealInFolder(art.filePath)}
                            title="Open Artifact Folder"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-cyan-600/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            Open
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              studioBridge.downloadArtifactInBrowser(art.id, art.fileName)
                            }
                            title={`Download .${art.fileType.toUpperCase()}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-cyan-600/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setCopyTargetId(art.id);
                            setCopyDestDir('');
                          }}
                          title="Copy to Folder"
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:border-cyan-500 text-slate-600 dark:text-slate-300"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(art)}
                          title="Delete Artifact"
                          className="p-1.5 rounded border border-slate-200 dark:border-slate-700 hover:border-red-500 text-red-600 dark:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Copy Destination Dialog */}
      {copyTargetId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Copy Artifact to Local Folder
            </h3>
            <div className="flex gap-2">
              <input
                type="text"
                value={copyDestDir}
                onChange={(e) => setCopyDestDir(e.target.value)}
                placeholder={isElectron ? 'C:\\Releases' : '/tmp/releases'}
                className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono focus:border-cyan-500 focus:outline-none"
              />
              {isElectron && (
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await studioBridge.selectFolder();
                    if (picked) setCopyDestDir(picked);
                  }}
                  className="px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs"
                >
                  Browse
                </button>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCopyTargetId(null)}
                className="px-3.5 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCopyConfirm}
                className="px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white"
              >
                Copy File
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
