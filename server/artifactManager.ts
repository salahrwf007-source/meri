import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactRecord } from '../src/shared/types.ts';
import {
  deleteArtifactRecord,
  getArtifactById,
  getDefaultDirectories,
  getSettings,
  listArtifacts,
} from './db.ts';
import { resolveConfinedPath, sanitizeSlug } from './security.ts';

export function getVerifiedArtifacts(): ArtifactRecord[] {
  return listArtifacts();
}

export function copyArtifactToDirectory(artifactId: string, destinationDir: string): string {
  const artifact = getArtifactById(artifactId);
  if (!artifact || !artifact.existsOnDisk) {
    throw new Error('Artifact not found on disk.');
  }
  const resolvedDestDir = path.resolve(destinationDir);
  if (!fs.existsSync(resolvedDestDir) || !fs.statSync(resolvedDestDir).isDirectory()) {
    throw new Error(`Destination directory does not exist: ${resolvedDestDir}`);
  }
  const targetFile = resolveConfinedPath(resolvedDestDir, artifact.fileName);
  fs.copyFileSync(artifact.filePath, targetFile);
  return targetFile;
}

export function removeArtifact(artifactId: string): boolean {
  const artifact = getArtifactById(artifactId);
  if (!artifact) return false;
  if (fs.existsSync(artifact.filePath)) {
    fs.unlinkSync(artifact.filePath);
  }
  deleteArtifactRecord(artifactId);
  return true;
}

export async function archiveArtifactsAsZip(
  artifactIds: string[],
  archiveLabel = 'meri-artifacts'
): Promise<string> {
  const selected = artifactIds
    .map((id) => getArtifactById(id))
    .filter((a): a is ArtifactRecord => Boolean(a && a.existsOnDisk));

  if (selected.length === 0) {
    throw new Error('No valid on-disk artifacts selected for archiving.');
  }

  const settings = getSettings();
  const outDir = settings.outputDir || getDefaultDirectories().outputDir;
  fs.mkdirSync(outDir, { recursive: true });

  const zipName = `${sanitizeSlug(archiveLabel)}-${Date.now()}.zip`;
  const zipPath = resolveConfinedPath(outDir, zipName);

  const zip = new AdmZip();
  for (const item of selected) {
    zip.addLocalFile(item.filePath);
  }
  zip.writeZip(zipPath);
  return zipPath;
}
