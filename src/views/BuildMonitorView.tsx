import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  OctagonX,
  RotateCcw,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import { studioBridge } from '../services/studioBridge.ts';
import type { BuildDiagnostic, BuildLogEntry, BuildRecord, BuildStatus } from '../shared/types.ts';
import { formatDateTime, formatDuration, platformLabel } from '../utils/format.ts';

interface BuildMonitorViewProps {
  builds: BuildRecord[];
  selectedBuildId: string | null;
  onSelectBuildId: (id: string) => void;
  onBuildsUpdated: () => void;
  onRetryBuildStarted?: (build: BuildRecord) => void;
}

const ORDERED_STAGES: BuildStatus[] = [
  'Queued',
  'Preparing',
  'Installing Dependencies',
  'Building Web Assets',
  'Preparing Native Project',
  'Compiling',
  'Packaging',
  'Completed',
];

const ACTIVE_STATUSES = new Set<BuildStatus>([
  'Queued',
  'Preparing',
  'Installing Dependencies',
  'Building Web Assets',
  'Preparing Native Project',
  'Compiling',
  'Packaging',
]);

export function BuildMonitorView({
  builds,
  selectedBuildId,
  onSelectBuildId,
  onBuildsUpdated,
  onRetryBuildStarted,
}: BuildMonitorViewProps) {
  const activeBuild = builds.find((b) => b.id === selectedBuildId) ?? builds[0] ?? null;

  const [logs, setLogs] = useState<BuildLogEntry[]>([]);
  const [diagnostics, setDiagnostics] = useState<BuildDiagnostic[]>([]);
  const [liveStatus, setLiveStatus] = useState<BuildStatus | null>(null);
  const [liveProgress, setLiveProgress] = useState<number | null>(null);
  const [filterErrors, setFilterErrors] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cleanRetryOpen, setCleanRetryOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryKeystorePassword, setRetryKeystorePassword] = useState('');
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeBuild) {
      setLogs([]);
      setLiveStatus(null);
      setLiveProgress(null);
      return;
    }

    setLiveStatus(activeBuild.status);
    setLiveProgress(activeBuild.stageProgress);

    let active = true;
    studioBridge
      .getBuildLogs(activeBuild.id)
      .then((initial) => {
        if (active) setLogs(initial);
      })
      .catch(() => {
        // ignore
      });

    if (activeBuild.status === 'Failed' || activeBuild.status === 'Cancelled') {
      studioBridge
        .getBuildDiagnostics(activeBuild.id)
        .then((diags) => {
          if (active) setDiagnostics(diags);
        })
        .catch(() => {
          // ignore
        });
    } else {
      setDiagnostics([]);
    }

    const unsubscribe = studioBridge.subscribeToBuild(activeBuild.id, (evt) => {
      if (!active) return;
      if (evt.type === 'log' && evt.entry) {
        setLogs((prev) => [...prev, evt.entry as BuildLogEntry]);
      } else if (evt.type === 'status') {
        if (typeof evt.status === 'string') {
          setLiveStatus(evt.status as BuildStatus);
        }
        if (typeof evt.stageProgress === 'number') {
          setLiveProgress(evt.stageProgress);
        }
        if (
          evt.status === 'Completed' ||
          evt.status === 'Failed' ||
          evt.status === 'Cancelled'
        ) {
          studioBridge
            .getBuildDiagnostics(activeBuild.id)
            .then((diags) => {
              if (active) setDiagnostics(diags);
            })
            .catch(() => {});
          onBuildsUpdated();
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeBuild?.id]);

  const currentStatus = liveStatus ?? activeBuild?.status ?? 'Queued';
  const currentProgress = liveProgress ?? activeBuild?.stageProgress ?? 0;
  const isRunning = ACTIVE_STATUSES.has(currentStatus);

  useEffect(() => {
    if (!activeBuild) return;
    if (!isRunning) {
      setElapsedMs(activeBuild.durationMs ?? 0);
      return;
    }
    const startTs = new Date(activeBuild.startedAt).getTime();
    const timer = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startTs));
    }, 500);
    return () => clearInterval(timer);
  }, [activeBuild?.id, activeBuild?.startedAt, activeBuild?.durationMs, isRunning]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs.length]);

  const visibleLogs = useMemo(() => {
    if (!filterErrors) return logs;
    return logs.filter(
      (l) =>
        l.stream === 'stderr' ||
        l.stage === 'Failed' ||
        l.message.toLowerCase().includes('error')
    );
  }, [logs, filterErrors]);

  async function handleCancel() {
    if (!activeBuild) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await studioBridge.cancelBuild(activeBuild.id);
      onBuildsUpdated();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Failed to cancel build.');
    } finally {
      setCancelling(false);
    }
  }

  async function handleCleanAndRetry() {
    if (!activeBuild) return;
    setRetrying(true);
    setCancelError(null);
    try {
      const secrets = retryKeystorePassword.trim() ? [retryKeystorePassword.trim()] : undefined;
      const res = await studioBridge.cleanRetryBuild(activeBuild.id, true, secrets);
      setCleanRetryOpen(false);
      setRetryKeystorePassword('');
      onRetryBuildStarted?.(res.build);
      onBuildsUpdated();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Clean workspace & retry failed.');
    } finally {
      setRetrying(false);
    }
  }

  if (!activeBuild) {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-10 text-center">
        <Terminal className="w-8 h-8 text-slate-400 mx-auto mb-3" />
        <h1 className="text-base font-semibold text-slate-900 dark:text-white">
          No Build Jobs Recorded
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Start a build in Build Application to monitor real-time stdout, stderr, and stage progress here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Build Monitor
            </h1>
            <GuideTooltip textId="Pantau proses build lokal secara langsung dari stdout dan stderr. Progress mencerminkan tahapan proses sebenarnya." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {activeBuild.projectName} · {platformLabel(activeBuild.platform)} · v{activeBuild.version}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeBuild.id}
            onChange={(e) => onSelectBuildId(e.target.value)}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono max-w-xs focus:border-cyan-500 focus:outline-none"
          >
            {builds.map((b) => (
              <option key={b.id} value={b.id}>
                {b.projectName} ({b.platform}) — {b.status}
              </option>
            ))}
          </select>

          {!isRunning && (currentStatus === 'Failed' || currentStatus === 'Cancelled') && (
            <button
              type="button"
              onClick={() => {
                setCancelError(null);
                setCleanRetryOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border border-cyan-600/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Clean Workspace &amp; Retry Build
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              onClick={handleCancel}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-red-600 hover:bg-red-500 text-white disabled:opacity-50 whitespace-nowrap"
            >
              <OctagonX className="w-3.5 h-3.5" />
              {cancelling ? 'Cancelling...' : 'Cancel Build'}
            </button>
          )}
        </div>
      </div>

      {cancelError && (
        <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {cancelError}
        </div>
      )}

      {/* Stage & Telemetry Strip */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Build Status</div>
            <div
              className={`mt-1 font-semibold flex items-center gap-1.5 ${
                currentStatus === 'Completed'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : currentStatus === 'Failed'
                    ? 'text-red-700 dark:text-red-400'
                    : currentStatus === 'Cancelled'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-cyan-700 dark:text-cyan-400'
              }`}
            >
              {currentStatus === 'Completed' ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : currentStatus === 'Failed' ? (
                <XCircle className="w-4 h-4" />
              ) : (
                <Clock className="w-4 h-4" />
              )}
              {currentStatus}
            </div>
          </div>

          <div>
            <div className="text-slate-500 dark:text-slate-400">Pipeline Progress</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
              {currentProgress}%
            </div>
          </div>

          <div>
            <div className="text-slate-500 dark:text-slate-400">Duration</div>
            <div className="mt-1 font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
              {formatDuration(elapsedMs)}
            </div>
          </div>

          <div>
            <div className="text-slate-500 dark:text-slate-400">Started At</div>
            <div className="mt-1 font-mono tabular-nums text-slate-700 dark:text-slate-200">
              {formatDateTime(activeBuild.startedAt)}
            </div>
          </div>
        </div>

        {/* Real Progress Bar */}
        <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              currentStatus === 'Failed'
                ? 'bg-red-600'
                : currentStatus === 'Cancelled'
                  ? 'bg-amber-500'
                  : currentStatus === 'Completed'
                    ? 'bg-emerald-500'
                    : 'bg-cyan-500'
            }`}
            style={{ width: `${Math.min(100, Math.max(4, currentProgress))}%` }}
          />
        </div>

        {/* Stage Stepper */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-[11px]">
          {ORDERED_STAGES.map((st, idx) => {
            const currentIdx = ORDERED_STAGES.indexOf(currentStatus);
            const reached =
              currentStatus === 'Completed' || (currentIdx >= 0 && idx <= currentIdx);
            return (
              <span
                key={st}
                className={`font-medium ${
                  st === currentStatus
                    ? 'text-cyan-700 dark:text-cyan-400'
                    : reached
                      ? 'text-slate-700 dark:text-slate-300'
                      : 'text-slate-400 dark:text-slate-600'
                }`}
              >
                {idx + 1}. {st}
              </span>
            );
          })}
        </div>
      </div>

      {/* Error Diagnostics */}
      {diagnostics.length > 0 && (
        <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/25 p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-red-800 dark:text-red-300">
            <AlertTriangle className="w-4 h-4" />
            Automated Build Diagnostics ({diagnostics.length})
          </div>
          <div className="divide-y divide-red-200 dark:divide-red-900/40">
            {diagnostics.map((d) => (
              <div key={d.code} className="py-2.5 first:pt-0 last:pb-0 text-xs space-y-1">
                <div className="font-semibold text-red-900 dark:text-red-200">{d.title}</div>
                <div className="font-mono text-[11px] text-red-700 dark:text-red-400 break-all">
                  {d.detail}
                </div>
                <div className="text-slate-700 dark:text-slate-300">{d.remediationEn}</div>
                <div className="text-slate-600 dark:text-slate-400">
                  Panduan: {d.remediationId}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Output / Error Console */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 bg-slate-900">
          <span className="text-xs font-mono text-slate-300">
            Build Console · {visibleLogs.length} lines
          </span>
          <div className="flex items-center gap-1 p-0.5 rounded bg-slate-800">
            <button
              type="button"
              onClick={() => setFilterErrors(false)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                !filterErrors ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All Output
            </button>
            <button
              type="button"
              onClick={() => setFilterErrors(true)}
              className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                filterErrors ? 'bg-red-900/70 text-red-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Errors Only
            </button>
          </div>
        </div>

        <div className="p-4 h-[420px] overflow-y-auto font-mono text-xs leading-relaxed space-y-1">
          {visibleLogs.length === 0 ? (
            <div className="text-slate-500">
              {filterErrors ? 'No error output recorded for this build.' : 'Waiting for build process output...'}
            </div>
          ) : (
            visibleLogs.map((entry, idx) => (
              <div
                key={idx}
                className={`flex gap-3 ${
                  entry.stream === 'stderr'
                    ? 'text-red-400'
                    : entry.stream === 'system'
                      ? 'text-cyan-400'
                      : 'text-slate-200'
                }`}
              >
                <span className="text-slate-600 shrink-0 select-none">
                  {new Date(entry.timestamp).toLocaleTimeString([], {
                    hour12: false,
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
                <span className="break-all whitespace-pre-wrap">{entry.message}</span>
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>
      </div>

      {/* Clean Workspace & Retry Confirmation Modal */}
      {cleanRetryOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Clean Workspace &amp; Retry Build
              </h3>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                Meri App Builder will delete{' '}
                <span className="font-mono text-slate-900 dark:text-white">node_modules</span> and{' '}
                <span className="font-mono text-slate-900 dark:text-white">package-lock.json</span>{' '}
                only inside Meri&apos;s temporary managed workspace for{' '}
                <span className="font-semibold text-slate-900 dark:text-white">
                  {activeBuild.projectName}
                </span>
                , then re-approve and re-run the{' '}
                <span className="font-mono">{platformLabel(activeBuild.platform)}</span> build.
              </p>

              <div className="rounded border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-emerald-800 dark:text-emerald-300">
                Your original project source folder will remain untouched. Useful for resolving
                Windows native binding (<span className="font-mono">optionalDependencies</span>) or
                corrupted lockfile errors.
              </div>

              {activeBuild.platform === 'android' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Keystore Password (Optional, only if retrying signed release APK/AAB)
                  </label>
                  <input
                    type="password"
                    value={retryKeystorePassword}
                    onChange={(e) => setRetryKeystorePassword(e.target.value)}
                    placeholder="Memory-only session signing password"
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCleanRetryOpen(false);
                  setRetryKeystorePassword('');
                }}
                disabled={retrying}
                className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCleanAndRetry}
                disabled={retrying}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {retrying ? 'Cleaning & Retrying...' : 'Approve, Clean & Retry Build'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
