import * as path from 'path'
import * as vscode from 'vscode'
import type { VaultRegistryItem } from '@uni/gateway-client'
import { makeWrapper } from '@uni/unimap-engine/codec'
import {
    createMindMapDocument,
    createMindMapNode,
    isConnectionStyle,
    isLayoutType,
    isThemeType,
    type ConnectionStyle,
    type LayoutType,
    type ThemeType,
} from '@uni/unimap-engine/model'
import {
    getMermaidStudioSpec,
    listMermaidDiagramKinds,
    type MermaidStudioSpec,
} from '@uni/unimap-engine/sdk'
import { DEFAULT_MINDMAP_MMD_DSL } from './mermaidKind'
import {
    buildExternalMountRegisterPayload,
    buildFolderMountModeItems,
    buildUniStorageFolderItems,
    filterEntriesByRelPath,
    formatActiveWorkingDirDescription,
    isUniStorageInstalled,
    normalizeRelPathPrefix,
    resolveVaultRelPath,
    type ActiveWorkingDir,
    type FolderMountModeItem,
    type UniStorageFolderPickItem,
} from './folderMountPicker'
import {
    formatClosureViewDescription,
    type ActiveProjectClosure,
    type ClosureFileEntry,
} from './projectClosure'
import {
    duplicateMap,
    gatewayErrorMessage,
    listMaps,
    moveEntry,
    readVaultSummary,
    renameMap as renameMapRemote,
    safeDirPath,
    type VaultSummary,
} from './volFs'

/**
 * 侧边栏「导图」树视图（薄客户端版）
 *
 * - 数据源：gatewayClient.vault.listEntries（vault 相对路径，逐层懒加载）
 * - 顶部为服务端标识（serverUrl + vault 名，点击配置远端地址）
 * - 服务端不可达时展示离线条目（重试 / 配置入口）
 * - 新建、删除、重命名、克隆、拖拽移动全部经网关远端执行
 */

export interface MapEntry {
    kind?:
        | 'map'
        | 'folder'
        | 'server-header'
        | 'offline'
        | 'closure-section'
        | 'closure-file'
        | 'closure-readonly'
        | 'closure-empty'
    /** 显示名 */
    name: string
    /** vault 相对路径（server-header/offline 时为说明文本；closure 条目时为 absPath 或 relPath） */
    path: string
    mtimeMs: number
    /** 项目闭包分段标识 */
    section?: 'writable' | 'readonly'
    /** 项目闭包文件元数据 */
    closureFile?: ClosureFileEntry
}

/** 树内拖拽专用 mime 类型（推荐格式 application/vnd.code.tree.<treeidlowercase>） */
export const MAPS_TREE_MIME_TYPE = 'application/vnd.code.tree.unimap-maps'

/** vault 相对路径工具（纯 posix 语义） */
function dirname(p: string): string {
    const idx = p.lastIndexOf('/')
    return idx >= 0 ? p.slice(0, idx) : ''
}

function basename(p: string): string {
    const idx = p.lastIndexOf('/')
    return idx >= 0 ? p.slice(idx + 1) : p
}

/** workspaceState 持久化键：当前 UniMap 活跃工作目录（独立于全局 Vault 切换） */
export const ACTIVE_WORKING_DIR_STATE_KEY = 'unimap.activeWorkingDir'

type BeforeRename = (path: string) => Promise<boolean>

export class MapsView implements vscode.TreeDataProvider<MapEntry>, vscode.TreeDragAndDropController<MapEntry> {

    private _onDidChange = new vscode.EventEmitter<void>()
    readonly onDidChangeTreeData = this._onDidChange.event

    readonly dropMimeTypes: readonly string[] = [MAPS_TREE_MIME_TYPE]
    readonly dragMimeTypes: readonly string[] = [MAPS_TREE_MIME_TYPE]

    private activeMapPath: string | null = null
    private activeWorkingDir: ActiveWorkingDir | null = null
    private activeClosure: ActiveProjectClosure | null = null
    private closureModeEnabled = false
    private workspaceState?: vscode.Memento
    private treeView?: vscode.TreeView<MapEntry>
    private summary: VaultSummary | null = null
    private offline = false

    /** 重命名联动回调（extension.handleMapRenamed：让打开的编辑器平滑迁移） */
    private renameHandler: ((oldPath: string, newPath: string) => Promise<void>) | null = null
    private beforeRename?: BeforeRename

    private cutEntry: MapEntry | null = null

    bindState(state?: vscode.Memento): void {
        this.workspaceState = state
        if (!state || typeof state.get !== 'function') {
            this.activeWorkingDir = null
            return
        }
        const stored = state.get<ActiveWorkingDir | null>(ACTIVE_WORKING_DIR_STATE_KEY, null)
        this.activeWorkingDir = stored && typeof stored.absPath === 'string' && stored.absPath.trim()
            ? stored
            : null
    }

    getActiveWorkingDir(): ActiveWorkingDir | null {
        return this.activeWorkingDir
    }

    async setActiveWorkingDir(dir: ActiveWorkingDir | null): Promise<void> {
        this.activeWorkingDir = dir
        if (this.workspaceState) {
            await this.workspaceState.update(ACTIVE_WORKING_DIR_STATE_KEY, dir ?? undefined)
        }
        this.refresh()
    }

    getActiveClosure(): ActiveProjectClosure | null {
        return this.activeClosure
    }

    isClosureModeEnabled(): boolean {
        return this.closureModeEnabled
    }

    isClosureModeActive(): boolean {
        return Boolean(this.closureModeEnabled && this.activeClosure)
    }

    setActiveClosure(closure: ActiveProjectClosure | null, options?: { enable?: boolean }): void {
        this.activeClosure = closure
        if (options?.enable !== undefined) {
            this.closureModeEnabled = Boolean(closure && options.enable)
        } else {
            this.closureModeEnabled = closure !== null
        }
        this.refresh()
    }

    setClosureModeEnabled(enabled: boolean): void {
        this.closureModeEnabled = Boolean(enabled && this.activeClosure)
        this.refresh()
    }

    toggleClosureMode(): boolean {
        if (!this.activeClosure) {
            this.closureModeEnabled = false
            this.refresh()
            return false
        }
        this.closureModeEnabled = !this.closureModeEnabled
        this.refresh()
        return this.closureModeEnabled
    }

    setRenameHandler(handler: (oldPath: string, newPath: string) => Promise<void>, before?: BeforeRename): void {
        this.renameHandler = handler
        this.beforeRename = before
    }

    hasMoveSource(): boolean {
        return this.cutEntry !== null
    }

    bindTreeView(treeView: vscode.TreeView<MapEntry>): void {
        this.treeView = treeView
        void this.updateViewTitle()
    }

    getSelection(): readonly MapEntry[] {
        return this.treeView?.selection ?? []
    }

    private async updateViewTitle(): Promise<void> {
        if (!this.treeView) return
        try {
            this.summary = await readVaultSummary()
            this.offline = false
        } catch {
            this.offline = true
        }
        if (this.closureModeEnabled && this.activeClosure) {
            this.treeView.description = formatClosureViewDescription(
                this.activeClosure,
                this.offline ? undefined : this.summary?.vaultName,
            )
            return
        }
        this.treeView.description = formatActiveWorkingDirDescription(
            this.activeWorkingDir,
            this.summary?.vaultName,
            this.offline,
        )
    }

    refresh(): void {
        void this.updateViewTitle()
        this._onDidChange.fire()
    }

    setActiveMap(path: string | null): void {
        if (this.activeMapPath !== path) {
            this.activeMapPath = path
            this.refresh()
        }
    }

    getTreeItem(entry: MapEntry): vscode.TreeItem {
        if (entry.kind === 'server-header') {
            const item = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.None)
            item.id = 'server-header'
            item.tooltip = `UniEngine Server: ${entry.path}\n点击修改 unimap.serverUrl（支持远端 IP）`
            item.iconPath = new vscode.ThemeIcon('cloud', new vscode.ThemeColor('charts.purple'))
            item.contextValue = 'unimap.serverHeader'
            item.command = { command: 'unimap.setServerUrl', title: '配置 UniEngine Server' }
            return item
        }

        if (entry.kind === 'offline') {
            const item = new vscode.TreeItem('UniEngine Server 不可达', vscode.TreeItemCollapsibleState.None)
            item.id = 'offline'
            item.description = '点击重试'
            item.tooltip = `无法连接 ${entry.path}\n请启动 uniengine-server，或检查 unimap.serverUrl 配置`
            item.iconPath = new vscode.ThemeIcon('debug-disconnect', new vscode.ThemeColor('charts.red'))
            item.contextValue = 'unimap.offline'
            item.command = { command: 'unimap.checkServer', title: '重试连接' }
            return item
        }

        if (entry.kind === 'closure-section') {
            const item = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.Expanded)
            item.id = `closure-section:${entry.section ?? entry.path}`
            if (entry.section === 'writable') {
                item.iconPath = new vscode.ThemeIcon('edit')
                item.contextValue = 'unimap.closureWritableSection'
                item.tooltip = `当前项目可写导图目录：${this.activeClosure?.projectDir ?? ''}`
            } else {
                item.iconPath = new vscode.ThemeIcon('lock')
                item.contextValue = 'unimap.closureReadonlySection'
                item.tooltip = '项目闭包中的只读引用导图（来自共享 Vault 或外部路径）'
            }
            return item
        }

        if (entry.kind === 'closure-empty') {
            const item = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.None)
            item.id = `closure-empty:${entry.section ?? entry.path}`
            item.iconPath = new vscode.ThemeIcon('info')
            item.contextValue = 'unimap.closureEmpty'
            if (entry.section === 'readonly') {
                item.description = '点击添加只读引用'
                item.command = { command: 'unimap.pinReadonlyMap', title: '添加只读引用导图' }
            }
            return item
        }

        if (entry.kind === 'closure-file') {
            const cf = entry.closureFile
            const isMmd = /\.(mmd|mermaid)$/i.test(entry.name)
            const displayName = entry.name.replace(/\.(um|olook|mmd|mermaid)$/i, '')
            const item = new vscode.TreeItem(displayName, vscode.TreeItemCollapsibleState.None)
            item.id = `closure-rw:${cf?.absPath || cf?.relPath || entry.path}`
            item.description = cf?.relPath && cf.relPath !== entry.name ? cf.relPath : '可写'
            item.tooltip = `${cf?.absPath || cf?.relPath || entry.path}\n权限: 本项目可写`
            item.iconPath = isMmd
                ? new vscode.ThemeIcon('type-hierarchy-sub')
                : new vscode.ThemeIcon('graph')
            item.contextValue = 'closureWritableFile'
            if (cf?.absPath) {
                item.resourceUri = vscode.Uri.file(cf.absPath)
            }
            item.command = {
                command: 'unimap.openClosureMap',
                title: isMmd ? '打开 Mermaid 实时编辑器' : '打开项目导图',
                arguments: [entry],
            }
            return item
        }

        if (entry.kind === 'closure-readonly') {
            const cf = entry.closureFile
            const displayName = entry.name.replace(/\.(um|olook|mmd|mermaid)$/i, '')
            const item = new vscode.TreeItem(displayName, vscode.TreeItemCollapsibleState.None)
            item.id = `closure-ro:${cf?.physicalId || cf?.absPath || cf?.relPath || entry.path}`
            item.description = cf?.exists === false ? '只读引用 (文件缺失)' : '只读引用'
            item.tooltip = `只读引用\n来源路径: ${cf?.absPath || cf?.relPath || entry.path}\n点击打开；右键可「移除只读引用」或「分叉复制到本项目」`
            item.iconPath = new vscode.ThemeIcon('lock')
            item.contextValue = 'closureReadonlyRef'
            if (cf?.absPath) {
                item.resourceUri = vscode.Uri.file(cf.absPath)
            }
            item.command = {
                command: 'unimap.openClosureMap',
                title: '以只读引用打开导图',
                arguments: [entry],
            }
            return item
        }

        if (entry.kind === 'folder') {
            const item = new vscode.TreeItem(entry.name, vscode.TreeItemCollapsibleState.Collapsed)
            item.id = `folder:${entry.path}`
            item.tooltip = entry.path
            item.iconPath = vscode.ThemeIcon.Folder
            item.contextValue = 'unimap.folder'
            item.resourceUri = vaultUri(entry.path)
            return item
        }

        // 显示名与磁盘物理文件名严格一致（仅去扩展名），杜绝重命名/保存时的“文件已删除”误判
        const isMmd = /\.(mmd|mermaid)$/i.test(entry.name)
        const displayName = entry.name.replace(/\.(um|olook|mmd|mermaid)$/i, '')
        const item = new vscode.TreeItem(displayName, vscode.TreeItemCollapsibleState.None)
        item.id = `map:${entry.path}`
        const isActive = this.activeMapPath !== null && entry.path === this.activeMapPath
        item.description = relativeTime(entry.mtimeMs)
        item.tooltip = `${entry.path}\n${new Date(entry.mtimeMs).toLocaleString()}${isActive ? '\n当前打开' : ''}`
        item.iconPath = isActive
            ? new vscode.ThemeIcon('record', new vscode.ThemeColor('charts.green'))
            : isMmd
                ? new vscode.ThemeIcon('type-hierarchy-sub')
                : new vscode.ThemeIcon('graph')
        item.contextValue = isMmd ? 'unimap.mmd' : 'unimap.map'
        item.resourceUri = vaultUri(entry.path)
        item.command = {
            command: 'unimap.openMap',
            title: isMmd ? '打开 Mermaid 实时编辑器' : '打开导图',
            arguments: [entry.path],
        }
        return item
    }

    getParent(element: MapEntry): MapEntry | null {
        if (element.kind !== 'map' && element.kind !== 'folder') return null
        const parent = dirname(element.path)
        if (!parent) return null
        const scopedRelPath = normalizeRelPathPrefix(this.activeWorkingDir?.relPath)
        if (scopedRelPath && parent === scopedRelPath) return null
        return { kind: 'folder', name: basename(parent), path: parent, mtimeMs: 0 }
    }

    async getChildren(element?: MapEntry): Promise<MapEntry[]> {
        if (this.closureModeEnabled && this.activeClosure) {
            if (!element) {
                return [
                    {
                        kind: 'closure-section',
                        section: 'writable',
                        name: `本项目可写 (${this.activeClosure.writableFiles.length})`,
                        path: 'closure:writable',
                        mtimeMs: 0,
                    },
                    {
                        kind: 'closure-section',
                        section: 'readonly',
                        name: `只读引用 (${this.activeClosure.readonlyRefs.length})`,
                        path: 'closure:readonly',
                        mtimeMs: 0,
                    },
                ]
            }
            if (element.kind === 'closure-section') {
                if (element.section === 'writable') {
                    if (this.activeClosure.writableFiles.length === 0) {
                        return [
                            {
                                kind: 'closure-empty',
                                section: 'writable',
                                name: '暂无可写导图 (.um / .mmd)',
                                path: 'closure:writable:empty',
                                mtimeMs: 0,
                            },
                        ]
                    }
                    return this.activeClosure.writableFiles.map(f => ({
                        kind: 'closure-file',
                        name: f.name,
                        path: f.absPath || f.relPath,
                        mtimeMs: 0,
                        closureFile: f,
                    }))
                }
                if (element.section === 'readonly') {
                    if (this.activeClosure.readonlyRefs.length === 0) {
                        return [
                            {
                                kind: 'closure-empty',
                                section: 'readonly',
                                name: '暂无只读引用',
                                path: 'closure:readonly:empty',
                                mtimeMs: 0,
                            },
                        ]
                    }
                    return this.activeClosure.readonlyRefs.map(f => ({
                        kind: 'closure-readonly',
                        name: f.name,
                        path: f.absPath || f.relPath,
                        mtimeMs: 0,
                        closureFile: f,
                    }))
                }
            }
            return []
        }

        if (element) {
            if (element.kind === 'folder') {
                return listDirEntries(element.path)
            }
            return []
        }

        // 根层级：目录内容（当工作目录限定在 Vault 子目录时，按 relPath 前缀作用域列出）
        const { gatewayClient } = await import('./gateway')
        const scopedRelPath = normalizeRelPathPrefix(this.activeWorkingDir?.relPath)
        try {
            const entries = await gatewayClient().vault.listEntries(
                scopedRelPath ? { dir: scopedRelPath } : {},
            )
            this.offline = false
            const mapped = entries.map(
                e => ({ kind: e.kind, name: e.name, path: e.path, mtimeMs: e.mtimeMs }) as MapEntry,
            )
            return filterEntriesByRelPath(mapped, scopedRelPath)
        } catch {
            this.offline = true
            return [
                { kind: 'offline', name: 'UniEngine 离线（点击查看重连选项）', path: this.serverUrlCached(), mtimeMs: 0 },
            ]
        }
    }

    private serverUrlCached(): string {
        return this.summary?.serverUrl ?? vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? ''
    }

    // ---------- 拖拽排序/移动（TreeDragAndDropController） ----------

    handleDrag(source: readonly MapEntry[], dataTransfer: vscode.DataTransfer, _token: vscode.CancellationToken): void {
        const movable = source.filter(e => e.kind === 'map' || e.kind === 'folder')
        if (movable.length === 0) return
        dataTransfer.set(MAPS_TREE_MIME_TYPE, new vscode.DataTransferItem(JSON.stringify(movable)))
    }

    async handleDrop(target: MapEntry | undefined, dataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
        if (token.isCancellationRequested) return
        const item = dataTransfer.get(MAPS_TREE_MIME_TYPE)
        if (!item) return

        let sources: MapEntry[] | undefined
        if (typeof item.value === 'string') {
            try {
                sources = JSON.parse(item.value) as MapEntry[]
            } catch {
                sources = undefined
            }
        } else if (Array.isArray(item.value)) {
            sources = item.value as MapEntry[]
        }
        if (!sources || sources.length === 0) return

        const targetFolder = this.resolveTargetFolder(target)
        if (targetFolder === null) return

        const errors: string[] = []
        for (const source of sources) {
            if (source.kind !== 'map' && source.kind !== 'folder') continue
            try {
                if (await this.moveEntry(source, targetFolder) === undefined) break
            } catch (err) {
                errors.push(gatewayErrorMessage(err))
            }
        }
        if (errors.length > 0) {
            void vscode.window.showErrorMessage(`移动失败：${errors[0]}${errors.length > 1 ? `（共 ${errors.length} 项错误）` : ''}`)
        }
        this.refresh()
    }

    /** 解析落点为待移入的文件夹：undefined → 当前工作目录（或 Vault 根目录）；folder → 自身；map → 所属文件夹 */
    private resolveTargetFolder(target?: MapEntry): string | null {
        if (!target) {
            const scopedRelPath = normalizeRelPathPrefix(this.activeWorkingDir?.relPath)
            return scopedRelPath ? safeDirPath(scopedRelPath) : ''
        }
        if (target.kind === 'folder') return safeDirPath(target.path)
        if (target.kind === 'map') return safeDirPath(dirname(target.path))
        return null
    }

    /**
     * 远端移动导图/文件夹：
     * - 文件夹不能移入自身或其子目录（服务端防环）
     * - 相同父目录幂等
     * - map → renameHandler 联动打开的编辑器
     */
    async moveEntry(
        source: MapEntry,
        targetFolder: string,
        onMapRenamed?: (oldPath: string, newPath: string) => Promise<void>,
    ): Promise<string | undefined> {
        const src = safeDirPath(source.path)
        if (!src) throw new Error('来源路径非法')
        if (dirname(src) === targetFolder) return src
        if (this.beforeRename && !await this.beforeRename(src)) return undefined

        // 保存后、移动前记下子导图路径。移动完成时旧目录已不存在。
        const handler = onMapRenamed ?? this.renameHandler
        const files = handler && source.kind === 'folder' ? await listMaps(src) : [src]
        const newPath = await moveEntry(src, targetFolder)
        if (handler) {
            for (const file of files) {
                await handler(file, newPath + file.slice(src.length))
            }
        }

        if (this.activeMapPath && (this.activeMapPath === src || this.activeMapPath.startsWith(`${src}/`))) {
            this.activeMapPath = `${newPath}${this.activeMapPath.slice(src.length)}`
        }
        return newPath
    }

    // ---------- 全键盘文件命令（剪切标记 → 目标粘贴） ----------

    selectForMove(entry?: MapEntry): MapEntry | null {
        const target = entry ?? this.treeView?.selection.find(e => e.kind === 'map' || e.kind === 'folder')
        if (!target || (target.kind !== 'map' && target.kind !== 'folder')) return null
        this.cutEntry = target
        return target
    }

    cancelMove(): void {
        this.cutEntry = null
    }

    async executeMoveToTarget(target?: MapEntry): Promise<string | undefined> {
        if (!this.cutEntry) return undefined
        const fallback = target
            ?? this.treeView?.selection.find(e => e !== this.cutEntry && (e.kind === 'map' || e.kind === 'folder'))
        const targetFolder = this.resolveTargetFolder(fallback)
        if (targetFolder === null) return undefined
        const newPath = await this.moveEntry(this.cutEntry, targetFolder)
        if (newPath === undefined) return undefined
        this.cutEntry = null
        this.refresh()
        return newPath
    }
}

/** unimap-vault:/<相对路径> 虚拟文档 URI（自定义编辑器与纯文本模式共用） */
export function vaultUri(relPath: string): vscode.Uri {
    return vscode.Uri.parse(`unimap-vault:/${relPath.split('/').map(encodeURIComponent).join('/')}`)
}

/** 从虚拟文档 URI 还原 vault 相对路径 */
export function vaultPathOf(uri: vscode.Uri): string {
    return uri.path.split('/').filter(Boolean).map(decodeURIComponent).join('/')
}

const MAP_FILE_EXT_RE = /\.(um|olook|mmd|mermaid)$/i

function decodeUriPathSafe(uri: { path?: string; fsPath?: string }): string {
    const rawPath = typeof uri.path === 'string' && uri.path
        ? uri.path
        : (typeof uri.fsPath === 'string' ? uri.fsPath : '')
    if (!rawPath) return ''
    return rawPath
        .split('/')
        .filter(Boolean)
        .map(seg => {
            try {
                return decodeURIComponent(seg)
            } catch {
                return seg
            }
        })
        .join('/')
}

function resolveSingleTargetDir(entry: unknown): string | undefined {
    if (entry === null || entry === undefined) return undefined

    if (typeof entry === 'string') {
        const trimmed = entry.trim()
        return trimmed ? safeDirPath(trimmed) : undefined
    }

    if (typeof entry !== 'object') return undefined
    const obj = entry as Record<string, unknown>

    if (obj.kind === 'server-header' || obj.kind === 'offline') {
        return undefined
    }

    if (obj.kind === 'folder' && typeof obj.path === 'string') {
        return safeDirPath(obj.path)
    }

    if (obj.kind === 'map' && typeof obj.path === 'string') {
        return safeDirPath(dirname(safeDirPath(obj.path)))
    }

    const isUriLike =
        entry instanceof vscode.Uri ||
        (typeof obj.scheme === 'string' && (typeof obj.path === 'string' || typeof obj.fsPath === 'string'))
    if (isUriLike) {
        let decoded: string
        try {
            decoded = typeof obj.path === 'string' && obj.path
                ? vaultPathOf(entry as vscode.Uri)
                : decodeUriPathSafe(obj as { path?: string; fsPath?: string })
        } catch {
            decoded = decodeUriPathSafe(obj as { path?: string; fsPath?: string })
        }
        const normalized = safeDirPath(decoded)
        return MAP_FILE_EXT_RE.test(normalized) ? safeDirPath(dirname(normalized)) : normalized
    }

    if ('resourceUri' in obj && obj.resourceUri !== undefined && obj.resourceUri !== null) {
        return resolveSingleTargetDir(obj.resourceUri)
    }

    if (obj.kind === undefined && typeof obj.path === 'string') {
        const normalized = safeDirPath(obj.path)
        if (!normalized) return undefined
        return MAP_FILE_EXT_RE.test(normalized) ? safeDirPath(dirname(normalized)) : normalized
    }

    return undefined
}

/**
 * 解析新建文件 / 新建文件夹的目标 Vault 相对目录：
 * - 优先解析显式传入的 entry（folder/map MapEntry、unimap-vault: Uri、含 resourceUri 对象、字符串路径、无 kind 的 { path } 对象）；
 *   忽略 server-header / offline 条目。
 * - 若 entry 为空或无效，回退使用 selection 中首个有效的 folder 或 map（map 取父目录）。
 * - 均为空时返回 ''（Vault 根目录）。
 */
export function resolveTargetDir(entry?: unknown, selection?: readonly MapEntry[]): string {
    const direct = resolveSingleTargetDir(entry)
    if (direct !== undefined) return direct

    if (selection && selection.length > 0) {
        for (const item of selection) {
            if (!item || (item.kind !== 'folder' && item.kind !== 'map')) continue
            const fromSelection = resolveSingleTargetDir(item)
            if (fromSelection !== undefined) return fromSelection
        }
    }

    return ''
}

function serverHost(serverUrl: string): string {
    try {
        return new URL(serverUrl).host
    } catch {
        return serverUrl
    }
}

async function listDirEntries(dir: string): Promise<MapEntry[]> {
    const { gatewayClient } = await import('./gateway')
    const entries = await gatewayClient().vault.listEntries({ dir })
    return entries.map(e => ({ kind: e.kind, name: e.name, path: e.path, mtimeMs: e.mtimeMs }) as MapEntry)
}

// ---------- 对话框（全部远端执行） ----------

/** 服务端地址配置对话框 */
export async function serverUrlDialog(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? ''
    const picked = await vscode.window.showInputBox({
        prompt: 'UniEngine Server 地址（本机默认 http://127.0.0.1:47290；跨机填远端 IP）',
        value: current,
        placeHolder: 'http://127.0.0.1:47290',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return undefined
            if (!/^https?:\/\/\S+$/i.test(trimmed)) return '格式应为 http(s)://host:port'
            return undefined
        },
    })
    if (picked === undefined) return
    const targetUrl = picked.trim()
    try {
        await vscode.workspace.getConfiguration('unimap').update('serverUrl', targetUrl, vscode.ConfigurationTarget.Global)
    } catch {
        try {
            await vscode.workspace.getConfiguration('unimap').update('serverUrl', targetUrl, vscode.ConfigurationTarget.Workspace)
        } catch {
            // VSCode 配置尚未完成 registry 刷新时，安全容错不中断
        }
    }
    // 配置变化监听器负责重连与刷新；这里主动兜底一次
    void vscode.commands.executeCommand('unimap.checkServer')
}

// ---------- 多知识库切换（Vault Switch） ----------

/** QuickPick 条目：已知 Vault / 挂载工作目录 / 打开新建路径 */
type VaultPickItem =
    | (vscode.QuickPickItem & { pick: 'vault'; vault: VaultRegistryItem })
    | (vscode.QuickPickItem & { pick: 'mount-working-dir' })
    | (vscode.QuickPickItem & { pick: 'open-new' })

export interface MountWorkingDirOptions {
    onSwitched?: () => void
    getActiveWorkingDir?: () => ActiveWorkingDir | null
    setActiveWorkingDir?: (dir: ActiveWorkingDir | null) => Promise<void> | void
}

/**
 * 挂载工作目录对话框（不切换全局 UniEngine Vault，仅设置 UniMap 活跃工作目录）：
 * - 已安装 UniStorage（union.unistorage / union.unimaterials）：提供「挂载 UniStorage 受管文件夹」与「挂载外部文件夹」
 * - 未安装 UniStorage：仅提供「挂载外部文件夹」
 * - 若当前已限定工作目录作用域：额外提供「重置为整个 Vault」
 * - 挂载外部文件夹时自动反向登记到 UniStorage Vault（storage.mounts.add, ownerPlugin: 'unimap'）
 */
export async function mountWorkingDirDialog(
    onSwitchedOrOptions?: (() => void) | MountWorkingDirOptions,
): Promise<void> {
    const options: MountWorkingDirOptions = typeof onSwitchedOrOptions === 'function'
        ? { onSwitched: onSwitchedOrOptions }
        : (onSwitchedOrOptions ?? {})

    const hasUniStorage = isUniStorageInstalled(id => vscode.extensions.getExtension(id))
    const currentWorkingDir = options.getActiveWorkingDir?.() ?? null
    const modeItems = buildFolderMountModeItems(hasUniStorage, {
        hasActiveScope: currentWorkingDir !== null,
    })
    const pickedMode = await vscode.window.showQuickPick<FolderMountModeItem>(modeItems, {
        title: 'UniMap: 挂载工作目录',
        placeHolder: '选择挂载 UniMap 工作目录的方式（不会切换全局 Vault）',
        matchOnDescription: true,
        matchOnDetail: true,
    })
    if (!pickedMode) return

    if (pickedMode.mode === 'reset') {
        await options.setActiveWorkingDir?.(null)
        void vscode.window.showInformationMessage('UniMap：已重置工作目录为整个 Vault。')
        options.onSwitched?.()
        return
    }

    const { gatewayClient } = await import('./gateway')
    const client = gatewayClient()

    if (pickedMode.mode === 'unistorage') {
        const [mountsRes, zonesRes, vaultInfoRes] = await Promise.allSettled([
            client.storage.mounts.list({ role: 'workspace' }),
            client.storage.zones.list({ space: 'workspace' }),
            client.vault.info(),
        ])
        if (mountsRes.status === 'rejected' && zonesRes.status === 'rejected') {
            void vscode.window.showErrorMessage(
                `获取 UniStorage 受管文件夹失败：${gatewayErrorMessage(mountsRes.reason)}`,
            )
            return
        }
        const mounts = mountsRes.status === 'fulfilled' ? mountsRes.value.mounts : []
        const zones = zonesRes.status === 'fulfilled' ? zonesRes.value.zones : []
        const workspaceRoot = zonesRes.status === 'fulfilled' ? zonesRes.value.roots?.workspaceRoot : undefined
        const vaultRoot = vaultInfoRes.status === 'fulfilled' ? vaultInfoRes.value.root : undefined

        const folderItems = buildUniStorageFolderItems({ mounts, zones, workspaceRoot })
        if (folderItems.length === 0) {
            void vscode.window.showInformationMessage(
                'UniMap：未在 UniStorage 中找到可用的受管工作区文件夹，可改用「挂载外部文件夹」。',
            )
            return
        }
        const selected = await vscode.window.showQuickPick<UniStorageFolderPickItem>(folderItems, {
            title: 'UniMap: 挂载 UniStorage 受管文件夹',
            placeHolder: '选择要挂载为 UniMap 工作目录的 UniStorage 受管文件夹',
            matchOnDescription: true,
            matchOnDetail: true,
        })
        if (!selected) return

        const relPath = resolveVaultRelPath(selected.absPath, vaultRoot)
        const label = (selected.rawLabel || path.basename(selected.absPath) || selected.absPath).trim()
        await options.setActiveWorkingDir?.({
            absPath: selected.absPath,
            ...(relPath ? { relPath } : {}),
            label,
            source: 'unistorage',
        })
        void vscode.window.showInformationMessage(`UniMap：已挂载工作目录「${label}」（${selected.absPath}）`)
        options.onSwitched?.()
        return
    }

    const uris = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: '挂载此外部文件夹',
    })
    if (!uris || uris.length === 0) return

    const absPath = uris[0].fsPath
    const registerPayload = buildExternalMountRegisterPayload(absPath, 'unimap')
    await client
        .call('storage', 'mounts.add', registerPayload)
        .catch(() => null)

    const vaultInfo = await client.vault.info().catch(() => null)
    const relPath = resolveVaultRelPath(registerPayload.absPath, vaultInfo?.root)

    await options.setActiveWorkingDir?.({
        absPath: registerPayload.absPath,
        ...(relPath ? { relPath } : {}),
        label: registerPayload.label,
        source: 'external',
    })
    void vscode.window.showInformationMessage(
        `UniMap：已挂载外部工作目录「${registerPayload.label}」（${registerPayload.absPath}）`,
    )
    options.onSwitched?.()
}

/**
 * 切换全局 Vault 对话框：
 * - 列出服务端全局注册表中的全部已知 Vault（当前活跃项带 $(check)，其余 $(folder) 附路径与最近打开时间）
 * - 「挂载工作目录...」：进入统一工作目录挂载选择（UniStorage 受管文件夹 / 外部文件夹，不切换全局 Vault）
 * - 「打开 / 新建」：输入服务端本地绝对路径动态打开（不存在时自动初始化）
 * - 「切换服务端地址」：转入 serverUrlDialog 配置另一台 UniEngine Server
 * 切换成功后回调 onSwitched（extension 侧刷新导图树 / 数据集树 / 状态栏）
 */
export async function switchVaultDialog(
    onSwitchedOrOptions?: (() => void) | (MountWorkingDirOptions & { onGlobalVaultSwitched?: () => void }),
): Promise<void> {
    const options = typeof onSwitchedOrOptions === 'function'
        ? { onSwitched: onSwitchedOrOptions }
        : (onSwitchedOrOptions ?? {})
    const { gatewayClient } = await import('./gateway')
    let vaults: VaultRegistryItem[]
    try {
        vaults = await gatewayClient().vault.listVaults()
    } catch (err) {
        void vscode.window
            .showErrorMessage(
                `无法连接 UniEngine Server：${gatewayErrorMessage(err)}`,
                '切换服务端地址',
            )
            .then(picked => {
                if (picked === '切换服务端地址') void serverUrlDialog()
            })
        return
    }

    const hasUniStorage = isUniStorageInstalled(id => vscode.extensions.getExtension(id))
    const vaultItems: VaultPickItem[] = vaults.map(v => ({
        pick: 'vault',
        vault: v,
        label: `${v.current ? '$(check)' : '$(folder)'} ${v.name}`,
        description: v.path,
        detail: v.current
            ? '当前活跃全局 Vault'
            : v.lastOpened
                ? `最近打开：${relativeTime(v.lastOpened)}`
                : '尚未记录打开时间',
    }))
    const mountWorkingDir: VaultPickItem = {
        pick: 'mount-working-dir',
        label: '$(folder-opened) 挂载工作目录...',
        detail: hasUniStorage
            ? '选择挂载 UniStorage 受管文件夹或本地外部文件夹（不切换全局 Vault）'
            : '通过系统文件夹选择对话框挂载本地外部文件夹（不切换全局 Vault）',
        alwaysShow: true,
    }
    const openNew: VaultPickItem = {
        pick: 'open-new',
        label: '$(add) 打开 / 新建本地或远端全局 Vault 目录...',
        detail: '输入服务端本地的 Vault 根目录绝对路径（目录不存在时自动初始化）',
        alwaysShow: true,
    }

    const picked = await vscode.window.showQuickPick<VaultPickItem>(
        [...vaultItems, mountWorkingDir, openNew],
        {
            title: 'UniMap: 切换全局 Vault',
            placeHolder: '选择要切换到的全局 Vault 工作空间（当前挂载项排在最前）',
            matchOnDescription: true,
            matchOnDetail: true,
        },
    )
    if (!picked) return

    if (picked.pick === 'mount-working-dir') {
        await mountWorkingDirDialog(options)
        return
    }

    let targetPath: string
    if (picked.pick === 'open-new') {
        const input = await vscode.window.showInputBox({
            prompt: '输入 Vault 根目录绝对路径（服务端本地路径，支持 ~/ 前缀；不存在时自动初始化）',
            placeHolder: '/Users/me/Documents/MyVault 或 ~/vaults/notes',
            validateInput: val => (val.trim() ? undefined : '路径不能为空'),
        })
        if (!input || !input.trim()) return
        targetPath = input.trim()
    } else {
        targetPath = picked.vault.path
    }

    await switchVaultTo(targetPath, () => {
        options.onGlobalVaultSwitched?.()
        options.onSwitched?.()
    })
}

/** 执行远端 Vault 切换：成功后通知用户并触发联动刷新 */
async function switchVaultTo(targetPath: string, onSwitched?: () => void): Promise<void> {
    const { gatewayClient } = await import('./gateway')
    try {
        const result = await gatewayClient().vault.switchVault({ path: targetPath })
        void vscode.window.showInformationMessage(
            `已切换到 Vault「${result.name}」（${result.root}，${result.mapCount} 篇导图）`,
        )
        onSwitched?.()
    } catch (err) {
        void vscode.window.showErrorMessage(`切换 Vault 失败: ${gatewayErrorMessage(err)}`)
    }
}

/**
 * 新建标准 `.mmd` 思维导图（Mermaid mindmap DSL，服务端 writeText 原样落盘），
 * 返回 vault 相对路径；重名自动派生 未命名导图(1)、(2)…
 */
export async function createMap(targetDir?: string): Promise<string> {
    const dir = safeDirPath(targetDir ?? '')
    const { gatewayClient } = await import('./gateway')
    const existing = new Set<string>()
    try {
        const entries = await gatewayClient().vault.listEntries({ dir })
        for (const e of entries) existing.add(e.name)
    } catch {
        // 目录暂不可达：跳过前端去重（服务端写入时仍会按物理文件冲突拒绝）
    }
    let n = 0
    let name = '未命名导图'
    const fileNameOf = (mapName: string) => `${mapName}.mmd`
    while (existing.has(fileNameOf(name))) {
        n += 1
        name = `未命名导图(${n})`
    }
    const file = `${dir ? `${dir}/` : ''}${fileNameOf(name)}`
    await gatewayClient().vault.writeText({ file, text: DEFAULT_MINDMAP_MMD_DSL })
    return file
}

// ---------- 分离新建文件对话框：.um UniMap 导图 / .mmd Mermaid 全谱系图谱 ----------

/** Mermaid 新建 QuickPick 条目（仅 .mmd）：置顶 Mermaid mindmap / 其余 Mermaid 全谱系图型 / 分隔行 */
export type MermaidDiagramPickItem =
    | (vscode.QuickPickItem & { pick: 'mmd-mindmap'; spec: MermaidStudioSpec })
    | (vscode.QuickPickItem & { pick: 'mmd-diagram'; spec: MermaidStudioSpec })
    | (vscode.QuickPickItem & { pick: 'separator'; groupId: string })

/** 构建 Mermaid 图谱新建 QuickPick 分组列表（仅 .mmd：置顶 Mermaid mindmap + 其余 4 家族全谱系，跳过重复 mindmap） */
export function mermaidDiagramPickItems(): MermaidDiagramPickItem[] {
    const separatorKind = vscode.QuickPickItemKind?.Separator ?? -1
    const items: MermaidDiagramPickItem[] = []

    const mindmapSpec = getMermaidStudioSpec('mindmap')
    if (mindmapSpec) {
        items.push(
            {
                pick: 'separator',
                groupId: 'mermaid-mindmap',
                label: 'Mermaid 思维导图 (.mmd)',
                kind: separatorKind,
            },
            {
                pick: 'mmd-mindmap',
                spec: mindmapSpec,
                label: '$(file-code) Mermaid 思维导图 (.mmd)',
                description: 'mindmap · .mmd',
                detail: '纯标准 Mermaid mindmap 文本格式（双栏实时预览）',
            },
        )
    }

    const seenFamilies = new Set<string>()
    for (const kind of listMermaidDiagramKinds()) {
        if (kind === 'mindmap') continue
        const spec = getMermaidStudioSpec(kind)
        if (!spec) continue
        if (!seenFamilies.has(spec.family)) {
            seenFamilies.add(spec.family)
            items.push({
                pick: 'separator',
                groupId: spec.family,
                label: spec.familyLabel,
                kind: separatorKind,
            })
        }
        items.push({
            pick: 'mmd-diagram',
            spec,
            label: `$(file-code) ${spec.displayName}`,
            description: `${spec.kind} · .mmd`,
            detail: spec.description,
        })
    }
    return items
}

/** 剥离用户误输入的目标扩展名尾缀，避免生成 `.um.um` 或 `.mmd.mmd` */
function stripTargetExtension(raw: string, ext: '.um' | '.mmd'): string {
    const trimmed = raw.trim()
    const pattern = ext === '.um' ? /\.um$/i : /\.(?:mmd|mermaid)$/i
    return trimmed.replace(pattern, '').trim()
}

/** 读取目标目录已有条目名集合（目录暂不可达时返回空集） */
async function listExistingNames(dir: string): Promise<Set<string>> {
    const { gatewayClient } = await import('./gateway')
    const existing = new Set<string>()
    try {
        const entries = await gatewayClient().vault.listEntries({ dir })
        for (const e of entries) existing.add(e.name)
    } catch {
        // 目录暂不可达：跳过去重（服务端写入时仍会按物理文件冲突拒绝）
    }
    return existing
}

/** 基于已有文件名集合派生不冲突的基础名（不含扩展名）：base → base(1) → base(2)… */
function deriveUniqueBaseName(existing: ReadonlySet<string>, baseName: string, ext: '.um' | '.mmd'): string {
    let candidate = baseName
    let n = 0
    while (existing.has(`${candidate}${ext}`)) {
        n += 1
        candidate = `${baseName}(${n})`
    }
    return candidate
}

/** 构造标准 Mermaid mindmap DSL，并将根节点文本对齐为用户输入的名称 */
export function buildMindmapMmdDsl(rootName: string): string {
    const safeName = rootName.replace(/[\r\n]+/g, ' ').replace(/\)\)/g, ')').trim() || '未命名导图'
    return DEFAULT_MINDMAP_MMD_DSL.replace('root((未命名导图))', `root((${safeName}))`)
}

/** 读取用户配置的 `.um` 默认参数（兼容 defaultTheme/theme、defaultConnectionStyle/connectionStyle、defaultRainbowBranch/rainbowBranch） */
function readUserDefaultMapOptions(): {
    layout: LayoutType
    theme: ThemeType
    connectionStyle: ConnectionStyle
    rainbowBranch: boolean
} {
    const cfg = vscode.workspace.getConfiguration('unimap')
    const rawLayout = cfg.get<string>('defaultLayout')
    const layout: LayoutType = isLayoutType(rawLayout) ? rawLayout : 'mind'

    const rawTheme = cfg.get<string>('defaultTheme') ?? cfg.get<string>('theme')
    let theme: ThemeType = 'light'
    if (isThemeType(rawTheme)) {
        theme = rawTheme
    } else if (rawTheme === 'auto') {
        const kind = vscode.window.activeColorTheme?.kind
        const darkKind = vscode.ColorThemeKind?.Dark ?? 2
        const hcDarkKind = vscode.ColorThemeKind?.HighContrast ?? 3
        theme = kind === darkKind || kind === hcDarkKind ? 'dark' : 'light'
    }

    const rawConnection = cfg.get<string>('defaultConnectionStyle') ?? cfg.get<string>('connectionStyle')
    const connectionStyle: ConnectionStyle = isConnectionStyle(rawConnection) ? rawConnection : 'curve'

    const rawRainbow = cfg.get<boolean>('defaultRainbowBranch') ?? cfg.get<boolean>('rainbowBranch')
    const rainbowBranch = Boolean(rawRainbow)

    return { layout, theme, connectionStyle, rainbowBranch }
}

/**
 * 新建 UniMap 思维导图对话框（仅 .um）：
 * 单步 InputBox 输入名称（自动去重默认值，自动剥离重复 .um 尾缀，校验非法字符），
 * 经 vault.write 落盘标准 MindMapDocument，返回 vault 相对路径；取消则返回 undefined。
 */
export async function createMapDialog(targetDir?: string): Promise<string | undefined> {
    const dir = safeDirPath(targetDir ?? '')
    const dirLabel = dir || '根目录'
    const ext = '.um' as const
    const existing = await listExistingNames(dir)
    const suggestedName = deriveUniqueBaseName(existing, '未命名导图', ext)

    const nameInput = await vscode.window.showInputBox({
        title: `新建思维导图 (.um) · 目标目录：${dirLabel}`,
        prompt: `输入 UniMap 导图名称（将创建 .um 文件，目标目录：${dirLabel}）`,
        value: suggestedName,
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            const stripped = stripTargetExtension(trimmed, ext)
            if (!stripped) return '名称不能为空'
            if (stripped === '.' || stripped === '..') return '名称非法'
            return undefined
        },
    })
    if (nameInput === undefined) return undefined

    const cleanName = stripTargetExtension(nameInput, ext)
    if (!cleanName) return undefined

    const latestExisting = await listExistingNames(dir)
    const finalName = deriveUniqueBaseName(latestExisting, cleanName, ext)
    const file = `${dir ? `${dir}/` : ''}${finalName}${ext}`
    const { gatewayClient } = await import('./gateway')

    const opts = readUserDefaultMapOptions()
    const doc = createMindMapDocument({
        name: finalName,
        root: createMindMapNode({ text: finalName }),
        layout: opts.layout,
        theme: opts.theme,
        connectionStyle: opts.connectionStyle,
        rainbowBranch: opts.rainbowBranch,
    })
    await gatewayClient().vault.write({ file, document: makeWrapper(doc) })
    return file
}

/**
 * 新建 Mermaid 图谱对话框（仅 .mmd）：
 * Step 1：分组 QuickPick 选择 Mermaid 图型（置顶 mindmap + 其余全谱系 .mmd）
 * Step 2：InputBox 输入名称（自动去重默认值，自动剥离重复 .mmd/.mermaid 尾缀，校验非法字符）
 * Step 3：经 vault.writeText 落盘纯 Mermaid 文本，返回 vault 相对路径；取消则返回 undefined。
 */
export async function createDiagramDialog(targetDir?: string): Promise<string | undefined> {
    const dir = safeDirPath(targetDir ?? '')
    const dirLabel = dir || '根目录'
    const picked = await vscode.window.showQuickPick<MermaidDiagramPickItem>(mermaidDiagramPickItems(), {
        title: `新建 Mermaid 图谱 (.mmd) · 目标目录：${dirLabel}`,
        placeHolder: '选择要新建的 Mermaid 图谱类型（将创建 .mmd 文件，可输入关键字筛选）',
        matchOnDescription: true,
        matchOnDetail: true,
        ignoreFocusOut: false,
    })
    if (!picked || picked.pick === 'separator') return undefined

    const ext = '.mmd' as const
    const baseDefault = picked.pick === 'mmd-diagram' ? picked.spec.displayName : '未命名导图'
    const existing = await listExistingNames(dir)
    const suggestedName = deriveUniqueBaseName(existing, baseDefault, ext)

    const promptBase = picked.pick === 'mmd-mindmap'
        ? '输入 Mermaid 思维导图名称（将创建 mindmap .mmd 文件）'
        : `输入「${picked.spec.displayName}」图谱名称（将创建 ${picked.spec.kind} .mmd 文件）`

    const nameInput = await vscode.window.showInputBox({
        title: `新建 Mermaid 图谱 (.mmd) · 目标目录：${dirLabel}`,
        prompt: `${promptBase}（目标目录：${dirLabel}）`,
        value: suggestedName,
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            const stripped = stripTargetExtension(trimmed, ext)
            if (!stripped) return '名称不能为空'
            if (stripped === '.' || stripped === '..') return '名称非法'
            return undefined
        },
    })
    if (nameInput === undefined) return undefined

    const cleanName = stripTargetExtension(nameInput, ext)
    if (!cleanName) return undefined

    const latestExisting = await listExistingNames(dir)
    const finalName = deriveUniqueBaseName(latestExisting, cleanName, ext)
    const file = `${dir ? `${dir}/` : ''}${finalName}${ext}`
    const { gatewayClient } = await import('./gateway')

    const text = picked.pick === 'mmd-mindmap'
        ? buildMindmapMmdDsl(finalName)
        : picked.spec.starterDsl
    await gatewayClient().vault.writeText({ file, text })
    return file
}

/** 向后兼容别名：委托给 createMapDialog（仅创建 .um 导图） */
export async function createFileDialog(targetDir?: string): Promise<string | undefined> {
    return createMapDialog(targetDir)
}

export async function createFolderDialog(target?: unknown, forceRoot = false): Promise<string | undefined> {
    const parentDir = forceRoot ? '' : resolveTargetDir(target)
    const dirLabel = parentDir || '根目录'
    const name = await vscode.window.showInputBox({
        title: `新建文件夹 · 目标目录：${dirLabel}`,
        prompt: `输入新文件夹名称（目标目录：${dirLabel}）`,
        placeHolder: '例如: 工作笔记 或 2026',
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '文件夹名称不能为空'
            if (trimmed === '.' || trimmed === '..') return '名称非法'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!name || !name.trim()) return undefined
    const dir = parentDir ? `${parentDir}/${name.trim()}` : name.trim()
    const { gatewayClient } = await import('./gateway')
    await gatewayClient().vault.ensureFolder({ dir })
    return dir
}

export async function renameFolderDialog(entry?: MapEntry, before?: BeforeRename): Promise<string | undefined> {
    if (!entry?.path) return undefined
    const currentName = entry.name
    const newName = await vscode.window.showInputBox({
        prompt: '输入新的文件夹名称',
        value: currentName,
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '文件夹名称不能为空'
            if (trimmed === '.' || trimmed === '..') return '名称非法'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!newName || !newName.trim() || newName.trim() === currentName) return undefined
    if (before && !await before(entry.path)) return undefined
    const { gatewayClient } = await import('./gateway')
    const res = await gatewayClient().vault.renameEntry({ path: entry.path, newName: newName.trim() })
    return res.to
}

export async function deleteFolderDialog(entry?: MapEntry): Promise<void> {
    if (!entry?.path) return
    if (!entry.path) {
        void vscode.window.showErrorMessage('不能删除 Vault 根目录')
        return
    }
    const picked = await vscode.window.showWarningMessage(
        `确定删除文件夹「${entry.name}」及其全部内容？该操作不可恢复。`,
        { modal: true },
        '删除',
    )
    if (picked !== '删除') return
    const { gatewayClient } = await import('./gateway')
    await gatewayClient().vault.deleteFolder({ dir: entry.path })
}

export async function deleteMap(path: string): Promise<void> {
    const base = basename(path)
    if (!/\.(um|olook|mmd|mermaid)$/i.test(base)) throw new Error(`非法文件名: ${base}`)
    const picked = await vscode.window.showWarningMessage(
        `确定删除「${base.replace(/\.(um|olook|mmd|mermaid)$/i, '')}」？该操作不可恢复。`,
        { modal: true },
        '删除',
    )
    if (picked !== '删除') return
    const { gatewayClient } = await import('./gateway')
    await gatewayClient().vault.delete({ file: path })
}

export async function renameMapDialog(entry: { path?: string } | undefined, before?: BeforeRename): Promise<string | undefined> {
    if (!entry?.path) return undefined
    const currentName = basename(entry.path).replace(/\.(um|olook|mmd|mermaid)$/i, '')
    const newName = await vscode.window.showInputBox({
        prompt: '输入新的导图名称',
        value: currentName,
        validateInput: val => {
            const trimmed = val.trim()
            if (!trimmed) return '导图名称不能为空'
            if (/[/\\:\0]/.test(trimmed)) return '名称包含非法字符'
            return undefined
        },
    })
    if (!newName || !newName.trim() || newName.trim() === currentName) return undefined
    if (before && !await before(entry.path)) return undefined
    return renameMapRemote(entry.path, newName.trim())
}

export async function duplicateMapDialog(entry: { path?: string } | undefined): Promise<string | undefined> {
    if (!entry?.path) return undefined
    return duplicateMap(entry.path)
}

export async function convertFolderToMapDialog(entry: { path?: string; kind?: string } | undefined): Promise<string | undefined> {
    if (!entry?.path) return undefined
    const { convertFolderToMap } = await import('./volFs')
    const res = await convertFolderToMap(entry.path)
    return res.file
}

// ---------- Quick Open ----------

export interface MapSearchItem {
    name: string
    path: string
    mtimeMs: number
}

/** 检索 Vault 内全部导图（服务端 list 无 mtime → 以名称序返回） */
export async function searchAllMaps(): Promise<MapSearchItem[]> {
    const files = await listMaps()
    return files.map(file => ({ name: basename(file), path: file, mtimeMs: 0 }))
}

/** Quick Open 模糊匹配：名称/相对路径子串包含，或名称内大小写不敏感子序列匹配 */
export function fuzzyMatchMap(query: string, cand: { name: string; path: string }): boolean {
    const q = query.trim().toLowerCase()
    if (!q) return true
    const name = cand.name.replace(/\.(um|olook|mmd)$/, '').toLowerCase()
    if (name.includes(q)) return true
    if (cand.path.toLowerCase().includes(q)) return true
    let i = 0
    for (const ch of name) {
        if (i < q.length && ch === q[i]) i++
    }
    return i === q.length
}

/** Quick Open：模糊搜索 Vault 内全部导图，回车打开选中项 */
export async function quickOpenMapDialog(): Promise<void> {
    let maps: MapSearchItem[]
    try {
        maps = await searchAllMaps()
    } catch (err) {
        void vscode.window.showErrorMessage(`无法连接服务端：${gatewayErrorMessage(err)}`)
        return
    }
    if (maps.length === 0) {
        void vscode.window.showInformationMessage('当前 Vault 中尚未发现任何导图文件')
        return
    }
    const items = maps.map(m => {
        const dir = dirname(m.path)
        // 与物理文件名 100% 映射：仅去扩展名，不做 hash 后缀截断
        const cleanName = m.name.replace(/\.(um|olook|mmd)$/, '')
        return { label: cleanName, description: dir, detail: m.path, path: m.path }
    })
    const picked = await vscode.window.showQuickPick(items, {
        placeHolder: '模糊搜索导图名称或路径，回车打开',
        matchOnDescription: true,
        matchOnDetail: true,
    })
    if (!picked) return
    void vscode.commands.executeCommand('unimap.openMap', picked.path)
}

// ---------- Find Map（递归全量检索：.um / .olook / .mmd，支持拼音筛选） ----------

/** 递归遍历深度与目录数护栏（防病态巨型目录树拖垮 QuickPick） */
const FIND_MAP_MAX_DEPTH = 16
const FIND_MAP_MAX_DIRS = 5000

/**
 * 递归拉取 Vault 内全部 `.um` / `.olook` / `.mmd` 文件（含 mtime）。
 * 服务端 vault.list 只覆盖 .um/.olook，故经 vault.listEntries 客户端逐层下钻，
 * 保证 `Tools/software/Union/Union 架构.mmd` 这类深层 Mermaid 文件同样可检索。
 */
export async function searchAllVaultFiles(): Promise<MapSearchItem[]> {
    const { gatewayClient } = await import('./gateway')
    const client = gatewayClient()
    const results: MapSearchItem[] = []
    const seen = new Set<string>()
    let dirsVisited = 0

    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > FIND_MAP_MAX_DEPTH || dirsVisited > FIND_MAP_MAX_DIRS || seen.has(dir)) return
        seen.add(dir)
        dirsVisited += 1
        const entries = await client.vault.listEntries({ dir })
        for (const entry of entries) {
            if (entry.kind === 'folder') {
                await walk(entry.path, depth + 1)
            } else if (/\.(um|olook|mmd|mermaid)$/i.test(entry.name)) {
                results.push({ name: entry.name, path: entry.path, mtimeMs: entry.mtimeMs })
            }
        }
    }

    await walk('', 0)
    results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
    return results
}

/** 常用汉字 → 无声调拼音速查表（文件名检索用；未收录字符回退原字符参与匹配） */
const PINYIN_TABLE: Readonly<Record<string, string>> = {
    架: 'jia', 构: 'gou', 系: 'xi', 统: 'tong',
    项: 'xiang', 目: 'mu', 工: 'gong', 程: 'cheng',
    计: 'ji', 划: 'hua', 任: 'ren', 务: 'wu',
    文: 'wen', 档: 'dang', 资: 'zi', 料: 'liao',
    库: 'ku', 知: 'zhi', 识: 'shi', 笔: 'bi',
    记: 'ji', 思: 'si', 维: 'wei', 导: 'dao',
    图: 'tu', 数: 'shu', 据: 'ju', 流: 'liu',
    用: 'yong', 户: 'hu', 界: 'jie', 面: 'mian',
    服: 'fu', 端: 'duan', 客: 'ke', 测: 'ce',
    试: 'shi', 开: 'kai', 发: 'fa', 部: 'bu',
    署: 'shu', 运: 'yun', 配: 'pei', 置: 'zhi',
    环: 'huan', 境: 'jing', 变: 'bian', 量: 'liang',
    函: 'han', 接: 'jie', 口: 'kou', 类: 'lei',
    型: 'xing', 模: 'mo', 块: 'kuai', 组: 'zu',
    件: 'jian', 状: 'zhuang', 态: 'tai', 视: 'shi',
    控: 'kong', 制: 'zhi', 器: 'qi', 换: 'huan',
    缓: 'huan', 存: 'cun', 消: 'xiao', 息: 'xi',
    队: 'dui', 列: 'lie', 网: 'wang', 络: 'luo',
    协: 'xie', 议: 'yi', 安: 'an', 全: 'quan',
    认: 'ren', 证: 'zheng', 授: 'shou', 权: 'quan',
    角: 'jiao', 色: 'se', 织: 'zhi', 门: 'men',
    人: 'ren', 员: 'yuan', 管: 'guan', 理: 'li',
    平: 'ping', 台: 'tai', 板: 'ban', 具: 'ju',
    软: 'ruan', 硬: 'ying', 版: 'ban', 本: 'ben',
    布: 'bu', 迭: 'die', 代: 'dai', 需: 'xu',
    求: 'qiu', 分: 'fen', 析: 'xi', 设: 'she',
    实: 'shi', 现: 'xian', 审: 'shen', 查: 'cha',
    生: 'sheng', 产: 'chan', 报: 'bao', 告: 'gao',
    总: 'zong', 结: 'jie', 会: 'hui', 纪: 'ji',
    要: 'yao', 指: 'zhi', 南: 'nan', 手: 'shou',
    册: 'ce', 说: 'shuo', 明: 'ming', 教: 'jiao',
    参: 'can', 考: 'kao', 词: 'ci', 典: 'dian',
    索: 'suo', 引: 'yin', 录: 'lu', 节: 'jie',
    点: 'dian', 支: 'zhi', 叶: 'ye', 根: 'gen',
    链: 'lian', 标: 'biao', 签: 'qian', 归: 'gui',
    备: 'bei', 份: 'fen', 恢: 'hui', 复: 'fu',
    迁: 'qian', 移: 'yi', 同: 'tong', 步: 'bu',
    更: 'geng', 新: 'xin', 删: 'shan', 除: 'chu',
    建: 'jian', 编: 'bian', 辑: 'ji', 修: 'xiu',
    改: 'gai', 保: 'bao', 撤: 'che', 销: 'xiao',
    重: 'chong', 出: 'chu', 入: 'ru', 转: 'zhuan',
    成: 'cheng', 自: 'zi', 动: 'dong', 完: 'wan',
    进: 'jin', 行: 'xing', 等: 'deng', 待: 'dai',
    暂: 'zan', 停: 'ting', 继: 'ji', 续: 'xu',
    始: 'shi', 束: 'shu', 上: 'shang', 下: 'xia',
    左: 'zuo', 右: 'you', 前: 'qian', 后: 'hou',
    中: 'zhong', 间: 'jian', 内: 'nei', 外: 'wai',
    高: 'gao', 低: 'di', 大: 'da', 小: 'xiao',
    长: 'chang', 短: 'duan', 快: 'kuai', 慢: 'man',
    旧: 'jiu', 好: 'hao', 坏: 'huai', 优: 'you',
    劣: 'lie', 败: 'bai', 得: 'de', 失: 'shi',
    收: 'shou', 利: 'li', 润: 'run', 价: 'jia',
    值: 'zhi', 格: 'ge', 市: 'shi', 场: 'chang',
    商: 'shang', 品: 'pin', 业: 'ye', 营: 'ying',
    推: 'tui', 广: 'guang', 增: 'zeng', 风: 'feng',
    险: 'xian', 问: 'wen', 题: 'ti', 解: 'jie',
    决: 'jue', 方: 'fang', 案: 'an', 策: 'ce',
    质: 'zhi', 效: 'xiao', 率: 'lv', 性: 'xing',
    能: 'neng', 稳: 'wen', 定: 'ding', 靠: 'kao',
    隐: 'yin', 私: 'si', 加: 'jia', 密: 'mi',
    压: 'ya', 缩: 'suo', 渲: 'xuan', 染: 'ran',
    绘: 'hui', 表: 'biao', 示: 'shi', 意: 'yi',
    拓: 'tuo', 扑: 'pu', 层: 'ceng', 次: 'ci',
    粒: 'li', 度: 'du', 向: 'xiang', 趋: 'qu',
    势: 'shi', 周: 'zhou', 期: 'qi', 频: 'pin',
    容: 'rong', 负: 'fu', 载: 'zai', 均: 'jun',
    衡: 'heng', 调: 'tiao', 先: 'xian', 顺: 'shun',
    序: 'xu', 号: 'hao', 名: 'ming', 称: 'cheng',
    描: 'miao', 述: 'shu', 正: 'zheng', 摘: 'zhai',
    键: 'jian', 注: 'zhu', 释: 'shi', 片: 'pian',
    音: 'yin', 语: 'yu', 言: 'yan', 英: 'ying',
    字: 'zi', 母: 'mu', 符: 'fu', 日: 'ri',
    时: 'shi', 年: 'nian', 月: 'yue', 天: 'tian',
    秒: 'miao', 今: 'jin', 昨: 'zuo', 早: 'zao',
    晚: 'wan', 春: 'chun', 夏: 'xia', 秋: 'qiu',
    冬: 'dong', 习: 'xi', 练: 'lian', 作: 'zuo',
    绩: 'ji', 学: 'xue', 课: 'ke', 培: 'pei',
    训: 'xun', 阅: 'yue', 读: 'du', 写: 'xie',
    翻: 'fan', 译: 'yi', 校: 'jiao', 对: 'dui',
    批: 'pi', 准: 'zhun', 拒: 'ju', 绝: 'jue',
    办: 'ban', 清: 'qing', 单: 'dan', 事: 'shi',
    活: 'huo', 志: 'zhi', 历: 'li', 史: 'shi',
    轨: 'gui', 迹: 'ji', 路: 'lu', 径: 'jing',
    通: 'tong', 道: 'dao', 源: 'yuan', 头: 'tou',
    终: 'zhong', 起: 'qi', 连: 'lian', 断: 'duan',
    闭: 'bi', 合: 'he', 异: 'yi', 并: 'bing',
    拆: 'chai', 排: 'pai', 筛: 'shai', 选: 'xuan',
    搜: 'sou', 询: 'xun', 位: 'wei', 跳: 'tiao',
    滚: 'gun', 击: 'ji', 按: 'an', 盘: 'pan',
    鼠: 'shu', 幕: 'mu', 窗: 'chuang', 页: 'ye',
    菜: 'cai', 钮: 'niu', 输: 'shu', 打: 'da',
    印: 'yin', 预: 'yu', 览: 'lan', 传: 'chuan',
    享: 'xiang', 评: 'ping', 论: 'lun', 回: 'hui',
    赞: 'zan', 藏: 'cang', 关: 'guan', 订: 'ding',
    送: 'song', 提: 'ti', 醒: 'xing', 警: 'jing',
    错: 'cuo', 误: 'wu', 常: 'chang', 功: 'gong',
    取: 'qu', 确: 'que', 交: 'jiao', 锁: 'suo',
    钥: 'yao', 码: 'ma', 账: 'zhang', 登: 'deng',
    退: 'tui', 个: 'ge', 像: 'xiang', 昵: 'ni',
    偏: 'pian', 主: 'zhu', 暗: 'an', 亮: 'liang',
    体: 'ti', 边: 'bian', 框: 'kuang', 背: 'bei',
    景: 'jing', 透: 'tou', 阴: 'yin', 影: 'ying',
    圆: 'yuan', 画: 'hua', 过: 'guo', 渡: 'du',
    局: 'ju', 宽: 'kuan', 距: 'ju', 齐: 'qi',
    居: 'ju', 顶: 'ding', 底: 'di', 伸: 'shen',
    固: 'gu', 相: 'xiang', 浮: 'fu', 溢: 'yi',
    盒: 'he', 联: 'lian', 盟: 'meng', 智: 'zhi',
    擎: 'qing', 星: 'xing', 球: 'qiu', 宇: 'yu',
    宙: 'zhou', 空: 'kong', 汇: 'hui', 聚: 'ju',
    线: 'xian', 箱: 'xiang', 云: 'yun', 缘: 'yuan',
    侧: 'ce', 核: 'he', 心: 'xin', 岛: 'dao',
    半: 'ban', 旗: 'qi', 舰: 'jian', 秘: 'mi',
    帮: 'bang', 助: 'zhu', 枢: 'shu', 焦: 'jiao',
    区: 'qu', 域: 'yu', 池: 'chi', 塘: 'tang',
    深: 'shen', 规: 'gui', 则: 'ze', 集: 'ji',
    散: 'san', 演: 'yan', 绎: 'yi', 采: 'cai',
    撷: 'xie', 坛: 'tan', 讨: 'tao', 研: 'yan',
    究: 'jiu', 探: 'tan', 验: 'yan', 剧: 'ju',
    故: 'gu', 稿: 'gao', 草: 'cao', 灵: 'ling',
    感: 'gan', 想: 'xiang', 子: 'zi', 街: 'jie',
    巷: 'xiang', 桥: 'qiao', 塔: 'ta', 楼: 'lou',
    房: 'fang', 屋: 'wu', 院: 'yuan', 园: 'yuan',
    馆: 'guan', 店: 'dian', 铺: 'pu', 厂: 'chang',
    职: 'zhi', 薪: 'xin', 酬: 'chou', 估: 'gu',
}

/**
 * 名称 → 拼音检索键（全拼 + 首字母，如「架构」→ `jiagou jg`）。
 * 非中文文件名返回空串（原生 label/description 匹配已足够）。
 */
export function pinyinSearchKey(name: string): string {
    let full = ''
    let initials = ''
    let hasCjk = false
    for (const ch of name) {
        const py = PINYIN_TABLE[ch]
        if (py) {
            hasCjk = true
            full += py
            initials += py.charAt(0)
        } else if (/[a-z0-9]/i.test(ch)) {
            const lower = ch.toLowerCase()
            full += lower
            initials += lower
        } else {
            full += ch
            initials += ch
        }
    }
    return hasCjk ? `${full} ${initials}` : ''
}

/** Find Map：递归检索 Vault 全部 .um/.olook/.mmd 文件，拼音/英文模糊筛选，回车直接打开 */
export async function findMapDialog(): Promise<void> {
    let files: MapSearchItem[]
    try {
        files = await searchAllVaultFiles()
    } catch (err) {
        void vscode.window.showErrorMessage(`无法连接服务端：${gatewayErrorMessage(err)}`)
        return
    }
    if (files.length === 0) {
        void vscode.window.showInformationMessage('当前 Vault 中尚未发现任何导图 / Mermaid 文件')
        return
    }
    const items = files.map(m => {
        const cleanName = m.name.replace(/\.(um|olook|mmd)$/, '')
        const pinyin = pinyinSearchKey(cleanName)
        const when = relativeTime(m.mtimeMs)
        return {
            label: cleanName,
            description: dirname(m.path) || '/',
            detail: [when, pinyin, m.path].filter(Boolean).join(' · '),
            path: m.path,
        }
    })
    const picked = await vscode.window.showQuickPick(items, {
        placeHolder: '模糊搜索名称 / 路径 / 拼音（含 .mmd Mermaid 文件），回车打开',
        matchOnDescription: true,
        matchOnDetail: true,
    })
    if (!picked) return
    void vscode.commands.executeCommand('unimap.openMap', picked.path)
}

function relativeTime(ms: number): string {
    if (!ms) return ''
    const diff = Date.now() - ms
    if (diff < 60_000) return '刚刚'
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
    if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
    return new Date(ms).toLocaleDateString()
}
