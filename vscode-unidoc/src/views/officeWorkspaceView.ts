/**
 * UniOffice 侧边栏工作台视图（unidoc.officeWorkspace）
 *
 * 三大根分区：后端引擎状态（LibreOffice / UniDataEngine 探活）、快捷新建与操作、
 * 文档库文件（工作区 + Vault 扫描，点击直达 officeViewer / unidoc.editor）。
 * 文件增删改（FileSystemWatcher 防抖）与后端相关配置变更时自动刷新。
 */
import * as vscode from 'vscode'
import { VaultManager } from '../core/vaultWatcher'
import { libreOfficeBackendMode, officeHealth, resetGatewayClient } from '../office/datasetBridge'
import {
    OfficeBackendStatusState,
    OfficeFileCategory,
    OfficeFileEntry,
    dedupeScanRoots,
    formatBackendStatus,
    groupOfficeFilesByCategory,
    scanOfficeFiles
} from './officeWorkspaceModel'

const OFFICE_WATCH_GLOB = '**/*.{docx,doc,odt,rtf,xlsx,xls,ods,csv,pptx,ppt,odp,udoc,unidoc}'
const REFRESH_DEBOUNCE_MS = 400
const MAX_SCAN_DEPTH = 8
const MAX_SCAN_FILES = 500

export type OfficeWorkspaceItemKind =
    | 'section-backend'
    | 'section-actions'
    | 'section-files'
    | 'backend-status'
    | 'action'
    | 'file-category'
    | 'file'
    | 'hint'

/** 工作台树节点：file 节点携带 filePath（供右键「格式转换」直接定位文件） */
export class OfficeWorkspaceItem extends vscode.TreeItem {
    constructor(
        label: string,
        public readonly kind: OfficeWorkspaceItemKind,
        collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
        public readonly filePath?: string,
        public readonly category?: OfficeFileCategory
    ) {
        super(label, collapsibleState)
    }
}

const CATEGORY_ICON: Record<OfficeFileCategory, string> = {
    document: 'book',
    spreadsheet: 'table',
    presentation: 'preview',
    native: 'note'
}

interface QuickActionSpec {
    label: string
    iconId: string
    command: string
    description?: string
}

const QUICK_ACTIONS: readonly QuickActionSpec[] = [
    { label: '新建 Word', iconId: 'file', command: 'unidoc.newWord', description: '新建 Word 文档 (.docx)' },
    { label: '新建表格', iconId: 'table', command: 'unidoc.newSheet', description: '新建电子表格 (.xlsx / .csv)' },
    { label: '新建演示文稿', iconId: 'preview', command: 'unidoc.newPresentation', description: '新建演示文稿 (.pptx)' },
    { label: '新建长文', iconId: 'new-file', command: 'unidoc.newDocument', description: '新建结构化长文 (.udoc)' },
    { label: '格式转换', iconId: 'export', command: 'unidoc.convertWithLibreOffice', description: '格式转换 (LibreOffice)' }
]

export class OfficeWorkspaceViewProvider implements vscode.TreeDataProvider<OfficeWorkspaceItem>, vscode.Disposable {
    public static readonly viewId = 'unidoc.officeWorkspace'

    private readonly _onDidChangeTreeData = new vscode.EventEmitter<OfficeWorkspaceItem | undefined | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private readonly disposables: vscode.Disposable[] = []
    private refreshTimer: NodeJS.Timeout | undefined

    private backendState: OfficeBackendStatusState = { kind: 'pending', mode: 'auto' }
    private fileEntries: OfficeFileEntry[] = []
    private scanTruncated = false

    constructor() {
        const watcher = vscode.workspace.createFileSystemWatcher(OFFICE_WATCH_GLOB)
        this.disposables.push(
            watcher,
            watcher.onDidCreate(() => this.scheduleRefresh()),
            watcher.onDidChange(() => this.scheduleRefresh()),
            watcher.onDidDelete(() => this.scheduleRefresh()),
            vscode.workspace.onDidChangeConfiguration((e) => this.handleConfigChange(e)),
            this._onDidChangeTreeData
        )
        this.refreshWithBackend()
    }

    /** 重扫文件并刷新树（不重新探活后端） */
    public refresh(): void {
        this.rescanFiles()
        this._onDidChangeTreeData.fire()
    }

    /** 刷新工作台并重新探活 LibreOffice 后端状态 */
    public refreshWithBackend(): void {
        this.refresh()
        void this.probeBackend()
    }

    public dispose(): void {
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer)
            this.refreshTimer = undefined
        }
        for (const d of this.disposables) d.dispose()
        this.disposables.length = 0
    }

    public getTreeItem(element: OfficeWorkspaceItem): vscode.TreeItem {
        return element
    }

    public getChildren(element?: OfficeWorkspaceItem): Thenable<OfficeWorkspaceItem[]> {
        if (!element) return Promise.resolve(this.buildRootSections())
        switch (element.kind) {
            case 'section-backend':
                return Promise.resolve([this.buildBackendStatusItem()])
            case 'section-actions':
                return Promise.resolve(this.buildActionItems())
            case 'section-files':
                return Promise.resolve(this.buildFileSectionChildren())
            case 'file-category':
                return Promise.resolve(this.buildFileItems(element.category))
            default:
                return Promise.resolve([])
        }
    }

    // ---------- 数据刷新 ----------

    private computeRoots(): string[] {
        const roots: string[] = []
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            if (folder.uri.scheme === 'file') roots.push(folder.uri.fsPath)
        }
        roots.push(VaultManager.getInstance().resolveVaultRoot())
        return dedupeScanRoots(roots)
    }

    private rescanFiles(): void {
        const result = scanOfficeFiles(this.computeRoots(), {
            maxDepth: MAX_SCAN_DEPTH,
            maxFiles: MAX_SCAN_FILES
        })
        this.fileEntries = result.entries
        this.scanTruncated = result.truncated
    }

    private async probeBackend(): Promise<void> {
        const mode = libreOfficeBackendMode()
        if (mode === 'off') {
            this.backendState = { kind: 'off', mode }
            this._onDidChangeTreeData.fire()
            return
        }
        try {
            const health = await officeHealth()
            this.backendState = health.available
                ? {
                      kind: 'online',
                      mode,
                      version: health.version,
                      unoAvailable: health.unoAvailable,
                      binaryPath: health.binaryPath
                  }
                : { kind: 'no-soffice', mode }
        } catch (err) {
            this.backendState = {
                kind: 'offline',
                mode,
                reason: err instanceof Error ? err.message : String(err)
            }
        }
        this._onDidChangeTreeData.fire()
    }

    private scheduleRefresh(): void {
        if (this.refreshTimer) clearTimeout(this.refreshTimer)
        this.refreshTimer = setTimeout(() => {
            this.refreshTimer = undefined
            this.refresh()
        }, REFRESH_DEBOUNCE_MS)
    }

    private handleConfigChange(event: vscode.ConfigurationChangeEvent): void {
        if (event.affectsConfiguration('unidoc.serverUrl')) {
            resetGatewayClient()
            this.refreshWithBackend()
            return
        }
        if (
            event.affectsConfiguration('unidoc.libreofficeBackend') ||
            event.affectsConfiguration('unidoc.sofficePath')
        ) {
            this.refreshWithBackend()
            return
        }
        if (event.affectsConfiguration('unidoc.vaultPath')) {
            this.refresh()
        }
    }

    // ---------- 树构建 ----------

    private buildRootSections(): OfficeWorkspaceItem[] {
        const backend = new OfficeWorkspaceItem(
            '后端引擎状态 (LibreOffice / UniDataEngine)',
            'section-backend',
            vscode.TreeItemCollapsibleState.Expanded
        )
        backend.iconPath = new vscode.ThemeIcon('server')
        backend.contextValue = 'unidoc.officeSection'

        const actions = new OfficeWorkspaceItem('快捷新建与操作', 'section-actions', vscode.TreeItemCollapsibleState.Expanded)
        actions.iconPath = new vscode.ThemeIcon('zap')
        actions.contextValue = 'unidoc.officeSection'

        const files = new OfficeWorkspaceItem('文档库文件', 'section-files', vscode.TreeItemCollapsibleState.Expanded)
        files.iconPath = new vscode.ThemeIcon('file-directory')
        files.contextValue = 'unidoc.officeSection'
        files.description = this.fileEntries.length > 0 ? `${this.fileEntries.length}` : undefined
        files.tooltip = '扫描当前工作区与 Vault 根目录下的 Office / UniDoc 文件'

        return [backend, actions, files]
    }

    private buildBackendStatusItem(): OfficeWorkspaceItem {
        const view = formatBackendStatus(this.backendState)
        const item = new OfficeWorkspaceItem(view.label, 'backend-status')
        item.tooltip = `${view.detail}\n模式：${this.backendState.mode}`
        item.contextValue = 'unidoc.officeBackendStatus'
        item.command = { command: 'unidoc.checkOfficeBackend', title: '检查后端状态' }
        switch (view.tone) {
            case 'ok':
                item.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'))
                break
            case 'warn':
                item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'))
                break
            default:
                item.iconPath = new vscode.ThemeIcon('info', new vscode.ThemeColor('charts.blue'))
        }
        return item
    }

    private buildActionItems(): OfficeWorkspaceItem[] {
        return QUICK_ACTIONS.map((spec) => {
            const item = new OfficeWorkspaceItem(spec.label, 'action')
            item.iconPath = new vscode.ThemeIcon(spec.iconId)
            item.contextValue = 'unidoc.officeAction'
            item.tooltip = spec.description ?? spec.label
            item.command = { command: spec.command, title: spec.label }
            return item
        })
    }

    private buildFileSectionChildren(): OfficeWorkspaceItem[] {
        const groups = groupOfficeFilesByCategory(this.fileEntries)
        if (groups.length === 0) {
            const empty = new OfficeWorkspaceItem('未发现 Office / UniDoc 文件——可先在上方新建，或将文件放入工作区 / Vault', 'hint')
            empty.iconPath = new vscode.ThemeIcon('info')
            return [empty]
        }

        const items = groups.map((group) => {
            const item = new OfficeWorkspaceItem(
                group.label,
                'file-category',
                vscode.TreeItemCollapsibleState.Collapsed,
                undefined,
                group.category
            )
            item.iconPath = new vscode.ThemeIcon(CATEGORY_ICON[group.category])
            item.description = `(${group.files.length})`
            item.contextValue = 'unidoc.officeFileCategory'
            return item
        })

        if (this.scanTruncated) {
            const cap = new OfficeWorkspaceItem(`已达扫描上限（${MAX_SCAN_FILES}），仅显示部分文件`, 'hint')
            cap.iconPath = new vscode.ThemeIcon('ellipses')
            items.push(cap)
        }
        return items
    }

    private buildFileItems(category?: OfficeFileCategory): OfficeWorkspaceItem[] {
        const entries = category ? this.fileEntries.filter((e) => e.category === category) : this.fileEntries
        return entries.map((entry) => {
            const name = entry.relPath.split('/').pop() || entry.relPath
            const dir = entry.relPath.includes('/') ? entry.relPath.slice(0, entry.relPath.lastIndexOf('/')) : ''
            const item = new OfficeWorkspaceItem(
                name,
                'file',
                vscode.TreeItemCollapsibleState.None,
                entry.filePath,
                entry.category
            )
            item.description = dir || undefined
            item.tooltip = entry.filePath
            item.iconPath = new vscode.ThemeIcon(CATEGORY_ICON[entry.category])
            item.contextValue = 'unidoc.officeFile'
            item.command = { command: 'unidoc.openOfficeFile', title: '打开文件', arguments: [entry.filePath] }
            return item
        })
    }
}
