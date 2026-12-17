import {
  AlertTriangle,
  Apple,
  BookmarkPlus,
  CheckCircle2,
  FolderOpen,
  ImagePlus,
  KeyRound,
  Monitor,
  Play,
  Save,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { GuideTooltip } from '../components/GuideTooltip.tsx';
import { studioBridge } from '../services/studioBridge.ts';
import {
  ANDROID_PERMISSION_GROUPS,
  DEFAULT_ANDROID_PERMISSIONS,
  parseCustomAndroidPermissions,
  resolveEffectiveAndroidPermissions,
} from '../shared/androidPermissions.ts';
import type {
  AndroidPlatformConfig,
  ApplePlatformConfig,
  BuildCommandPlan,
  BuildMode,
  BuildRecord,
  ConfigPreset,
  GoogleServicesStatus,
  KeystoreInfo,
  PlatformId,
  ProjectRecord,
  StudioSettings,
  WindowsPlatformConfig,
} from '../shared/types.ts';

interface BuildAppViewProps {
  projects: ProjectRecord[];
  activeProjectId: string | null;
  selectedPlatform: PlatformId;
  settings: StudioSettings;
  onSelectPlatform: (platform: PlatformId) => void;
  onSelectProjectId: (id: string) => void;
  onBuildStarted: (build: BuildRecord) => void;
}

const PLATFORMS: Array<{
  id: PlatformId;
  title: string;
  subtitle: string;
  outputs: string;
  phaseNote: string;
}> = [
  {
    id: 'android',
    title: 'Android',
    subtitle: 'Capacitor + Gradle',
    outputs: 'APK · AAB',
    phaseNote: 'Primary Target',
  },
  {
    id: 'windows',
    title: 'Windows',
    subtitle: 'Electron + Electron Builder',
    outputs: 'EXE (NSIS / Portable)',
    phaseNote: 'Primary Target',
  },
  {
    id: 'ios',
    title: 'iOS / iPadOS',
    subtitle: 'Capacitor iOS',
    outputs: 'IPA (Requires macOS + Xcode)',
    phaseNote: 'Prep Architecture',
  },
  {
    id: 'macos',
    title: 'macOS',
    subtitle: 'Electron macOS',
    outputs: 'APP · DMG · PKG (Requires macOS)',
    phaseNote: 'Prep Architecture',
  },
];

function computeMeriFallbackAppId(projectName: string): string {
  const rawSlug = (projectName || 'meriapp')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/[^a-z0-9]/g, '');
  const slug = /^[a-z]/.test(rawSlug) ? rawSlug : `app${rawSlug || 'meri'}`;
  return `com.meri.${slug}`;
}

export function BuildAppView({
  projects,
  activeProjectId,
  selectedPlatform,
  settings,
  onSelectPlatform,
  onSelectProjectId,
  onBuildStarted,
}: BuildAppViewProps) {
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;
  const platform = selectedPlatform;

  const isAppleTarget = platform === 'ios' || platform === 'macos';
  const isMacBrowser =
    typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

  const [buildMode, setBuildMode] = useState<BuildMode>(
    isAppleTarget && !isMacBrowser ? 'web-verify' : 'full-native'
  );
  const [useLegacyPeerDeps, setUseLegacyPeerDeps] = useState<boolean>(settings.useLegacyPeerDeps);
  const [customNpmInstallFlags, setCustomNpmInstallFlags] = useState<string>(
    settings.customNpmInstallFlags
  );
  const [config, setConfig] = useState<
    AndroidPlatformConfig | WindowsPlatformConfig | ApplePlatformConfig | null
  >(null);
  const configRef = useRef(config);
  configRef.current = config;
  const [configLoading, setConfigLoading] = useState(false);
  const [keystorePassword, setKeystorePassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmPlan, setConfirmPlan] = useState<BuildCommandPlan | null>(null);
  const [starting, setStarting] = useState(false);
  const [iconPreviewUrl, setIconPreviewUrl] = useState<string | null>(null);
  const [iconUploading, setIconUploading] = useState(false);
  const iconInputRef = useRef<HTMLInputElement | null>(null);
  const [googleServicesStatus, setGoogleServicesStatus] = useState<GoogleServicesStatus | null>(
    null
  );
  const [googleServicesUploading, setGoogleServicesUploading] = useState(false);
  const googleServicesInputRef = useRef<HTMLInputElement | null>(null);

  const [presets, setPresets] = useState<ConfigPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [keystoreInfo, setKeystoreInfo] = useState<KeystoreInfo | null>(null);
  const [keystoreModalOpen, setKeystoreModalOpen] = useState(false);
  const [ksForm, setKsForm] = useState({
    outputPath: '',
    alias: 'meri-release',
    storePassword: '',
    keyPassword: '',
    commonName: 'Meri App Builder',
    organization: 'Meri Studio',
  });

  useEffect(() => {
    setUseLegacyPeerDeps(settings.useLegacyPeerDeps);
    setCustomNpmInstallFlags(settings.customNpmInstallFlags);
  }, [settings.useLegacyPeerDeps, settings.customNpmInstallFlags]);

  useEffect(() => {
    if (isAppleTarget && !isMacBrowser) {
      setBuildMode('web-verify');
    } else if (!isAppleTarget && buildMode === 'web-verify') {
      setBuildMode('full-native');
    }
  }, [platform]);

  useEffect(() => {
    if (!activeProject) {
      setConfig(null);
      setConfigLoading(false);
      return;
    }
    let cancelled = false;
    setConfig(null);
    setConfigLoading(true);
    setError(null);
    setStatusMsg(null);
    setKeystoreInfo(null);
    setIconPreviewUrl(null);
    Promise.all([
      studioBridge.getProjectConfig(activeProject.id, platform),
      studioBridge.listPresets(platform),
    ])
      .then(([cfgRes, presetList]) => {
        if (!cancelled) {
          const loadedCfg =
            platform === 'android'
              ? {
                  ...(cfgRes.config as AndroidPlatformConfig),
                  permissions: Array.isArray((cfgRes.config as AndroidPlatformConfig).permissions)
                    ? (cfgRes.config as AndroidPlatformConfig).permissions
                    : [...DEFAULT_ANDROID_PERMISSIONS],
                  customPermissions:
                    (cfgRes.config as AndroidPlatformConfig).customPermissions ?? '',
                }
              : cfgRes.config;
          setConfig(loadedCfg);
          setPresets(presetList);
          setSelectedPresetId('');
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load configuration');
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, platform]);

  useEffect(() => {
    const trimmedIcon = config?.iconPath?.trim() || '';
    if (!activeProject || configLoading || !trimmedIcon) {
      setIconPreviewUrl(null);
      return;
    }
    let cancelled = false;
    studioBridge
      .getProjectIconPreview(activeProject.id, trimmedIcon)
      .then((res) => {
        if (!cancelled) {
          setIconPreviewUrl(res.exists && res.previewDataUrl ? res.previewDataUrl : null);
        }
      })
      .catch(() => {
        if (!cancelled) setIconPreviewUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, config?.iconPath, configLoading]);

  const androidEnableFirebase =
    platform === 'android' && Boolean((config as AndroidPlatformConfig | null)?.enableFirebase);
  const androidGoogleServicesPath =
    platform === 'android'
      ? ((config as AndroidPlatformConfig | null)?.googleServicesPath ?? '')
      : '';

  useEffect(() => {
    if (!activeProject || configLoading || platform !== 'android' || !androidEnableFirebase) {
      setGoogleServicesStatus(null);
      return;
    }
    let cancelled = false;
    studioBridge
      .inspectProjectGoogleServices(activeProject.id, androidGoogleServicesPath)
      .then((res) => {
        if (cancelled) return;
        setGoogleServicesStatus(res);
        const primaryPkg = res.primaryPackageName || res.packageNames?.[0] || '';
        const prev = configRef.current;
        if (res.found && primaryPkg && prev && 'buildVariant' in prev) {
          const fallbackId = computeMeriFallbackAppId(activeProject.name);
          const currentId = prev.appId.trim();
          if ((!currentId || currentId === fallbackId) && currentId !== primaryPkg) {
            setConfig({ ...prev, appId: primaryPkg });
            setStatusMsg(
              `App ID automatically matched to "${primaryPkg}" from google-services.json.`
            );
          }
        }
      })
      .catch(() => {
        if (!cancelled) setGoogleServicesStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeProject?.id,
    activeProject?.name,
    platform,
    configLoading,
    androidEnableFirebase,
    androidGoogleServicesPath,
  ]);

  async function handleSaveConfig() {
    if (!activeProject || !config || configLoading) return;
    setSaving(true);
    setError(null);
    setStatusMsg(null);
    try {
      await studioBridge.saveProjectConfig(activeProject.id, platform, config);
      setStatusMsg('Platform configuration saved to local SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  }

  async function handleIconFileUpload(file: File) {
    if (!activeProject || !config || configLoading) return;
    setIconUploading(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await studioBridge.uploadProjectIcon(activeProject.id, file);
      const nextConfig = { ...config, iconPath: res.iconPath } as typeof config;
      setConfig(nextConfig);
      setIconPreviewUrl(res.previewDataUrl);
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      setStatusMsg(`Logo "${res.fileName}" uploaded and saved for ${platform.toUpperCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload application logo.');
    } finally {
      setIconUploading(false);
      if (iconInputRef.current) {
        iconInputRef.current.value = '';
      }
    }
  }

  async function handleBrowseLocalIcon() {
    if (!activeProject || !config || configLoading) return;
    setError(null);
    const picked = await studioBridge.selectFile([
      { name: 'App Icon Images', extensions: ['png', 'ico', 'jpg', 'jpeg', 'webp'] },
    ]);
    if (!picked) return;
    setIconUploading(true);
    setStatusMsg(null);
    try {
      const res = await studioBridge.saveProjectIconFromPath(activeProject.id, picked);
      const nextConfig = { ...config, iconPath: res.iconPath } as typeof config;
      setConfig(nextConfig);
      setIconPreviewUrl(res.previewDataUrl);
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      setStatusMsg(`Logo "${res.fileName}" linked and saved for ${platform.toUpperCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import icon file.');
    } finally {
      setIconUploading(false);
    }
  }

  async function handleClearIcon() {
    if (!activeProject || !config || configLoading) return;
    const nextConfig = { ...config, iconPath: '' } as typeof config;
    setConfig(nextConfig);
    setIconPreviewUrl(null);
    setError(null);
    try {
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      setStatusMsg('Custom application logo cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear logo configuration.');
    }
  }

  async function handleGoogleServicesUpload(file: File) {
    if (!activeProject || !config || configLoading || platform !== 'android') return;
    setGoogleServicesUploading(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await studioBridge.uploadProjectGoogleServices(activeProject.id, file);
      const currentCfg = config as AndroidPlatformConfig;
      const fallbackId = computeMeriFallbackAppId(activeProject.name);
      const primaryPkg = res.status.primaryPackageName || res.status.packageNames?.[0] || '';
      const shouldAutoApplyPkg =
        Boolean(primaryPkg) && (!currentCfg.appId.trim() || currentCfg.appId.trim() === fallbackId);
      const nextConfig: AndroidPlatformConfig = {
        ...currentCfg,
        enableFirebase: true,
        googleServicesPath: res.filePath,
        ...(shouldAutoApplyPkg ? { appId: primaryPkg } : {}),
      };
      setConfig(nextConfig);
      setGoogleServicesStatus(res.status);
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      setStatusMsg(
        shouldAutoApplyPkg
          ? `google-services.json loaded and App ID set to "${primaryPkg}".`
          : 'google-services.json loaded and saved for Android Firebase build.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload google-services.json.');
    } finally {
      setGoogleServicesUploading(false);
      if (googleServicesInputRef.current) {
        googleServicesInputRef.current.value = '';
      }
    }
  }

  async function handleBrowseLocalGoogleServices() {
    if (!activeProject || !config || configLoading || platform !== 'android') return;
    setError(null);
    const picked = await studioBridge.selectFile([
      { name: 'Firebase JSON', extensions: ['json'] },
    ]);
    if (!picked) return;
    setGoogleServicesUploading(true);
    setStatusMsg(null);
    try {
      const res = await studioBridge.saveProjectGoogleServicesFromPath(activeProject.id, picked);
      const currentCfg = config as AndroidPlatformConfig;
      const fallbackId = computeMeriFallbackAppId(activeProject.name);
      const primaryPkg = res.status.primaryPackageName || res.status.packageNames?.[0] || '';
      const shouldAutoApplyPkg =
        Boolean(primaryPkg) && (!currentCfg.appId.trim() || currentCfg.appId.trim() === fallbackId);
      const nextConfig: AndroidPlatformConfig = {
        ...currentCfg,
        enableFirebase: true,
        googleServicesPath: res.filePath,
        ...(shouldAutoApplyPkg ? { appId: primaryPkg } : {}),
      };
      setConfig(nextConfig);
      setGoogleServicesStatus(res.status);
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      setStatusMsg(
        shouldAutoApplyPkg
          ? `google-services.json imported and App ID set to "${primaryPkg}".`
          : 'google-services.json imported and saved for Android Firebase build.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import google-services.json.');
    } finally {
      setGoogleServicesUploading(false);
    }
  }

  async function handleClearGoogleServices() {
    if (!activeProject || !config || configLoading || platform !== 'android') return;
    const nextConfig: AndroidPlatformConfig = {
      ...(config as AndroidPlatformConfig),
      googleServicesPath: '',
    };
    setConfig(nextConfig);
    setError(null);
    try {
      await studioBridge.saveProjectConfig(activeProject.id, platform, nextConfig);
      const refreshed = await studioBridge.inspectProjectGoogleServices(activeProject.id, '');
      setGoogleServicesStatus(refreshed);
      setStatusMsg('Cleared manual google-services.json path (reverted to auto-detection).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear google-services.json path.');
    }
  }

  async function handleApplyPreset(presetId: string) {
    setSelectedPresetId(presetId);
    const found = presets.find((p) => p.id === presetId);
    if (!found || !config) return;
    setConfig({ ...config, ...found.config } as typeof config);
    setStatusMsg(`Applied preset "${found.name}". Click Save Config to persist.`);
  }

  async function handleSaveCustomPreset() {
    if (!config || !newPresetName.trim()) return;
    setError(null);
    try {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `preset-${Date.now()}`;
      const saved = await studioBridge.savePreset({
        id,
        name: newPresetName.trim(),
        platform,
        description: `Saved from ${activeProject?.name || 'project'}`,
        config,
        isBuiltIn: false,
        createdAt: new Date().toISOString(),
      });
      setPresets((prev) => [saved, ...prev]);
      setNewPresetName('');
      setPresetModalOpen(false);
      setStatusMsg(`Saved preset "${saved.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preset.');
    }
  }

  async function handleDeleteSelectedPreset() {
    const found = presets.find((p) => p.id === selectedPresetId);
    if (!found || found.isBuiltIn) return;
    setError(null);
    try {
      const deleted = await studioBridge.deletePreset(found.id);
      if (deleted) {
        setPresets((prev) => prev.filter((p) => p.id !== found.id));
        setSelectedPresetId('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete preset.');
    }
  }

  async function handleVerifyKeystore() {
    if (platform !== 'android' || !config) return;
    const ksPath = (config as AndroidPlatformConfig).keystorePath;
    setError(null);
    try {
      const info = await studioBridge.inspectKeystore(ksPath);
      setKeystoreInfo(info);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Keystore verification failed.');
    }
  }

  async function handleGenerateKeystore() {
    if (platform !== 'android' || !config) return;
    setError(null);
    try {
      const info = await studioBridge.generateKeystore(ksForm);
      setKeystoreInfo(info);
      setConfig({
        ...(config as AndroidPlatformConfig),
        keystorePath: info.path,
        keyAlias: ksForm.alias,
        hasKeystore: true,
      });
      setKeystorePassword(ksForm.storePassword);
      setKeystoreModalOpen(false);
      setKsForm((prev) => ({ ...prev, storePassword: '', keyPassword: '' }));
      setStatusMsg(`Created new keystore at ${info.path}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Keystore generation failed.');
    }
  }

  async function handlePrepareLaunch() {
    if (!activeProject || !config) return;
    setError(null);
    try {
      await studioBridge.saveProjectConfig(activeProject.id, platform, config);
      const plan = await studioBridge.getBuildPlan(activeProject.id, platform, buildMode, {
        useLegacyPeerDeps,
        customNpmInstallFlags,
      });
      setConfirmPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate build plan.');
    }
  }

  async function handleConfirmAndRun() {
    if (!activeProject || !confirmPlan) return;
    setStarting(true);
    setError(null);
    try {
      const secrets = keystorePassword.trim() ? [keystorePassword.trim()] : [];
      const build = await studioBridge.startBuild({
        projectId: activeProject.id,
        platform,
        buildMode,
        confirmedScripts: true,
        runtimeSecrets: secrets,
        options: {
          useLegacyPeerDeps,
          customNpmInstallFlags,
        },
      });
      setConfirmPlan(null);
      setKeystorePassword('');
      onBuildStarted(build);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start build.');
    } finally {
      setStarting(false);
    }
  }

  if (!activeProject) {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-10 text-center">
        <h1 className="text-base font-semibold text-slate-900 dark:text-white">
          No Active Project Selected
        </h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Import a web project in My Projects before configuring a target build.
        </p>
      </div>
    );
  }

  const isApplePlatform = platform === 'ios' || platform === 'macos';
  const isMacHost = typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Build Application
            </h1>
            <GuideTooltip textId="Konfigurasikan target platform (Android, Windows, atau persiapan Apple) dan verifikasi perintah lokal sebelum dijalankan." />
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Local packaging pipeline · Zero cloud upload
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Active Project
          </label>
          <select
            value={activeProject.id}
            onChange={(e) => onSelectProjectId(e.target.value)}
            className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium focus:border-cyan-500 focus:outline-none"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Platform Selector Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {PLATFORMS.map((p) => {
          const active = platform === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectPlatform(p.id)}
              className={`text-left rounded-lg border p-4 transition-colors ${
                active
                  ? 'border-cyan-500 bg-cyan-500/10 dark:bg-cyan-500/10'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  {p.title}
                </span>
                {p.id === 'android' ? (
                  <Smartphone className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                ) : p.id === 'windows' ? (
                  <Monitor className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                ) : (
                  <Apple className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                )}
              </div>
              <div className="mt-1 text-xs text-slate-600 dark:text-slate-300">{p.subtitle}</div>
              <div className="mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {p.outputs}
              </div>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {statusMsg && (
        <div className="rounded-md border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {statusMsg}
        </div>
      )}

      {isApplePlatform && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1 text-amber-900 dark:text-amber-200">
            <div className="font-semibold">
              {platform === 'ios'
                ? 'macOS & Xcode Required for Final IPA Build'
                : 'macOS Environment Required for Final APP / DMG / PKG Build'}
            </div>
            <p>
              {platform === 'ios'
                ? 'You can prepare Bundle ID, version, and Capacitor iOS export manifests here. Final IPA signing and compilation require a macOS machine with Xcode.'
                : 'You can prepare Bundle ID, icon, DMG/PKG, and notarization manifests here. Final Electron macOS packaging requires a macOS host.'}
            </p>
            <p className="text-amber-800 dark:text-amber-300">
              Panduan: Anda tetap dapat menyimpan konfigurasi dan paket persiapan web, namun tombol build native Apple dinonaktifkan pada host non-macOS.
            </p>
          </div>
        </div>
      )}

      {/* Configuration Form */}
      {configLoading && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-4">
          <div className="h-5 w-52 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
            <div className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
            <div className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
            <div className="h-10 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
          </div>
        </div>
      )}

      {!configLoading && config && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {platform.toUpperCase()} Packaging Configuration
              </h2>
              <GuideTooltip textId="Pengaturan ini disimpan secara lokal ke SQLite dan dipakai untuk menghasilkan file konfigurasi Capacitor / Electron tanpa merusak source code web Anda." />
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setBuildMode('full-native')}
                disabled={isApplePlatform && !isMacHost}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap disabled:opacity-40 ${
                  buildMode === 'full-native'
                    ? 'bg-white dark:bg-slate-800 text-cyan-700 dark:text-cyan-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {platform === 'android'
                  ? 'Full Native (.apk / .aab)'
                  : platform === 'windows'
                    ? 'Full Native (.exe)'
                    : 'Full Native Binary'}
              </button>
              <button
                type="button"
                onClick={() => setBuildMode('prebuilt-native')}
                disabled={isApplePlatform && !isMacHost}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap disabled:opacity-40 ${
                  buildMode === 'prebuilt-native'
                    ? 'bg-white dark:bg-slate-800 text-cyan-700 dark:text-cyan-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Package Pre-built Output
              </button>
              <button
                type="button"
                onClick={() => setBuildMode('web-verify')}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  buildMode === 'web-verify'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Config &amp; Web ZIP Only
              </button>
            </div>
          </div>

          {buildMode === 'web-verify' && !isApplePlatform && (
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-amber-50/70 dark:bg-amber-950/25 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Bundle Prep Mode (.zip):</span> Mode ini hanya
                mengemas folder <span className="font-mono">dist/</span> dan file konfigurasi menjadi{' '}
                <span className="font-mono">.zip</span> (tidak mengompilasi{' '}
                {platform === 'android' ? '.apk / .aab' : '.exe'}). Pilih{' '}
                <span className="font-semibold">
                  {platform === 'android' ? 'Full Native (.apk / .aab)' : 'Full Native (.exe)'}
                </span>{' '}
                atau <span className="font-semibold">Package Pre-built Output</span> untuk
                menghasilkan installer aplikasi asli.
              </div>
            </div>
          )}

          {buildMode === 'prebuilt-native' && (
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-cyan-50/70 dark:bg-cyan-950/20 text-xs text-cyan-900 dark:text-cyan-200 flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Pre-built Web Output Mode:</span> Meri will package
                your existing compiled web output folder (
                <span className="font-mono font-semibold">
                  {'webDir' in config && config.webDir ? config.webDir : 'dist'}
                </span>
                ) directly into{' '}
                {platform === 'windows' ? '.exe' : platform === 'android' ? '.apk / .aab' : 'native bundle'}{' '}
                inside a clean staging workspace — skipping project{' '}
                <span className="font-mono">npm install</span> and{' '}
                <span className="font-mono">npm run build</span>.
              </div>
            </div>
          )}

          {/* Preset Toolbar */}
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/30 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Configuration Preset:
              </span>
              <select
                value={selectedPresetId}
                onChange={(e) => handleApplyPreset(e.target.value)}
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs focus:border-cyan-500 focus:outline-none"
              >
                <option value="">Select preset to apply...</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {selectedPresetId && !presets.find((p) => p.id === selectedPresetId)?.isBuiltIn && (
                <button
                  type="button"
                  onClick={handleDeleteSelectedPreset}
                  className="p-1.5 rounded border border-slate-300 dark:border-slate-700 text-red-600 dark:text-red-400 hover:border-red-500"
                  title="Delete custom preset"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setPresetModalOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:underline whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Save Current as Preset
            </button>
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            {platform === 'android' && (
              <>
                <Field
                  label="Application Name"
                  value={(config as AndroidPlatformConfig).appName}
                  onChange={(v) => setConfig({ ...(config as AndroidPlatformConfig), appName: v })}
                />
                <div>
                  <Field
                    label="Package ID (appId)"
                    mono
                    value={(config as AndroidPlatformConfig).appId}
                    onChange={(v) => setConfig({ ...(config as AndroidPlatformConfig), appId: v })}
                    guide="ID unik aplikasi Android, misalnya com.perusahaan.namaapp."
                  />
                  {androidEnableFirebase &&
                    googleServicesStatus?.found &&
                    (googleServicesStatus.packageNames?.length ?? 0) > 0 &&
                    googleServicesStatus.packageNames?.includes(
                      (config as AndroidPlatformConfig).appId.trim()
                    ) && (
                      <div className="mt-1.5 rounded border border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Matches <span className="font-mono">google-services.json</span> client (
                          <span className="font-mono">
                            {(config as AndroidPlatformConfig).appId.trim()}
                          </span>
                          ).
                        </span>
                      </div>
                    )}
                  {androidEnableFirebase &&
                    googleServicesStatus?.found &&
                    (googleServicesStatus.packageNames?.length ?? 0) > 0 &&
                    !googleServicesStatus.packageNames?.includes(
                      (config as AndroidPlatformConfig).appId.trim()
                    ) && (
                      <div className="mt-1.5 rounded border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300 flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Does not match <span className="font-mono">google-services.json</span> (
                            <span className="font-mono">
                              {googleServicesStatus.packageNames?.join(', ')}
                            </span>
                            ).
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig({
                              ...(config as AndroidPlatformConfig),
                              appId: googleServicesStatus.packageNames![0],
                            })
                          }
                          className="shrink-0 rounded border border-amber-500/50 px-2 py-0.5 font-mono text-[10px] font-semibold hover:bg-amber-500/15"
                        >
                          Use {googleServicesStatus.packageNames![0]}
                        </button>
                      </div>
                    )}
                </div>
                <Field
                  label="Version Name"
                  mono
                  value={(config as AndroidPlatformConfig).versionName}
                  onChange={(v) =>
                    setConfig({ ...(config as AndroidPlatformConfig), versionName: v })
                  }
                />
                <Field
                  label="Version Code"
                  mono
                  type="number"
                  value={String((config as AndroidPlatformConfig).versionCode)}
                  onChange={(v) =>
                    setConfig({
                      ...(config as AndroidPlatformConfig),
                      versionCode: Number(v) || 1,
                    })
                  }
                />
                <Field
                  label="Web Build Output Directory (webDir)"
                  mono
                  value={(config as AndroidPlatformConfig).webDir}
                  onChange={(v) => setConfig({ ...(config as AndroidPlatformConfig), webDir: v })}
                />
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Android Build Variant
                  </label>
                  <select
                    value={(config as AndroidPlatformConfig).buildVariant}
                    onChange={(e) =>
                      setConfig({
                        ...(config as AndroidPlatformConfig),
                        buildVariant: e.target.value as AndroidPlatformConfig['buildVariant'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="apk-debug">APK Debug (Testing)</option>
                    <option value="apk-release">APK Release (Signed)</option>
                    <option value="aab-release">AAB Release (Play Store)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Screen Orientation
                  </label>
                  <select
                    value={(config as AndroidPlatformConfig).orientation}
                    onChange={(e) =>
                      setConfig({
                        ...(config as AndroidPlatformConfig),
                        orientation: e.target.value as AndroidPlatformConfig['orientation'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                    <option value="sensor">Auto / Sensor</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Status Bar Style
                  </label>
                  <select
                    value={(config as AndroidPlatformConfig).statusBarStyle}
                    onChange={(e) =>
                      setConfig({
                        ...(config as AndroidPlatformConfig),
                        statusBarStyle: e.target.value as AndroidPlatformConfig['statusBarStyle'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="dark">Dark Icons</option>
                    <option value="light">Light Icons</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </div>
                <div className="md:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      <span>Existing Keystore Path (.jks / .keystore)</span>
                      <GuideTooltip textId="Studio tidak pernah menimpa keystore yang sudah ada secara otomatis. Password tidak pernah disimpan ke SQLite maupun log." />
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={(config as AndroidPlatformConfig).keystorePath}
                        onChange={(e) =>
                          setConfig({
                            ...(config as AndroidPlatformConfig),
                            keystorePath: e.target.value,
                            hasKeystore: Boolean(e.target.value.trim()),
                          })
                        }
                        placeholder="e.g. C:\\Keys\\release-key.jks"
                        className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono focus:border-cyan-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleVerifyKeystore}
                        className="px-2.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Verify
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setKsForm((prev) => ({
                            ...prev,
                            outputPath: `${activeProject.sourcePath}/meri-release.jks`,
                          }));
                          setKeystoreModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-md border border-cyan-600/40 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/10 whitespace-nowrap"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        New
                      </button>
                    </div>
                    {keystoreInfo && (
                      <p
                        className={`mt-1.5 text-[11px] ${
                          keystoreInfo.valid
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {keystoreInfo.summary}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field
                      label="Key Alias"
                      mono
                      value={(config as AndroidPlatformConfig).keyAlias}
                      onChange={(v) =>
                        setConfig({ ...(config as AndroidPlatformConfig), keyAlias: v })
                      }
                      placeholder="meri-release"
                    />
                    <Field
                      label="Keystore Password (Memory Only)"
                      type="password"
                      value={keystorePassword}
                      onChange={setKeystorePassword}
                      placeholder="Session signing password"
                    />
                  </div>
                </div>

                {/* Optional Firebase / Push Notifications (google-services.json) */}
                <div className="md:col-span-2 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <label className="inline-flex items-start gap-2.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean((config as AndroidPlatformConfig).enableFirebase)}
                      onChange={(e) =>
                        setConfig({
                          ...(config as AndroidPlatformConfig),
                          enableFirebase: e.target.checked,
                        })
                      }
                      className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>
                      <span className="font-medium text-slate-800 dark:text-slate-200 block">
                        Enable Firebase / Push Notifications (google-services.json)
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Default OFF (standard Android build). When ON, Meri copies google-services.json to android/app/ and applies com.google.gms.google-services. Audio files (.wav/.mp3/.ogg) in public/sounds/, public/raw/, or public/ are automatically copied and normalized to res/raw/.
                      </span>
                    </span>
                  </label>

                  {Boolean((config as AndroidPlatformConfig).enableFirebase) && (
                    <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={googleServicesInputRef}
                          type="file"
                          accept=".json,application/json"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              void handleGoogleServicesUpload(file);
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={googleServicesUploading}
                          onClick={() => googleServicesInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-cyan-600/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          {googleServicesUploading ? 'Loading...' : 'Select google-services.json'}
                        </button>

                        {studioBridge.isElectron() && (
                          <button
                            type="button"
                            disabled={googleServicesUploading}
                            onClick={handleBrowseLocalGoogleServices}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            Browse File...
                          </button>
                        )}

                        {(config as AndroidPlatformConfig).googleServicesPath && (
                          <button
                            type="button"
                            disabled={googleServicesUploading}
                            onClick={handleClearGoogleServices}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-400/60 disabled:opacity-50 whitespace-nowrap"
                          >
                            <X className="w-3.5 h-3.5" />
                            Clear Path
                          </button>
                        )}
                      </div>

                      <input
                        type="text"
                        value={(config as AndroidPlatformConfig).googleServicesPath ?? ''}
                        onChange={(e) =>
                          setConfig({
                            ...(config as AndroidPlatformConfig),
                            googleServicesPath: e.target.value,
                          })
                        }
                        placeholder="Leave blank to auto-detect in project root, public/, or android/app/"
                        className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono focus:border-cyan-500 focus:outline-none"
                      />

                      {googleServicesStatus && (
                        <div
                          className={`rounded border px-3 py-2 text-[11px] space-y-2 ${
                            googleServicesStatus.found
                              ? 'border-emerald-300 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            {googleServicesStatus.found ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            )}
                            <span className="break-all">{googleServicesStatus.message}</span>
                          </div>

                          {googleServicesStatus.found &&
                            (googleServicesStatus.packageNames?.length ?? 0) > 0 && (
                              <div className="pt-2 border-t border-emerald-200/80 dark:border-emerald-900/50 space-y-2">
                                {googleServicesStatus.packageNames!.length > 1 ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <label className="font-medium text-slate-700 dark:text-slate-200">
                                      Firebase Clients ({googleServicesStatus.packageNames!.length}
                                      ):
                                    </label>
                                    <select
                                      value={
                                        googleServicesStatus.packageNames!.includes(
                                          (config as AndroidPlatformConfig).appId.trim()
                                        )
                                          ? (config as AndroidPlatformConfig).appId.trim()
                                          : ''
                                      }
                                      onChange={(e) => {
                                        if (e.target.value) {
                                          setConfig({
                                            ...(config as AndroidPlatformConfig),
                                            appId: e.target.value,
                                          });
                                        }
                                      }}
                                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-mono text-slate-800 dark:text-slate-200 focus:border-cyan-500 focus:outline-none"
                                    >
                                      <option value="">Select client package_name...</option>
                                      {googleServicesStatus.packageNames!.map((pkg, idx) => (
                                        <option key={pkg} value={pkg}>
                                          client[{idx}]: {pkg}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span>
                                      Firebase <span className="font-mono">package_name</span>:{' '}
                                      <span className="font-mono font-semibold">
                                        {googleServicesStatus.packageNames![0]}
                                      </span>
                                    </span>
                                    {(config as AndroidPlatformConfig).appId.trim() !==
                                      googleServicesStatus.packageNames![0] && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfig({
                                            ...(config as AndroidPlatformConfig),
                                            appId: googleServicesStatus.packageNames![0],
                                          })
                                        }
                                        className="rounded border border-amber-500/60 bg-amber-500/15 px-2.5 py-1 font-mono text-[11px] font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-500/25"
                                      >
                                        Apply as App ID
                                      </button>
                                    )}
                                  </div>
                                )}

                                {!googleServicesStatus.packageNames!.includes(
                                  (config as AndroidPlatformConfig).appId.trim()
                                ) && (
                                  <div className="rounded border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 text-amber-900 dark:text-amber-200 flex items-start gap-1.5">
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                    <span>
                                      Warning: Current Package ID (
                                      <span className="font-mono">
                                        {(config as AndroidPlatformConfig).appId || '(empty)'}
                                      </span>
                                      ) does not match any client in{' '}
                                      <span className="font-mono">google-services.json</span>. Select
                                      or apply a matching <span className="font-mono">package_name</span>{' '}
                                      above to prevent Gradle Firebase errors.
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Android Permissions Selector */}
                <AndroidPermissionsSection
                  config={config as AndroidPlatformConfig}
                  onChange={(next) => setConfig(next)}
                />
              </>
            )}

            {platform === 'windows' && (
              <>
                <Field
                  label="Application Name"
                  value={(config as WindowsPlatformConfig).appName}
                  onChange={(v) => setConfig({ ...(config as WindowsPlatformConfig), appName: v })}
                />
                <Field
                  label="Application ID"
                  mono
                  value={(config as WindowsPlatformConfig).appId}
                  onChange={(v) => setConfig({ ...(config as WindowsPlatformConfig), appId: v })}
                />
                <Field
                  label="Application Version"
                  mono
                  value={(config as WindowsPlatformConfig).version}
                  onChange={(v) => setConfig({ ...(config as WindowsPlatformConfig), version: v })}
                />
                <Field
                  label="Executable Name"
                  mono
                  value={(config as WindowsPlatformConfig).executableName}
                  onChange={(v) =>
                    setConfig({ ...(config as WindowsPlatformConfig), executableName: v })
                  }
                />
                <Field
                  label="Web Build Output Directory"
                  mono
                  value={(config as WindowsPlatformConfig).webDir}
                  onChange={(v) => setConfig({ ...(config as WindowsPlatformConfig), webDir: v })}
                />
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Installer Format
                  </label>
                  <select
                    value={(config as WindowsPlatformConfig).installerType}
                    onChange={(e) =>
                      setConfig({
                        ...(config as WindowsPlatformConfig),
                        installerType: e.target.value as WindowsPlatformConfig['installerType'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="nsis">NSIS Installer (.exe)</option>
                    <option value="portable">Portable Executable (.exe)</option>
                    <option value="both">NSIS + Portable</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Target Architecture
                  </label>
                  <select
                    value={(config as WindowsPlatformConfig).arch}
                    onChange={(e) =>
                      setConfig({
                        ...(config as WindowsPlatformConfig),
                        arch: e.target.value as WindowsPlatformConfig['arch'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="x64">Windows x64</option>
                    <option value="arm64">Windows ARM64</option>
                  </select>
                </div>
                <div className="md:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-6 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(config as WindowsPlatformConfig).allowToChangeInstallationDirectory !== false}
                      onChange={(e) =>
                        setConfig({
                          ...(config as WindowsPlatformConfig),
                          allowToChangeInstallationDirectory: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>Allow user to choose NSIS install folder</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(config as WindowsPlatformConfig).createDesktopShortcut !== false}
                      onChange={(e) =>
                        setConfig({
                          ...(config as WindowsPlatformConfig),
                          createDesktopShortcut: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>Create Desktop shortcut</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean((config as WindowsPlatformConfig).perMachine)}
                      onChange={(e) =>
                        setConfig({
                          ...(config as WindowsPlatformConfig),
                          perMachine: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>Install for all Windows users (perMachine)</span>
                  </label>
                </div>
              </>
            )}

            {isApplePlatform && (
              <>
                <Field
                  label="Application Name"
                  value={(config as ApplePlatformConfig).appName}
                  onChange={(v) => setConfig({ ...(config as ApplePlatformConfig), appName: v })}
                />
                <Field
                  label="Bundle Identifier"
                  mono
                  value={(config as ApplePlatformConfig).bundleId}
                  onChange={(v) => setConfig({ ...(config as ApplePlatformConfig), bundleId: v })}
                />
                <Field
                  label="Marketing Version"
                  mono
                  value={(config as ApplePlatformConfig).version}
                  onChange={(v) => setConfig({ ...(config as ApplePlatformConfig), version: v })}
                />
                <Field
                  label="Build Number"
                  mono
                  value={(config as ApplePlatformConfig).buildNumber}
                  onChange={(v) =>
                    setConfig({ ...(config as ApplePlatformConfig), buildNumber: v })
                  }
                />
                <Field
                  label="Apple Developer Team ID"
                  mono
                  value={(config as ApplePlatformConfig).teamId}
                  onChange={(v) => setConfig({ ...(config as ApplePlatformConfig), teamId: v })}
                />
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Target Export Format
                  </label>
                  <select
                    value={(config as ApplePlatformConfig).packageFormat}
                    onChange={(e) =>
                      setConfig({
                        ...(config as ApplePlatformConfig),
                        packageFormat: e.target.value as ApplePlatformConfig['packageFormat'],
                      })
                    }
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none"
                  >
                    {platform === 'ios' ? (
                      <option value="ipa">IPA Archive (App Store / Ad-Hoc)</option>
                    ) : (
                      <>
                        <option value="dmg">DMG Disk Image</option>
                        <option value="pkg">PKG Installer</option>
                        <option value="app">APP Bundle</option>
                      </>
                    )}
                  </select>
                </div>
              </>
            )}

            {/* Unified App Logo / Icon Picker */}
            <div className="md:col-span-2 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <span>Application Logo / Icon</span>
                  <GuideTooltip textId="Pilih atau upload gambar logo (.png, .ico, .jpg, .webp). Untuk Windows disarankan .ico atau .png 256×256+; untuk Android disarankan .png 512×512+." />
                </label>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {platform === 'windows'
                    ? 'Windows: .ico atau .png (256×256+)'
                    : platform === 'android'
                      ? 'Android: .png (disarankan 512×512+)'
                      : 'Apple Prep: .png (disarankan 1024×1024)'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="w-16 h-16 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 flex items-center justify-center overflow-hidden">
                  {iconPreviewUrl ? (
                    <img
                      src={iconPreviewUrl}
                      alt="App icon preview"
                      className="w-full h-full object-contain p-1"
                    />
                  ) : (
                    <ImagePlus className="w-6 h-6 text-slate-400 dark:text-slate-500" />
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={iconInputRef}
                      type="file"
                      accept=".png,.ico,.jpg,.jpeg,.webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          void handleIconFileUpload(file);
                        }
                      }}
                    />
                    <button
                      type="button"
                      disabled={iconUploading}
                      onClick={() => iconInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-cyan-600/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {iconUploading ? 'Uploading...' : 'Upload Logo'}
                    </button>

                    {studioBridge.isElectron() && (
                      <button
                        type="button"
                        disabled={iconUploading}
                        onClick={handleBrowseLocalIcon}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Browse File...
                      </button>
                    )}

                    {config.iconPath && (
                      <button
                        type="button"
                        disabled={iconUploading}
                        onClick={handleClearIcon}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-400/60 disabled:opacity-50 whitespace-nowrap"
                      >
                        <X className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    )}
                  </div>

                  <input
                    type="text"
                    value={config.iconPath}
                    onChange={(e) => setConfig({ ...config, iconPath: e.target.value })}
                    placeholder="meri-assets/app-icon.png (or upload logo above)"
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* npm Install & Compatibility Options */}
            <div className="md:col-span-2 pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
              <label className="inline-flex items-start gap-2.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={useLegacyPeerDeps}
                  onChange={(e) => setUseLegacyPeerDeps(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                />
                <span>
                  <span className="font-medium text-slate-800 dark:text-slate-200 block">
                    Use --legacy-peer-deps on npm install
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Prevents peer dependency conflicts (ERESOLVE). Automatic fallback retry also runs if ERESOLVE occurs.
                  </span>
                </span>
              </label>

              <Field
                label="Custom npm install flags (Optional)"
                mono
                value={customNpmInstallFlags}
                onChange={setCustomNpmInstallFlags}
                placeholder="e.g. --prefer-offline --no-optional"
                guide="Opsional: flag npm CLI tambahan yang aman untuk instalasi dependensi di workspace sementara."
              />
            </div>
          </div>

          <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-900/40">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {buildMode === 'web-verify'
                ? 'Compiles production web assets locally and generates verified platform wrapper configs + release ZIP.'
                : buildMode === 'prebuilt-native'
                  ? 'Packages existing dist/ or build/ folder directly into native binary inside an isolated staging workspace.'
                  : 'Runs full native packaging toolchain (Electron Builder / Capacitor Gradle) on local machine.'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSaveConfig}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Config'}
              </button>
              <button
                type="button"
                onClick={handlePrepareLaunch}
                disabled={
                  isApplePlatform &&
                  (buildMode === 'full-native' || buildMode === 'prebuilt-native') &&
                  !isMacHost
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                {buildMode === 'web-verify'
                  ? 'Run Local Build & Prep'
                  : buildMode === 'prebuilt-native'
                    ? 'Package Pre-built Output'
                    : 'Start Native Build'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Script Execution Confirmation Modal */}
      {confirmPlan && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Confirm Local Script & Build Execution
              </h3>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                Meri App Builder will execute the following validated local commands for{' '}
                <span className="font-mono text-slate-900 dark:text-white">{confirmPlan.projectName}</span>.
                Confirm that you trust this project&apos;s npm lifecycle scripts before running.
              </p>

              <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3 space-y-1">
                <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  {confirmPlan.isIsolatedWorkspace
                    ? 'Isolated Temporary Build Workspace (your original project folder stays untouched):'
                    : 'Managed Build Workspace:'}
                </div>
                <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all">
                  {confirmPlan.effectiveWorkspacePath}
                </div>
              </div>

              {confirmPlan.missingDependencies.length > 0 && (
                <div className="rounded border border-cyan-500/40 bg-cyan-500/10 p-3 text-cyan-800 dark:text-cyan-300">
                  Missing target packages will be installed locally into the managed workspace upon confirmation:{' '}
                  <span className="font-mono font-semibold">
                    {confirmPlan.missingDependencies.join(', ')}
                  </span>
                </div>
              )}

              {confirmPlan.warnings.length > 0 && (
                <div className="rounded border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3 text-amber-800 dark:text-amber-300 space-y-1">
                  {confirmPlan.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              )}

              {confirmPlan.commands.length === 0 ? (
                <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-3 font-mono text-slate-600 dark:text-slate-300">
                  Static asset verification + {confirmPlan.platform} wrapper config generation
                </div>
              ) : (
                <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800 max-h-60 overflow-y-auto">
                  {confirmPlan.commands.map((cmd, idx) => (
                    <div key={idx} className="p-3 space-y-1">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {cmd.stage} — {cmd.description}
                      </div>
                      <div className="font-mono text-[11px] text-cyan-700 dark:text-cyan-400 break-all">
                        {cmd.executable} {cmd.args.join(' ')}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {confirmPlan.blockerReason && (
                <div className="rounded border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-red-700 dark:text-red-300">
                  {confirmPlan.blockerReason}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmPlan(null)}
                className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  starting ||
                  ((buildMode === 'full-native' || buildMode === 'prebuilt-native') &&
                    !confirmPlan.canExecuteOnCurrentHost)
                }
                onClick={handleConfirmAndRun}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
              >
                {starting ? 'Starting...' : 'Approve & Run Build'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Preset Modal */}
      {presetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Save {platform.toUpperCase()} Configuration Preset
            </h3>
            <Field
              label="Preset Name"
              value={newPresetName}
              onChange={setNewPresetName}
              placeholder="e.g. Production Release Profile"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPresetModalOpen(false)}
                className="px-3.5 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCustomPreset}
                disabled={!newPresetName.trim()}
                className="px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
              >
                Save Preset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Generate New Android Keystore Modal */}
      {keystoreModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Generate New Android Release Keystore
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Creates a new RSA-2048 keystore via Java keytool. Existing keystore files are never overwritten.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <Field
                  label="Output Keystore Path"
                  mono
                  value={ksForm.outputPath}
                  onChange={(v) => setKsForm({ ...ksForm, outputPath: v })}
                />
              </div>
              <Field
                label="Key Alias"
                mono
                value={ksForm.alias}
                onChange={(v) => setKsForm({ ...ksForm, alias: v })}
              />
              <Field
                label="Organization / Common Name"
                value={ksForm.commonName}
                onChange={(v) => setKsForm({ ...ksForm, commonName: v })}
              />
              <Field
                label="Store Password (min 6 chars)"
                type="password"
                value={ksForm.storePassword}
                onChange={(v) => setKsForm({ ...ksForm, storePassword: v })}
              />
              <Field
                label="Key Password (min 6 chars)"
                type="password"
                value={ksForm.keyPassword}
                onChange={(v) => setKsForm({ ...ksForm, keyPassword: v })}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setKeystoreModalOpen(false)}
                className="px-3.5 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleGenerateKeystore}
                className="px-3.5 py-2 text-xs font-semibold rounded-md bg-cyan-600 hover:bg-cyan-500 text-white"
              >
                Create Keystore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (val: string) => void;
  mono?: boolean;
  type?: string;
  placeholder?: string;
  guide?: string;
}

function Field({ label, value, onChange, mono, type = 'text', placeholder, guide }: FieldProps) {
  return (
    <div>
      <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
        <span>{label}</span>
        {guide && <GuideTooltip textId={guide} />}
      </label>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-cyan-500 focus:outline-none ${
          mono ? 'font-mono' : ''
        }`}
      />
    </div>
  );
}

function AndroidPermissionsSection({
  config,
  onChange,
}: {
  config: AndroidPlatformConfig;
  onChange: (next: AndroidPlatformConfig) => void;
}) {
  const selectedPermissions = Array.isArray(config.permissions)
    ? config.permissions
    : [...DEFAULT_ANDROID_PERMISSIONS];
  const customRaw = config.customPermissions ?? '';
  const parsedCustom = parseCustomAndroidPermissions(customRaw);
  const effectivePermissions = resolveEffectiveAndroidPermissions(selectedPermissions, customRaw);

  function togglePermission(permName: string) {
    const exists = selectedPermissions.includes(permName);
    const nextList = exists
      ? selectedPermissions.filter((p) => p !== permName)
      : [...selectedPermissions, permName];
    onChange({ ...config, permissions: nextList });
  }

  function toggleGroup(groupPermNames: string[]) {
    const allSelected = groupPermNames.every((name) => selectedPermissions.includes(name));
    if (allSelected) {
      onChange({
        ...config,
        permissions: selectedPermissions.filter((p) => !groupPermNames.includes(p)),
      });
    } else {
      const merged = new Set([...selectedPermissions, ...groupPermNames]);
      onChange({
        ...config,
        permissions: Array.from(merged),
      });
    }
  }

  function handleResetDefault() {
    onChange({
      ...config,
      permissions: [...DEFAULT_ANDROID_PERMISSIONS],
      customPermissions: '',
    });
  }

  const isNonDefault =
    customRaw.trim().length > 0 ||
    selectedPermissions.length !== DEFAULT_ANDROID_PERMISSIONS.length ||
    !DEFAULT_ANDROID_PERMISSIONS.every((p) => selectedPermissions.includes(p));

  return (
    <div className="md:col-span-2 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Android Permissions Selector
          </span>
          <GuideTooltip textId="Pilih izin Android per aplikasi. Saat tahap Preparing Native Project sebelum gradlew.bat dijalankan, tag <uses-permission /> disuntikkan secara idempotent ke android/app/src/main/AndroidManifest.xml." />
        </div>

        <div className="flex items-center gap-3 text-[11px]">
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {effectivePermissions.length} active
          </span>
          {isNonDefault && (
            <button
              type="button"
              onClick={handleResetDefault}
              className="text-cyan-700 dark:text-cyan-400 hover:underline font-medium"
            >
              Reset to Default
            </button>
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        Select permissions injected into{' '}
        <span className="font-mono text-slate-700 dark:text-slate-300">AndroidManifest.xml</span>{' '}
        during <span className="font-mono">Preparing Native Project</span>. Only basic Internet
        access is enabled by default.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {ANDROID_PERMISSION_GROUPS.map((group) => {
          const groupNames = group.permissions.map((p) => p.name);
          const selectedCount = groupNames.filter((name) =>
            selectedPermissions.includes(name)
          ).length;
          const allSelected = selectedCount === groupNames.length;
          const someSelected = selectedCount > 0 && !allSelected;

          return (
            <div
              key={group.id}
              className={`rounded-md border p-3 space-y-2 transition-colors ${
                selectedCount > 0
                  ? 'border-cyan-500/40 bg-cyan-500/5 dark:bg-cyan-500/5'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40'
              }`}
            >
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  onChange={() => toggleGroup(groupNames)}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-700"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-xs font-medium text-slate-900 dark:text-slate-100">
                    <span>{group.label}</span>
                    {group.defaultSelected && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        Default
                      </span>
                    )}
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {group.description}
                  </span>
                </span>
              </label>

              <div className="pl-6 space-y-1">
                {group.permissions.map((perm) => (
                  <label
                    key={perm.name}
                    className="flex items-center gap-2 text-[11px] cursor-pointer text-slate-700 dark:text-slate-300"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPermissions.includes(perm.name)}
                      onChange={() => togglePermission(perm.name)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span className="font-mono break-all">{perm.name}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Custom Android Permissions (Optional)
          </label>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Separate per line or comma
          </span>
        </div>
        <textarea
          rows={3}
          value={customRaw}
          onChange={(e) => onChange({ ...config, customPermissions: e.target.value })}
          placeholder={'android.permission.VIBRATE\nandroid.permission.BLUETOOTH_CONNECT'}
          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono focus:border-cyan-500 focus:outline-none"
        />
        {parsedCustom.invalid.length > 0 && (
          <div className="rounded border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              Ignored invalid permission format (expected{' '}
              <span className="font-mono">android.permission.NAME</span>):{' '}
              <span className="font-mono">{parsedCustom.invalid.join(', ')}</span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

