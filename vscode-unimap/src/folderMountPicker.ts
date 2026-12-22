/**
 * 工作目录挂载模式选择器（纯逻辑，零 vscode 运行时依赖，便于单测）
 *
 * - 当检测到已安装 UniStorage（union.unistorage 或历史 ID union.unimaterials）时，
 *   提供两个选项：「挂载 UniStorage 受管文件夹」与「挂载外部文件夹」；
 * - 未安装 UniStorage 时，仅提供「挂载外部文件夹」，不出现 UniStorage 选项。
 */

export type FolderMountMode = 'unistorage' | 'external' | 'reset'

export interface FolderMountModeItem {
    mode: FolderMountMode
    label: string
    description: string
    detail: string
}

export interface ActiveWorkingDir {
    absPath: string
    relPath?: string
    label?: string
    source: 'unistorage' | 'external'
}

export type ExternalMountRegisterPayload = {
    role: 'workspace'
    absPath: string
    label: string
    ownerPlugin: 'unimap'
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
    relPath?: string
    rawLabel?: string
    source: 'mount' | 'zone' | 'workspaceRoot'
    label: string
    description: string
    detail: string
}

export const UNISTORAGE_EXTENSION_IDS = ['union.unistorage', 'union.unimaterials'] as const

/** 检测用户是否已安装 UniStorage 扩展（兼容历史 ID union.unimaterials） */
export function isUniStorageInstalled(getExtension: (id: string) => unknown): boolean {
    return Boolean(getExtension('union.unistorage') || getExtension('union.unimaterials'))
}

/** 根据 UniStorage 安装状态与当前工作目录作用域构建工作目录挂载方式 QuickPick 列表 */
export function buildFolderMountModeItems(
    hasUniStorage: boolean,
    options?: { hasActiveScope?: boolean },
): FolderMountModeItem[] {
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
        detail: '打开原生文件夹选择对话框，挂载本地磁盘上的外部文件夹并自动登记到 UniStorage',
    })
    if (options?.hasActiveScope) {
        items.push({
            mode: 'reset',
            label: '$(root-folder) 重置为整个 Vault',
            description: '清除当前工作目录范围限定，显示整个活跃 Vault',
            detail: '恢复浏览当前全局 Vault 根目录下的全部导图与文件夹',
        })
    }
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
    ownerPlugin: 'unimap' = 'unimap',
): ExternalMountRegisterPayload {
    const normalized = normalizeAbsPathKey(absPath)
    return {
        role: 'workspace',
        absPath: normalized,
        label: pathBasename(normalized) || normalized,
        ownerPlugin,
    }
}

/** 计算 absPath 相对于当前活跃 Vault 根目录的 posix 相对路径；不在 Vault 内时返回 undefined */
export function resolveVaultRelPath(absPath: string, vaultRoot?: string | null): string | undefined {
    const normAbs = normalizeAbsPathKey(absPath).replace(/\\/g, '/')
    const normRoot = vaultRoot ? normalizeAbsPathKey(vaultRoot).replace(/\\/g, '/') : ''
    if (!normAbs || !normRoot) return undefined
    if (normAbs === normRoot) return ''
    const prefix = normRoot.endsWith('/') ? normRoot : `${normRoot}/`
    if (normAbs.startsWith(prefix)) {
        return normAbs.slice(prefix.length)
    }
    return undefined
}

/** 规范化 Vault 相对路径前缀（posix 风格，去除首尾斜杠） */
export function normalizeRelPathPrefix(relPath?: string | null): string {
    if (!relPath) return ''
    return relPath
        .replace(/\\/g, '/')
        .split('/')
        .map(seg => seg.trim())
        .filter(seg => seg.length > 0 && seg !== '.')
        .join('/')
}

/** 按 Vault 相对路径前缀过滤导图树条目 */
export function filterEntriesByRelPath<T extends { path: string }>(
    entries: ReadonlyArray<T>,
    relPath?: string | null,
): T[] {
    const prefix = normalizeRelPathPrefix(relPath)
    if (!prefix) return [...entries]
    const slashPrefix = `${prefix}/`
    return entries.filter(entry => {
        const norm = normalizeRelPathPrefix(entry.path)
        return norm === prefix || norm.startsWith(slashPrefix)
    })
}

/** 格式化导图树视图 description（展示当前工作目录与所属 Vault） */
export function formatActiveWorkingDirDescription(
    activeWorkingDir: ActiveWorkingDir | null,
    vaultName?: string,
    offline = false,
): string {
    if (offline) return 'UniGateway 离线'
    if (activeWorkingDir) {
        const displayLabel = (
            activeWorkingDir.label
            || activeWorkingDir.relPath
            || pathBasename(activeWorkingDir.absPath)
            || activeWorkingDir.absPath
        ).trim()
        return vaultName
            ? `工作目录: ${displayLabel} · Vault: ${vaultName}`
            : `工作目录: ${displayLabel}`
    }
    return vaultName ? `Vault: ${vaultName}` : 'Vault'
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
            rawLabel: title,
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
            ...(z.relPath ? { relPath: z.relPath } : {}),
            rawLabel: title,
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
                rawLabel: 'UniStorage Workspace',
                source: 'workspaceRoot',
                label: '$(root-folder) UniStorage Workspace 根目录',
                description: key,
                detail: 'UniStorage 受管工作区根目录 (workspaceRoot)',
            })
        }
    }

    return items
}
