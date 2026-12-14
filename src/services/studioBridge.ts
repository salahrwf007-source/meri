import type {
  ArtifactRecord,
  BuildCommandPlan,
  BuildDiagnostic,
  BuildExecutionOptions,
  BuildLogEntry,
  BuildMode,
  BuildRecord,
  CacheStats,
  ConfigPreset,
  DashboardSummary,
  DependencyCheckResult,
  GoogleServicesStatus,
  KeystoreInfo,
  PlatformId,
  ProjectPlatformConfig,
  ProjectRecord,
  StudioSettings,
} from '../shared/types.ts';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const studioBridge = {
  isElectron(): boolean {
    return Boolean(window.meriBridge?.isElectron);
  },

  async selectFolder(): Promise<string | null> {
    if (window.meriBridge) return window.meriBridge.selectFolder();
    return null;
  },

  async selectFile(filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> {
    if (window.meriBridge) return window.meriBridge.selectFile(filters);
    return null;
  },

  async revealInFolder(targetPath: string): Promise<boolean> {
    if (window.meriBridge) return window.meriBridge.revealInFolder(targetPath);
    return false;
  },

  async getDashboard(): Promise<DashboardSummary> {
    if (window.meriBridge) return window.meriBridge.getDashboard();
    return apiJson<DashboardSummary>('/api/dashboard');
  },

  async listProjects(): Promise<ProjectRecord[]> {
    if (window.meriBridge) return window.meriBridge.listProjects();
    return apiJson<ProjectRecord[]>('/api/projects');
  },

  async importFolder(folderPath: string, customName?: string): Promise<ProjectRecord> {
    if (window.meriBridge) return window.meriBridge.importFolder(folderPath, customName);
    return apiJson<ProjectRecord>('/api/projects/import-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath, customName }),
    });
  },

  async importZipFile(file: File): Promise<ProjectRecord> {
    if (window.meriBridge) {
      const buf = await file.arrayBuffer();
      return window.meriBridge.importZipBytes(buf, file.name);
    }
    const form = new FormData();
    form.append('archive', file);
    const res = await fetch('/api/projects/import-zip', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error || 'ZIP upload failed');
    return data as ProjectRecord;
  },

  async createStarterProject(): Promise<ProjectRecord> {
    if (window.meriBridge) return window.meriBridge.createStarterProject();
    return apiJson<ProjectRecord>('/api/projects/starter', { method: 'POST' });
  },

  async openProject(id: string): Promise<ProjectRecord> {
    if (window.meriBridge) return window.meriBridge.openProject(id);
    return apiJson<ProjectRecord>(`/api/projects/${encodeURIComponent(id)}/open`, { method: 'POST' });
  },

  async refreshProject(id: string): Promise<ProjectRecord> {
    if (window.meriBridge) return window.meriBridge.refreshProject(id);
    return apiJson<ProjectRecord>(`/api/projects/${encodeURIComponent(id)}/refresh`, { method: 'POST' });
  },

  async removeProject(id: string): Promise<boolean> {
    if (window.meriBridge) return window.meriBridge.removeProject(id);
    const res = await apiJson<{ removed: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return res.removed;
  },

  async uploadProjectIcon(
    projectId: string,
    file: File
  ): Promise<{ iconPath: string; fileName: string; previewDataUrl: string }> {
    if (window.meriBridge) {
      const buf = await file.arrayBuffer();
      return window.meriBridge.uploadProjectIcon(projectId, buf, file.name);
    }
    const form = new FormData();
    form.append('icon', file);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/icon`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Icon upload failed');
    }
    return data as { iconPath: string; fileName: string; previewDataUrl: string };
  },

  async saveProjectIconFromPath(
    projectId: string,
    sourcePath: string
  ): Promise<{ iconPath: string; fileName: string; previewDataUrl: string }> {
    if (window.meriBridge) {
      return window.meriBridge.saveProjectIconFromPath(projectId, sourcePath);
    }
    return apiJson<{ iconPath: string; fileName: string; previewDataUrl: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/icon-from-path`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePath }),
      }
    );
  },

  async getProjectIconPreview(
    projectId: string,
    iconPath: string
  ): Promise<{ exists: boolean; previewDataUrl: string | null }> {
    if (window.meriBridge) {
      return window.meriBridge.getProjectIconPreview(projectId, iconPath);
    }
    const qs = `?path=${encodeURIComponent(iconPath)}`;
    return apiJson<{ exists: boolean; previewDataUrl: string | null }>(
      `/api/projects/${encodeURIComponent(projectId)}/icon-preview${qs}`
    );
  },

  async uploadProjectGoogleServices(
    projectId: string,
    file: File
  ): Promise<{ filePath: string; fileName: string; status: GoogleServicesStatus }> {
    if (window.meriBridge) {
      const buf = await file.arrayBuffer();
      return window.meriBridge.uploadProjectGoogleServices(projectId, buf, file.name);
    }
    const form = new FormData();
    form.append('googleServices', file);
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/google-services`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'google-services.json upload failed');
    }
    return data as { filePath: string; fileName: string; status: GoogleServicesStatus };
  },

  async saveProjectGoogleServicesFromPath(
    projectId: string,
    sourcePath: string
  ): Promise<{ filePath: string; fileName: string; status: GoogleServicesStatus }> {
    if (window.meriBridge) {
      return window.meriBridge.saveProjectGoogleServicesFromPath(projectId, sourcePath);
    }
    return apiJson<{ filePath: string; fileName: string; status: GoogleServicesStatus }>(
      `/api/projects/${encodeURIComponent(projectId)}/google-services-from-path`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePath }),
      }
    );
  },

  async inspectProjectGoogleServices(
    projectId: string,
    customPath?: string
  ): Promise<GoogleServicesStatus> {
    if (window.meriBridge) {
      return window.meriBridge.inspectProjectGoogleServices(projectId, customPath);
    }
    const qs = customPath?.trim() ? `?path=${encodeURIComponent(customPath.trim())}` : '';
    return apiJson<GoogleServicesStatus>(
      `/api/projects/${encodeURIComponent(projectId)}/google-services-status${qs}`
    );
  },

  async getProjectConfig(projectId: string, platform: PlatformId): Promise<ProjectPlatformConfig> {
    if (window.meriBridge) return window.meriBridge.getProjectConfig(projectId, platform);
    return apiJson<ProjectPlatformConfig>(
      `/api/projects/${encodeURIComponent(projectId)}/configs/${encodeURIComponent(platform)}`
    );
  },

  async saveProjectConfig(
    projectId: string,
    platform: PlatformId,
    config: ProjectPlatformConfig['config']
  ): Promise<ProjectPlatformConfig> {
    if (window.meriBridge) return window.meriBridge.saveProjectConfig(projectId, platform, config);
    return apiJson<ProjectPlatformConfig>(
      `/api/projects/${encodeURIComponent(projectId)}/configs/${encodeURIComponent(platform)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      }
    );
  },

  async getBuildPlan(
    projectId: string,
    platform: PlatformId,
    buildMode: BuildMode,
    options?: BuildExecutionOptions
  ): Promise<BuildCommandPlan> {
    if (window.meriBridge) return window.meriBridge.getBuildPlan(projectId, platform, buildMode, options);
    return apiJson<BuildCommandPlan>('/api/builds/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, platform, buildMode, options }),
    });
  },

  async startBuild(payload: {
    projectId: string;
    platform: PlatformId;
    buildMode: BuildMode;
    confirmedScripts: boolean;
    runtimeSecrets?: string[];
    options?: BuildExecutionOptions;
  }): Promise<BuildRecord> {
    if (window.meriBridge) return window.meriBridge.startBuild(payload);
    return apiJson<BuildRecord>('/api/builds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async cleanRetryBuild(
    buildId: string,
    confirmedScripts: boolean,
    runtimeSecrets?: string[]
  ): Promise<{ cleanedWorkspace: string; removed: string[]; build: BuildRecord }> {
    if (window.meriBridge) {
      return window.meriBridge.cleanRetryBuild(buildId, confirmedScripts, runtimeSecrets);
    }
    return apiJson<{ cleanedWorkspace: string; removed: string[]; build: BuildRecord }>(
      `/api/builds/${encodeURIComponent(buildId)}/clean-retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmedScripts, runtimeSecrets }),
      }
    );
  },

  async cancelBuild(buildId: string): Promise<boolean> {
    if (window.meriBridge) return window.meriBridge.cancelBuild(buildId);
    const res = await apiJson<{ cancelled: boolean }>(
      `/api/builds/${encodeURIComponent(buildId)}/cancel`,
      { method: 'POST' }
    );
    return res.cancelled;
  },

  async listBuilds(): Promise<BuildRecord[]> {
    if (window.meriBridge) return window.meriBridge.listBuilds();
    return apiJson<BuildRecord[]>('/api/builds');
  },

  async getBuildLogs(buildId: string): Promise<BuildLogEntry[]> {
    if (window.meriBridge) return window.meriBridge.getBuildLogs(buildId);
    return apiJson<BuildLogEntry[]>(`/api/builds/${encodeURIComponent(buildId)}/logs`);
  },

  subscribeToBuild(
    buildId: string,
    listener: (event: Record<string, unknown>) => void
  ): () => void {
    if (window.meriBridge) {
      return window.meriBridge.onBuildEvent(buildId, listener);
    }
    const source = new EventSource(`/api/builds/${encodeURIComponent(buildId)}/stream`);
    source.onmessage = (evt) => {
      try {
        listener(JSON.parse(evt.data) as Record<string, unknown>);
      } catch {
        // ignore parse errors
      }
    };
    return () => {
      source.close();
    };
  },

  async auditDependencies(projectId?: string, activeProjectPath?: string): Promise<DependencyCheckResult[]> {
    if (window.meriBridge) return window.meriBridge.auditDependencies(activeProjectPath);
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiJson<DependencyCheckResult[]>(`/api/dependencies${qs}`);
  },

  async listArtifacts(): Promise<ArtifactRecord[]> {
    if (window.meriBridge) return window.meriBridge.listArtifacts();
    return apiJson<ArtifactRecord[]>('/api/artifacts');
  },

  async copyArtifact(artifactId: string, destDir: string): Promise<string> {
    if (window.meriBridge) return window.meriBridge.copyArtifact(artifactId, destDir);
    const res = await apiJson<{ copiedTo: string }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/copy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ destDir }),
      }
    );
    return res.copiedTo;
  },

  async deleteArtifact(artifactId: string): Promise<boolean> {
    if (window.meriBridge) return window.meriBridge.deleteArtifact(artifactId);
    const res = await apiJson<{ deleted: boolean }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}`,
      { method: 'DELETE' }
    );
    return res.deleted;
  },

  async zipArtifacts(artifactIds: string[]): Promise<void> {
    if (window.meriBridge) {
      const zipPath = await window.meriBridge.zipArtifacts(artifactIds, 'meri-artifacts');
      await window.meriBridge.revealInFolder(zipPath);
      return;
    }
    const res = await fetch('/api/artifacts/zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artifactIds, label: 'meri-artifacts' }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || 'ZIP archive creation failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meri-artifacts-${Date.now()}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  downloadArtifactInBrowser(artifactId: string, fileName: string): void {
    const a = document.createElement('a');
    a.href = `/api/artifacts/${encodeURIComponent(artifactId)}/download`;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  async getSettings(): Promise<StudioSettings> {
    if (window.meriBridge) return window.meriBridge.getSettings();
    return apiJson<StudioSettings>('/api/settings');
  },

  async updateSettings(partial: Partial<StudioSettings>): Promise<StudioSettings> {
    if (window.meriBridge) return window.meriBridge.updateSettings(partial);
    return apiJson<StudioSettings>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(partial),
    });
  },

  async listPresets(platform?: PlatformId): Promise<ConfigPreset[]> {
    if (window.meriBridge) return window.meriBridge.listPresets(platform);
    const qs = platform ? `?platform=${encodeURIComponent(platform)}` : '';
    return apiJson<ConfigPreset[]>(`/api/presets${qs}`);
  },

  async savePreset(preset: ConfigPreset): Promise<ConfigPreset> {
    if (window.meriBridge) return window.meriBridge.savePreset(preset);
    return apiJson<ConfigPreset>('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(preset),
    });
  },

  async deletePreset(id: string): Promise<boolean> {
    if (window.meriBridge) return window.meriBridge.deletePreset(id);
    const res = await apiJson<{ deleted: boolean }>(`/api/presets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return res.deleted;
  },

  async getBuildDiagnostics(buildId: string): Promise<BuildDiagnostic[]> {
    if (window.meriBridge) return window.meriBridge.getBuildDiagnostics(buildId);
    return apiJson<BuildDiagnostic[]>(`/api/builds/${encodeURIComponent(buildId)}/diagnostics`);
  },

  async inspectCache(): Promise<CacheStats> {
    if (window.meriBridge) return window.meriBridge.inspectCache();
    return apiJson<CacheStats>('/api/cache');
  },

  async clearCache(target: 'all' | 'npm' | 'gradle' | 'electron' = 'all'): Promise<CacheStats> {
    if (window.meriBridge) return window.meriBridge.clearCache(target);
    return apiJson<CacheStats>('/api/cache/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    });
  },

  async inspectKeystore(keystorePath: string): Promise<KeystoreInfo> {
    if (window.meriBridge) return window.meriBridge.inspectKeystore(keystorePath);
    return apiJson<KeystoreInfo>('/api/keystore/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keystorePath }),
    });
  },

  async generateKeystore(params: {
    outputPath: string;
    alias: string;
    storePassword: string;
    keyPassword: string;
    commonName: string;
    organization?: string;
  }): Promise<KeystoreInfo> {
    if (window.meriBridge) return window.meriBridge.generateKeystore(params);
    return apiJson<KeystoreInfo>('/api/keystore/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  },
};
