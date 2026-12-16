export type FolderMountMode = 'unistorage' | 'external';

export interface FolderMountModeItem {
  mode: FolderMountMode;
  label: string;
  description: string;
}

export interface UniStorageMountLike {
  id?: string;
  mountId?: string;
  physicalId?: string;
  label?: string;
  name?: string;
  role?: string;
  absPath?: string;
  rootPath?: string;
  path?: string;
  relPath?: string;
}

export interface UniStorageZoneLike {
  space?: string;
  slug?: string;
  name?: string;
  plugin?: string;
  label?: string;
  relPath?: string;
  absPath?: string;
  physicalId?: string;
}

export interface ManagedFolderCandidate {
  physicalId: string;
  label: string;
  kind: 'mount' | 'zone';
  absPath: string;
  relPath?: string;
}

export type ExternalMountRegisterPayload = {
  role: 'workspace';
  absPath: string;
  label: string;
  ownerPlugin: 'unipapers';
};

function normalizeAbsPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '/' || /^[A-Za-z]:[\\/]?$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, '');
}

function pathBasename(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = normalizeAbsPath(raw);
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

/** Build best-effort reverse registration payload for external working folders into UniStorage Vault. */
export function buildExternalMountRegisterPayload(
  absPath: string,
  ownerPlugin: 'unipapers' = 'unipapers'
): ExternalMountRegisterPayload {
  const normalized = normalizeAbsPath(absPath);
  return {
    role: 'workspace',
    absPath: normalized,
    label: pathBasename(normalized) || normalized,
    ownerPlugin,
  };
}

/** Detect whether UniStorage (or UniMaterials) extension is installed in the host. */
export function isUniStorageInstalled(getExtension: (id: string) => unknown): boolean {
  return Boolean(getExtension('union.unistorage') || getExtension('union.unimaterials'));
}

/**
 * Build top-level folder mount mode QuickPick items.
 * When UniStorage is not installed, only the external folder option is returned.
 */
export function buildFolderMountModeItems(hasUniStorage: boolean): FolderMountModeItem[] {
  const externalItem: FolderMountModeItem = {
    mode: 'external',
    label: '挂载外部文件夹',
    description: '从本机磁盘选择任意物理文件夹',
  };
  if (!hasUniStorage) {
    return [externalItem];
  }
  return [
    {
      mode: 'unistorage',
      label: '挂载 UniStorage 受管文件夹',
      description: '从 UniStorage 管理的 Workspace / 挂载目录中选择',
    },
    externalItem,
  ];
}

/** Normalize UniStorage mounts & zones into deduplicated selectable folder candidates with local paths. */
export function buildManagedFolderCandidates(
  mounts: readonly UniStorageMountLike[] | null | undefined,
  zones: readonly UniStorageZoneLike[] | null | undefined
): ManagedFolderCandidate[] {
  const seen = new Set<string>();
  const out: ManagedFolderCandidate[] = [];

  for (const m of mounts || []) {
    if (!m || typeof m !== 'object') continue;
    const absPath = (m.absPath || m.rootPath || m.path || '').trim();
    if (!absPath) continue;
    const mountId = (m.mountId || m.id || '').trim() || undefined;
    const relPath = (m.relPath || '').trim() || undefined;
    const physicalId =
      (m.physicalId || '').trim() ||
      (mountId ? `mount:${mountId}` : `workspace:${absPath}`);
    const dedupKey = `${physicalId}|${absPath}`;
    if (seen.has(dedupKey) || seen.has(absPath)) continue;
    seen.add(dedupKey);
    seen.add(absPath);
    const label = (m.label || m.name || '').trim() || pathBasename(absPath) || physicalId;
    out.push({
      physicalId,
      label,
      kind: 'mount',
      absPath,
      ...(relPath ? { relPath } : {}),
    });
  }

  for (const z of zones || []) {
    if (!z || typeof z !== 'object') continue;
    const absPath = (z.absPath || '').trim();
    if (!absPath) continue;
    const relPath = (z.relPath || z.slug || z.name || '').trim() || undefined;
    const physicalId =
      (z.physicalId || '').trim() ||
      (relPath ? `workspace:${relPath}` : `workspace:${absPath}`);
    const dedupKey = `${physicalId}|${absPath}`;
    if (seen.has(dedupKey) || seen.has(absPath)) continue;
    seen.add(dedupKey);
    seen.add(absPath);
    const label = (z.label || z.name || z.slug || '').trim() || pathBasename(absPath) || physicalId;
    out.push({
      physicalId,
      label,
      kind: 'zone',
      absPath,
      ...(relPath ? { relPath } : {}),
    });
  }

  return out;
}
