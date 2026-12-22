/**
 * 工作目录挂载模式选择器（纯逻辑，零 vscode 运行时依赖，便于单测）
 *
 * - 当检测到已安装 UniStorage（union.unistorage 或历史 ID union.unimaterials）时，
 *   提供两个选项：「挂载 UniStorage 受管文件夹」与「挂载外部文件夹」；
 * - 未安装 UniStorage 时，仅提供「挂载外部文件夹」，不出现 UniStorage 选项。
 */

export type FolderMountMode = 'unistorage' | 'external'

export interface FolderMountModeItem {
    mode: FolderMountMode
    label: string
    description: string
    detail: string
}

export interface UniStorageMountLike {
    id: string
    absPath: string
    role?: string
    zoneSlug?: string
    label?: string
    readOnly?: boolean
    builtin?: boolean
    exists?: boolean
}

export interface UniStorageZoneLike {
    slug: string
    name?: string
    plugin?: string
    label?: string
    relPath?: string
    absPath: string
    exists?: boolean
    fileCount?: number
    dirCount?: number
}

export interface UniStorageFolderPickItem {
    absPath: string
    source: 'mount' | 'zone' | 'workspaceRoot'
    label: string
    description: string
    detail: string
}

export type ExternalMountRegisterPayload = {
    role: 'workspace'
    absPath: string
    label: string
    ownerPlugin: 'unianki'
}

export const UNISTORAGE_EXTENSION_IDS = ['union.unistorage', 'union.unimaterials'] as const

/** 检测用户是否已安装 UniStorage 扩展（兼容历史 ID union.unimaterials） */
export function isUniStorageInstalled(getExtension: (id: string) => unknown): boolean {
    return Boolean(getExtension('union.unistorage') || getExtension('union.unimaterials'))
}

export type UniStorageAvailabilityStatus =
    | 'available'
    | 'disabled'
    | 'unauthorized'
    | 'unavailable'

export interface UniStorageCapabilityModuleSnapshot {
    readonly id?: string
    readonly state?: string
    readonly enabled?: boolean
    readonly capabilities?: readonly string[]
}

export interface UniStorageCapabilityProbe {
    readonly getModule?: (id: string) => UniStorageCapabilityModuleSnapshot | undefined
    readonly hasCapability?: (id: string, capability: string) => boolean
    readonly isAuthorized?: boolean
    readonly getExtension?: (id: string) => unknown
}

export interface UniStorageAvailabilityResult {
    readonly status: UniStorageAvailabilityStatus
    readonly available: boolean
    readonly via: 'capability' | 'legacy-extension' | 'none'
    readonly moduleId?: string
    readonly reasonCode?:
        | 'UNISTORAGE_DISABLED'
        | 'UNISTORAGE_UNAUTHORIZED'
        | 'UNISTORAGE_UNAVAILABLE'
    readonly message: string
    readonly alternativeAction: {
        readonly mode: 'external'
        readonly command: 'unianki.selectWorkingDir'
        readonly label: string
    }
}

export interface UniStorageMountQueryOutcome {
    readonly ok: boolean
    readonly items: UniStorageFolderPickItem[]
    readonly errorCode?:
        | 'UNISTORAGE_DISABLED'
        | 'UNISTORAGE_UNAUTHORIZED'
        | 'UNISTORAGE_UNAVAILABLE'
        | 'UNISTORAGE_RPC_FAILED'
    readonly message?: string
    readonly fallbackMode?: 'external'
}

export interface RegisterAnkiWorkingDirMountResult {
    readonly status: 'mounted' | 'duplicate'
    readonly deduplicated: boolean
    readonly mount: UniStorageFolderPickItem
    readonly mounts: UniStorageFolderPickItem[]
    readonly message: string
}

const ALTERNATIVE_EXTERNAL_ACTION = Object.freeze({
    mode: 'external' as const,
    command: 'unianki.selectWorkingDir' as const,
    label: '挂载外部文件夹',
})

/**
 * 优先通过宿主可选能力表（union.capabilities）发现 UniStorage，
 * 仅在能力表不存在时回退扩展 ID 检测；明确区分停用、未授权与不可用状态。
 */
export function discoverUniStorageAvailability(
    probe: UniStorageCapabilityProbe,
): UniStorageAvailabilityResult {
    if (typeof probe.getModule === 'function') {
        const mod = probe.getModule('union.unistorage') ?? probe.getModule('union.unimaterials')
        if (mod) {
            const modId = mod.id || 'union.unistorage'
            if (mod.enabled === false || mod.state === 'disabled') {
                return {
                    status: 'disabled',
                    available: false,
                    via: 'capability',
                    moduleId: modId,
                    reasonCode: 'UNISTORAGE_DISABLED',
                    message: 'UniStorage 在当前工作区已停用，无法挂载受管目录；请重新启用或改用「挂载外部文件夹」。',
                    alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
                }
            }
            if (mod.state === 'failed') {
                return {
                    status: 'unavailable',
                    available: false,
                    via: 'capability',
                    moduleId: modId,
                    reasonCode: 'UNISTORAGE_UNAVAILABLE',
                    message: 'UniStorage 当前异常不可用，请改用「挂载外部文件夹」。',
                    alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
                }
            }
            const capAllowed = typeof probe.hasCapability === 'function'
                ? (probe.hasCapability(modId, 'workspace.fs') || probe.hasCapability(modId, 'service.export'))
                : true
            if (probe.isAuthorized === false || !capAllowed) {
                return {
                    status: 'unauthorized',
                    available: false,
                    via: 'capability',
                    moduleId: modId,
                    reasonCode: 'UNISTORAGE_UNAUTHORIZED',
                    message: 'UniStorage 授权不足（缺少 workspace.fs 或业务会话权限），请授权或改用「挂载外部文件夹」。',
                    alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
                }
            }
            return {
                status: 'available',
                available: true,
                via: 'capability',
                moduleId: modId,
                message: '已通过宿主能力表发现 UniStorage。',
                alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
            }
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
                message: 'UniStorage 授权不足，无法获取受管文件夹；可改用「挂载外部文件夹」。',
                alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
            }
        }
        return {
            status: 'available',
            available: true,
            via: 'legacy-extension',
            moduleId: 'union.unistorage',
            message: '已检测到 UniStorage 扩展。',
            alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
        }
    }

    return {
        status: 'unavailable',
        available: false,
        via: 'none',
        reasonCode: 'UNISTORAGE_UNAVAILABLE',
        message: 'UniStorage 未启用或不可用，已提供「挂载外部文件夹」作为替代入口。',
        alternativeAction: ALTERNATIVE_EXTERNAL_ACTION,
    }
}

function classifyAnkiStorageError(err: unknown): {
    errorCode: 'UNISTORAGE_UNAUTHORIZED' | 'UNISTORAGE_RPC_FAILED'
    message: string
} {
    const raw = err instanceof Error ? err.message : String(err ?? '')
    const code = err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : ''
    const combined = `${code} ${raw}`.toLowerCase()
    if (
        combined.includes('unauthorized') ||
        combined.includes('forbidden') ||
        combined.includes('permission') ||
        combined.includes('auth') ||
        combined.includes('授权')
    ) {
        return {
            errorCode: 'UNISTORAGE_UNAUTHORIZED',
            message: `UniStorage 授权不足，无法获取受管文件夹（${raw || code || 'UNAUTHORIZED'}）；可改用「挂载外部文件夹」。`,
        }
    }
    return {
        errorCode: 'UNISTORAGE_RPC_FAILED',
        message: `UniStorage 受管文件夹查询失败（${raw || code || 'RPC_ERROR'}）；可改用「挂载外部文件夹」。`,
    }
}

/**
 * 查询 UniStorage 受管目录，绝不将停用/未授权/RPC 失败静默显示为空列表。
 */
export async function resolveUniStorageMountQuery(
    availability: UniStorageAvailabilityResult,
    fetcher: () => Promise<{
        readonly mounts?: ReadonlyArray<UniStorageMountLike>
        readonly zones?: ReadonlyArray<UniStorageZoneLike>
        readonly workspaceRoot?: string
    }>,
): Promise<UniStorageMountQueryOutcome> {
    if (!availability.available) {
        return {
            ok: false,
            items: [],
            errorCode: availability.reasonCode ?? 'UNISTORAGE_UNAVAILABLE',
            message: availability.message,
            fallbackMode: 'external',
        }
    }
    try {
        const res = await fetcher()
        return {
            ok: true,
            items: buildUniStorageFolderItems({
                mounts: res.mounts,
                zones: res.zones,
                workspaceRoot: res.workspaceRoot,
            }),
        }
    } catch (err) {
        const classified = classifyAnkiStorageError(err)
        return {
            ok: false,
            items: [],
            errorCode: classified.errorCode,
            message: classified.message,
            fallbackMode: 'external',
        }
    }
}

/** 按物理路径去重工作目录挂载，避免重复挂载导致状态污染 */
export function registerWorkingDirMount(
    existingMounts: ReadonlyArray<UniStorageFolderPickItem>,
    candidateAbsPath: string,
): RegisterAnkiWorkingDirMountResult {
    const key = normalizeAbsPathKey(candidateAbsPath)
    if (!key) {
        throw new Error('挂载目录路径不能为空')
    }
    const existing = existingMounts.find(item => normalizeAbsPathKey(item.absPath) === key)
    if (existing) {
        return {
            status: 'duplicate',
            deduplicated: true,
            mount: existing,
            mounts: [...existingMounts],
            message: `工作目录已挂载 (${key})，跳过重复挂载。`,
        }
    }
    const mount: UniStorageFolderPickItem = {
        absPath: key,
        source: 'mount',
        label: `$(folder) ${pathBasename(key) || key}`,
        description: key,
        detail: 'UniAnki 外部挂载工作目录',
    }
    return {
        status: 'mounted',
        deduplicated: false,
        mount,
        mounts: [...existingMounts, mount],
        message: `已挂载工作目录 ${key}。`,
    }
}

/** 根据 UniStorage 安装状态构建工作目录挂载方式 QuickPick 列表 */
export function buildFolderMountModeItems(hasUniStorage: boolean): FolderMountModeItem[] {
    const items: FolderMountModeItem[] = []
    if (hasUniStorage) {
        items.push({
            mode: 'unistorage',
            label: '$(database) 挂载 UniStorage 受管文件夹',
            description: '从 UniStorage 工作区空间 / 受管挂载点选择',
            detail: '选取 UniStorage workspace 分区或已登记的受管挂载目录',
        })
    }
    items.push({
        mode: 'external',
        label: '$(folder-opened) 挂载外部文件夹',
        description: '通过系统文件夹选择器浏览任意本地目录',
        detail: '打开原生文件夹选择对话框，挂载本地磁盘上的外部文件夹',
    })
    return items
}

function normalizeAbsPathKey(absPath: string): string {
    const trimmed = absPath.trim()
    if (!trimmed) return ''
    if (trimmed === '/' || /^[A-Za-z]:[\\/]?$/.test(trimmed)) return trimmed
    return trimmed.replace(/[\\/]+$/, '')
}

function pathBasename(rawPath: string): string {
    const normalized = normalizeAbsPathKey(rawPath)
    if (!normalized) return ''
    const parts = normalized.split(/[\\/]/).filter(Boolean)
    return parts[parts.length - 1] || normalized
}

/** 构建外部文件夹反向登记到 UniStorage Vault 的 RPC 参数 */
export function buildExternalMountRegisterPayload(
    absPath: string,
    ownerPlugin: 'unianki' = 'unianki',
): ExternalMountRegisterPayload {
    const normalized = normalizeAbsPathKey(absPath)
    return {
        role: 'workspace',
        absPath: normalized,
        label: pathBasename(normalized) || normalized,
        ownerPlugin,
    }
}

/** 合并并按物理路径去重 UniStorage workspace 挂载点、空间分区与 workspaceRoot，生成 QuickPick 条目 */
export function buildUniStorageFolderItems(input: {
    mounts?: ReadonlyArray<UniStorageMountLike>
    zones?: ReadonlyArray<UniStorageZoneLike>
    workspaceRoot?: string
}): UniStorageFolderPickItem[] {
    const seen = new Set<string>()
    const items: UniStorageFolderPickItem[] = []

    for (const m of input.mounts ?? []) {
        const key = normalizeAbsPathKey(m.absPath)
        if (!key || seen.has(key)) continue
        seen.add(key)
        const title = (m.label || m.zoneSlug || m.id || key).trim()
        const tags: string[] = ['UniStorage 受管挂载点']
        if (m.zoneSlug) tags.push(`分区 ${m.zoneSlug}`)
        if (m.readOnly) tags.push('只读')
        if (m.exists === false) tags.push('目录待创建')
        items.push({
            absPath: key,
            source: 'mount',
            label: `$(folder-library) ${title}`,
            description: key,
            detail: tags.join(' · '),
        })
    }

    for (const z of input.zones ?? []) {
        const key = normalizeAbsPathKey(z.absPath)
        if (!key || seen.has(key)) continue
        seen.add(key)
        const title = (z.label || z.name || z.slug || key).trim()
        const tags: string[] = ['UniStorage 工作区分区']
        if (z.relPath) tags.push(z.relPath)
        if (typeof z.fileCount === 'number') tags.push(`${z.fileCount} 个文件`)
        if (z.exists === false) tags.push('目录待创建')
        items.push({
            absPath: key,
            source: 'zone',
            label: `$(folder) ${title}`,
            description: key,
            detail: tags.join(' · '),
        })
    }

    if (input.workspaceRoot) {
        const key = normalizeAbsPathKey(input.workspaceRoot)
        if (key && !seen.has(key)) {
            seen.add(key)
            items.push({
                absPath: key,
                source: 'workspaceRoot',
                label: '$(root-folder) UniStorage Workspace 根目录',
                description: key,
                detail: 'UniStorage 受管工作区根目录 (workspaceRoot)',
            })
        }
    }

    return items
}
