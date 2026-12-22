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

export type UniStorageAvailabilityStatus =
  | 'available'
  | 'disabled'
  | 'unauthorized'
  | 'unavailable';

export interface UniStorageCapabilityModuleSnapshot {
  readonly id?: string;
  readonly state?: string;
  readonly enabled?: boolean;
  readonly capabilities?: readonly string[];
}

export interface UniStorageCapabilityProbe {
  readonly getModule?: (id: string) => UniStorageCapabilityModuleSnapshot | undefined;
  readonly hasCapability?: (id: string, capability: string) => boolean;
  readonly isAuthorized?: boolean;
  readonly getExtension?: (id: string) => unknown;
}

export interface UniStorageAvailabilityResult {
  readonly status: UniStorageAvailabilityStatus;
  readonly available: boolean;
  readonly via: 'capability' | 'legacy-extension' | 'none';
  readonly moduleId?: string;
  readonly reasonCode?:
    | 'UNISTORAGE_DISABLED'
    | 'UNISTORAGE_UNAUTHORIZED'
    | 'UNISTORAGE_UNAVAILABLE';
  readonly message: string;
  readonly alternativeAction: {
    readonly mode: 'external';
    readonly command: 'unipapers.selectWorkingDir';
    readonly label: string;
  };
}

export interface UniStorageMountQueryOutcome {
  readonly ok: boolean;
  readonly candidates: ManagedFolderCandidate[];
  readonly errorCode?:
    | 'UNISTORAGE_DISABLED'
    | 'UNISTORAGE_UNAUTHORIZED'
    | 'UNISTORAGE_UNAVAILABLE'
    | 'UNISTORAGE_RPC_FAILED';
  readonly message?: string;
  readonly fallbackMode?: 'external';
}

export interface RegisterWorkingDirMountResult {
  readonly status: 'mounted' | 'duplicate';
  readonly deduplicated: boolean;
  readonly mount: ManagedFolderCandidate;
  readonly mounts: ManagedFolderCandidate[];
  readonly message: string;
}

const ALTERNATIVE_EXTERNAL_ACTION = Object.freeze({
  mode: 'external' as const,
  command: 'unipapers.selectWorkingDir' as const,
  label: '挂载外部文件夹',
});

/**
 * Discover UniStorage availability via optional host capability registry first,
 * falling back to legacy extension probing only when capability registry is absent.
 * Explicitly distinguishes disabled, unauthorized, and unavailable states.
 */
export function discoverUniStorageAvailability(
  probe: UniStorageCapabilityProbe
): UniStorageAvailabilityResult {
  if (typeof probe.getModule === 'function') {
    const mod =
      probe.getModule('union.unistorage') ?? probe.getModule('union.unimaterials');
    if (mod) {
      const modId = mod.id || 'union.unistorage';
      if (mod.enabled === false || mod.state === 'disabled') {
        return {
          status: 'disabled',
          available: false,
          via: 'capability',
          moduleId: modId,
          reasonCode: 'UNISTORAGE_DISABLED',
          message:
            'UniStorage 在当前工作区已停用，无法列出受管目录；请重新启用 UniStorage 或改用「挂载外部文件夹」。',
          alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
        };
      }
      if (mod.state === 'failed') {
        return {
          status: 'unavailable',
          available: false,
          via: 'capability',
          moduleId: modId,
          reasonCode: 'UNISTORAGE_UNAVAILABLE',
          message:
            'UniStorage 模块当前处于异常状态，已提供「挂载外部文件夹」作为替代入口。',
          alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
        };
      }
      const capAllowed =
        typeof probe.hasCapability === 'function'
          ? probe.hasCapability(modId, 'workspace.fs') ||
            probe.hasCapability(modId, 'service.export')
          : true;
      if (probe.isAuthorized === false || !capAllowed) {
        return {
          status: 'unauthorized',
          available: false,
          via: 'capability',
          moduleId: modId,
          reasonCode: 'UNISTORAGE_UNAUTHORIZED',
          message:
            'UniStorage 授权不足（缺少 workspace.fs 或业务会话权限），请先授权或改用「挂载外部文件夹」。',
          alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
        };
      }
      return {
        status: 'available',
        available: true,
        via: 'capability',
        moduleId: modId,
        message: '已通过宿主能力表发现 UniStorage。',
        alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
      };
    }
  }

  if (typeof probe.getExtension === 'function' && isUniStorageInstalled(probe.getExtension)) {
    if (probe.isAuthorized === false) {
      return {
        status: 'unauthorized',
        available: false,
        via: 'legacy-extension',
        moduleId: 'union.unistorage',
        reasonCode: 'UNISTORAGE_UNAUTHORIZED',
        message:
          'UniStorage 授权不足，无法读取受管文件夹；可改用「挂载外部文件夹」。',
        alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
      };
    }
    return {
      status: 'available',
      available: true,
      via: 'legacy-extension',
      moduleId: 'union.unistorage',
      message: '已检测到 UniStorage 扩展。',
      alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
    };
  }

  return {
    status: 'unavailable',
    available: false,
    via: 'none',
    reasonCode: 'UNISTORAGE_UNAVAILABLE',
    message:
      'UniStorage 未安装或未启用，已自动切换/提供「挂载外部文件夹」作为替代入口。',
    alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
  };
}

function classifyStorageError(err: unknown): {
  errorCode: 'UNISTORAGE_UNAUTHORIZED' | 'UNISTORAGE_RPC_FAILED';
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const combined = `${code} ${raw}`.toLowerCase();
  if (
    combined.includes('unauthorized') ||
    combined.includes('forbidden') ||
    combined.includes('permission') ||
    combined.includes('auth') ||
    combined.includes('授权')
  ) {
    return {
      errorCode: 'UNISTORAGE_UNAUTHORIZED',
      message: `UniStorage 授权不足，无法读取受管目录（${raw || code || 'UNAUTHORIZED'}）。可改用「挂载外部文件夹」。`,
    };
  }
  return {
    errorCode: 'UNISTORAGE_RPC_FAILED',
    message: `UniStorage 受管目录查询失败（${raw || code || 'RPC_ERROR'}），请检查 UniGateway 或改用「挂载外部文件夹」。`,
  };
}

/**
 * Query UniStorage mounts/zones without ever collapsing disabled/unauthorized/RPC failures
 * into an empty success list.
 */
export async function resolveUniStorageMountQuery(
  availability: UniStorageAvailabilityResult,
  fetcher: () => Promise<{
    readonly mounts?: readonly UniStorageMountLike[] | null;
    readonly zones?: readonly UniStorageZoneLike[] | null;
  }>
): Promise<UniStorageMountQueryOutcome> {
  if (!availability.available) {
    return {
      ok: false,
      candidates: [],
      errorCode: availability.reasonCode ?? 'UNISTORAGE_UNAVAILABLE',
      message: availability.message,
      fallbackMode: 'external',
    };
  }
  try {
    const res = await fetcher();
    const candidates = buildManagedFolderCandidates(res?.mounts, res?.zones);
    return {
      ok: true,
      candidates,
    };
  } catch (err) {
    const classified = classifyStorageError(err);
    return {
      ok: false,
      candidates: [],
      errorCode: classified.errorCode,
      message: classified.message,
      fallbackMode: 'external',
    };
  }
}

/** Deduplicate repeated workingDir mounts by normalized absPath. */
export function registerWorkingDirMount(
  existingMounts: readonly ManagedFolderCandidate[],
  candidateAbsPath: string
): RegisterWorkingDirMountResult {
  const normalized = normalizeAbsPath(candidateAbsPath);
  if (!normalized) {
    throw new Error('挂载目录路径不能为空');
  }
  const existing = existingMounts.find(
    (m) => normalizeAbsPath(m.absPath) === normalized
  );
  if (existing) {
    return {
      status: 'duplicate',
      deduplicated: true,
      mount: existing,
      mounts: [...existingMounts],
      message: `目录已挂载 (${normalized})，已跳过重复挂载。`,
    };
  }
  const mount: ManagedFolderCandidate = {
    physicalId: `workspace:${normalized}`,
    label: pathBasename(normalized) || normalized,
    kind: 'mount',
    absPath: normalized,
  };
  return {
    status: 'mounted',
    deduplicated: false,
    mount,
    mounts: [...existingMounts, mount],
    message: `已挂载目录 ${normalized}。`,
  };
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
