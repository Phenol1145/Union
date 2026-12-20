import * as vscode from 'vscode'
import { CLIENT_ID, onGatewayEvent } from './gateway'

// The canvas checks its live draft before and after reading a new version.
// The host has only a delayed snapshot, especially while the user is typing.
export interface WatchView {
    mode: 'panel' | 'editor'
    /** editor 模式锁定的 vault 相对路径；其他模式为 null */
    file: string | null
    postCommand(action: string, payload?: unknown): void
    label: string
}

export interface RemoteWatcherDeps {
    /** 外部变更统一触发的刷新回调（导图树） */
    onVaultMutated?(detail: { kind: 'map' | 'folder' }): void
    /** `.umt` 节点类型配置或 UniDit 类型目录远端变更回调（热重载画布 typeCatalog） */
    onUmtMutated?(): void
}

interface PendingEvent {
    ns: string
    method: string
    file?: string
}

const TREE_DEBOUNCE_MS = 250

export class RemoteVaultWatcher implements vscode.Disposable {
    private readonly views = new Set<WatchView>()
    private treeTimer: ReturnType<typeof setTimeout> | null = null
    private datasetTimer: ReturnType<typeof setTimeout> | null = null
    private umtTimer: ReturnType<typeof setTimeout> | null = null
    private disposed = false
    private subscription: vscode.Disposable | null = null

    constructor(private readonly deps: RemoteWatcherDeps) {}

    /** 开始订阅网关事件（activate 时调用一次） */
    start(): void {
        if (this.subscription) return
        this.subscription = onGatewayEvent(ev => {
            if (this.disposed) return
            // 其他客户端切换了服务端 Vault：提示并全量刷新导图树与节点类型配置
            if (ev.type === 'vault-switched') {
                if (ev.client === CLIENT_ID) return // 自写回声：由 switchVaultDialog 自行刷新
                void vscode.window.showInformationMessage(
                    `UniEngine Server 已被其他客户端切换到 Vault「${ev.payload.name ?? ev.payload.root ?? ''}」，列表已刷新。`,
                )
                this.scheduleTreeRefresh('map')
                this.scheduleDatasetRefresh()
                this.scheduleUmtRefresh()
                return
            }
            if (ev.type !== 'rpc' || !ev.ok) return
            if (ev.client === CLIENT_ID) return // 自写回声：由操作路径自行刷新
            if (ev.ns === 'dataset') {
                if (/save|delete|syncZotero|rebuildVaultIndex|VirtualFolder/i.test(ev.method)) {
                    this.scheduleDatasetRefresh()
                }
                return
            }
            if (ev.ns === 'unidit') {
                if (/umt|types\.(project|extract|save|delete|update)/i.test(ev.method)) {
                    this.scheduleUmtRefresh()
                }
                return
            }
            if (ev.ns !== 'vault') return
            const lowerMethod = typeof ev.method === 'string' ? ev.method.toLowerCase() : ''
            if (
                !lowerMethod ||
                lowerMethod === 'info' ||
                lowerMethod === 'health' ||
                lowerMethod === 'status' ||
                lowerMethod === 'list' ||
                lowerMethod === 'listvaults' ||
                lowerMethod === 'read' ||
                lowerMethod === 'readtext' ||
                lowerMethod === 'stat' ||
                lowerMethod === 'get' ||
                lowerMethod === 'search' ||
                lowerMethod === 'query'
            ) {
                return
            }
            const file = ev.detail?.file ?? ev.detail?.path
            if (typeof file === 'string' && /\.umt$/i.test(file)) {
                this.scheduleUmtRefresh()
                return
            }
            this.route({
                ns: ev.ns,
                method: ev.method,
                file,
            })
        })
    }

    private route(ev: PendingEvent): void {
        // 树刷新（所有 vault 变更）
        this.scheduleTreeRefresh(/folder|renameEntry|move/.test(ev.method) ? 'folder' : 'map')

        if (!ev.file) return
        // 重命名/移动/删除：绑定旧路径的编辑器已失效 → 提示重开；写入：按文件分流
        if (/rename|move|delete|deleteFolder|splitToFolder|folderToMap/.test(ev.method)) {
            for (const view of this.views) {
                if (view.mode === 'editor' && view.file && (view.file === ev.file || view.file.startsWith(`${ev.file}/`))) {
                    void vscode.window.showInformationMessage(
                        `UniMap：「${view.label}」已被其他客户端重命名或删除，请从侧边栏重新打开。`,
                    )
                    view.postCommand('external-reload', { file: view.file, kind: 'deleted' })
                }
            }
            return
        }

        if (ev.method !== 'write' && ev.method !== 'writeConflictCopy') return
        const file = ev.file
        for (const view of this.views) {
            if (view.mode === 'editor' && view.file === file) {
                view.postCommand('external-reload', { file, kind: 'changed' })
            }
        }
    }

    private scheduleTreeRefresh(kind: 'map' | 'folder'): void {
        if (this.treeTimer) clearTimeout(this.treeTimer)
        this.treeTimer = setTimeout(() => {
            this.treeTimer = null
            this.deps.onVaultMutated?.({ kind })
        }, TREE_DEBOUNCE_MS)
    }

    private scheduleDatasetRefresh(): void {
        if (this.datasetTimer) clearTimeout(this.datasetTimer)
        this.datasetTimer = setTimeout(() => {
            this.datasetTimer = null
            for (const view of this.views) {
                view.postCommand('datasets-changed')
            }
        }, TREE_DEBOUNCE_MS)
    }

    private scheduleUmtRefresh(): void {
        if (this.umtTimer) clearTimeout(this.umtTimer)
        this.umtTimer = setTimeout(() => {
            this.umtTimer = null
            this.deps.onUmtMutated?.()
        }, TREE_DEBOUNCE_MS)
    }

    addView(view: WatchView): vscode.Disposable {
        this.views.add(view)
        return new vscode.Disposable(() => this.views.delete(view))
    }

    dispose(): void {
        this.disposed = true
        this.subscription?.dispose()
        this.subscription = null
        if (this.treeTimer) clearTimeout(this.treeTimer)
        if (this.datasetTimer) clearTimeout(this.datasetTimer)
        if (this.umtTimer) clearTimeout(this.umtTimer)
        this.views.clear()
    }
}
