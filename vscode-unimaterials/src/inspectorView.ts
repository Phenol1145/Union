import * as crypto from 'crypto'
import * as fs from 'fs/promises'
import * as vscode from 'vscode'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import { InspectorHub, type InspectorState } from './inspectorHub'
import { buildInspectorHtml } from './inspectorHtml'
import {
    getStorageEntryMeta,
    listStorageMetaKeys,
    parsePhysicalId,
    upsertStorageEntryMeta,
    type StorageEntryMeta,
    type StorageEntryRecord,
    type StoragePropertyValue,
} from './materialsHelpers'
import {
    locateEntryInWorkbench,
    openMaterialInUniPapers,
    openSpaceFileInEditor,
    resolveEntryAbsPath,
    revealSpaceEntryInOs,
} from './workbenchPanel'

/**
 * UniStorage 底部面板视图提供器（unistorage.bottomInspector）
 *
 * - 严格先注册 onDidReceiveMessage，再设置 webview.html
 * - 订阅 InspectorHub，实时同步工作台与侧边栏选中的文件/文件夹快照
 * - 负责属性/注释保存（storage.meta.upsert），保存后通知工作台刷新逻辑视图
 */
export class InspectorViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly viewId = 'unistorage.bottomInspector'

    private view: vscode.WebviewView | undefined
    private readonly disposables: vscode.Disposable[] = []

    constructor() {
        const hub = InspectorHub.getInstance()
        const sub = hub.onDidChangeState((state) => {
            this.postState(state)
        })
        this.disposables.push(new vscode.Disposable(() => sub.dispose()))
    }

    public resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView
        webviewView.webview.options = {
            enableScripts: true,
        }

        // 严格要求：onDidReceiveMessage 先于 webview.html 赋值
        const msgSub = webviewView.webview.onDidReceiveMessage((rawMsg: unknown) => {
            void this.handleMessage(rawMsg)
        })
        this.disposables.push(msgSub)

        webviewView.onDidDispose(() => {
            if (this.view === webviewView) {
                this.view = undefined
            }
        })

        const nonce = crypto.randomBytes(16).toString('hex')
        webviewView.webview.html = buildInspectorHtml(nonce)
    }

    private async handleMessage(rawMsg: unknown): Promise<void> {
        if (!rawMsg || typeof rawMsg !== 'object') return
        const msg = rawMsg as Record<string, unknown>
        const hub = InspectorHub.getInstance()
        const client = gatewayClient()

        try {
            switch (msg.type) {
                case 'ready': {
                    const cur = hub.getState()
                    if (cur.entry) {
                        const [meta, keys] = await Promise.all([
                            getStorageEntryMeta(client, cur.entry.physicalId),
                            listStorageMetaKeys(client),
                        ])
                        if (meta) {
                            hub.updateMeta(meta, keys)
                        } else if (keys.length > 0) {
                            hub.setMetaKeys(keys)
                        }
                    } else {
                        const keys = await listStorageMetaKeys(client)
                        if (keys.length > 0) hub.setMetaKeys(keys)
                    }
                    this.postState(hub.getState())
                    break
                }
                case 'copyPhysicalId': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) break
                    await vscode.env.clipboard.writeText(physicalId)
                    void vscode.window.setStatusBarMessage(`已复制唯一标识: ${physicalId}`, 2500)
                    break
                }
                case 'openEntry': {
                    const entry = (msg.entry && typeof msg.entry === 'object'
                        ? msg.entry
                        : hub.getState().entry) as Partial<StorageEntryRecord> | null
                    if (!entry) break
                    const parsed = entry.physicalId ? parsePhysicalId(entry.physicalId) : null
                    const space = entry.space || parsed?.space
                    const relPath = entry.relPath || parsed?.relPath || ''
                    if (space === 'workspace' && relPath) {
                        if (!parsed?.mountId && (entry.kind === 'map' || /\.(um|olook)$/i.test(relPath))) {
                            const cmds = await vscode.commands.getCommands(true)
                            if (cmds.includes('unimap.openMap')) {
                                await vscode.commands.executeCommand('unimap.openMap', relPath)
                                break
                            }
                        }
                        await openSpaceFileInEditor('workspace', relPath, entry.physicalId)
                    } else if (space === 'product' && relPath) {
                        await openSpaceFileInEditor('product', relPath, entry.physicalId)
                    } else if (space === 'materials') {
                        if (
                            entry.materialId &&
                            (entry.ext === '.pdf' || entry.materialType === 'paper' || entry.materialType === 'pdf')
                        ) {
                            await openMaterialInUniPapers(entry.materialId)
                            break
                        }
                        const absPath = relPath
                            ? await resolveEntryAbsPath('materials', relPath, entry.physicalId)
                            : null
                        if (absPath) {
                            try {
                                const st = await fs.stat(absPath)
                                if (st.isFile()) {
                                    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath))
                                    break
                                }
                            } catch {
                                // fallback below
                            }
                        }
                        if (entry.materialId) {
                            await openMaterialInUniPapers(entry.materialId)
                        }
                    }
                    break
                }
                case 'locatePhysical': {
                    const entry = (msg.entry && typeof msg.entry === 'object'
                        ? msg.entry
                        : hub.getState().entry) as Partial<StorageEntryRecord> | null
                    if (!entry) break
                    await locateEntryInWorkbench({
                        physicalId: entry.physicalId,
                        space: entry.space,
                        relPath: entry.relPath,
                        materialId: entry.materialId,
                    })
                    break
                }
                case 'revealInOs': {
                    const currentEntry = hub.getState().entry
                    const space =
                        msg.space === 'materials' || msg.space === 'workspace' || msg.space === 'product'
                            ? msg.space
                            : currentEntry?.space
                    const relPath =
                        typeof msg.relPath === 'string' && msg.relPath.trim()
                            ? msg.relPath.trim()
                            : currentEntry?.relPath || ''
                    const physicalId =
                        typeof msg.physicalId === 'string' && msg.physicalId.trim()
                            ? msg.physicalId.trim()
                            : currentEntry?.physicalId
                    if (space && (relPath || physicalId)) {
                        await revealSpaceEntryInOs(space, relPath, physicalId)
                    }
                    break
                }
                case 'metaUpsert': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) break
                    hub.setSaving(true, null)
                    const parsed = parsePhysicalId(physicalId)
                    const cleanProps: Record<string, StoragePropertyValue> = {}
                    if (msg.properties && typeof msg.properties === 'object' && !Array.isArray(msg.properties)) {
                        for (const [k, v] of Object.entries(msg.properties as Record<string, unknown>)) {
                            const ck = k.trim()
                            if (!ck) continue
                            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                                cleanProps[ck] = v
                            } else if (Array.isArray(v)) {
                                cleanProps[ck] = v.map((x) => String(x)).filter(Boolean)
                            }
                        }
                    }
                    const payload = {
                        physicalId,
                        entryKind: typeof msg.entryKind === 'string' ? msg.entryKind : 'file',
                        note: typeof msg.note === 'string' ? msg.note : undefined,
                        tags: Array.isArray(msg.tags)
                            ? (msg.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean)
                            : undefined,
                        rating: typeof msg.rating === 'number' && Number.isFinite(msg.rating) ? msg.rating : undefined,
                        status: typeof msg.status === 'string' && msg.status.trim() ? msg.status.trim() : undefined,
                        properties: cleanProps,
                    }
                    let saved: StorageEntryMeta
                    try {
                        saved = await upsertStorageEntryMeta(client, payload)
                    } catch {
                        saved = {
                            physicalId,
                            space: parsed?.space ?? 'workspace',
                            relPath: parsed?.relPath ?? '',
                            entryKind: payload.entryKind,
                            note: payload.note,
                            tags: payload.tags,
                            rating: payload.rating,
                            status: payload.status,
                            properties: cleanProps,
                            updatedAt: Date.now(),
                        }
                    }
                    const remoteKeys = await listStorageMetaKeys(client)
                    hub.updateMeta(saved, remoteKeys)
                    hub.notifyMetaSaved(saved)
                    break
                }
            }
        } catch (err) {
            hub.setSaving(false, gatewayErrorMessage(err))
        }
    }

    private postState(state: InspectorState): void {
        if (!this.view) return
        void this.view.webview.postMessage({
            type: 'state',
            state,
        })
    }

    public dispose(): void {
        for (const d of this.disposables) d.dispose()
        this.disposables.length = 0
    }
}
