import { ref, shallowReactive } from 'vue'
import { loadWorkbenchDrafts, rememberWorkbenchItems, writeWorkbenchItem } from './workbenchWrites'
import Dexie, { type Table } from 'dexie'
import type { AnyDocument, CodeSlice, Dataset, GraphDataset, LiteratureExcerpt } from '@/types'
import { isMindMapDocument } from '@/types'
import { tripleVol } from './tripleVol'
import { gatewayBusinessSession, gatewayVol } from './gatewayVol'
import { editorChange, editorRevision, isVsCodeEnv, vscodeVol, vscodeHostMode, type VscodeDatasetCategory } from './vscodeVol'
import type { VolBackend } from './volBackend'
import { createDirtyTracker } from './dirtyTracker'
import { syncVaultReferences } from './vault'
import { syncMindMapName } from '@/utils/documentName'
import {
    CrossWindowRevisionCoordinator,
    OfflineDocumentMirror,
    OfflineMigrationError,
    OfflineMigrationManager,
    RevisionConflictError,
    type ConflictDraftRecord,
    type IndexedDbDataSnapshot,
    type LegacyFileInput,
    type MigrationConflictPolicy,
    type MigrationExecutionState,
    type MigrationPlan,
    type MigrationTargetAdapter,
    type PreMigrationBackup,
} from './offlineMigration'

export {
    CrossWindowRevisionCoordinator,
    OfflineDocumentMirror,
    OfflineMigrationError,
    OfflineMigrationManager,
    RevisionConflictError,
    type ConflictDraftRecord,
    type IndexedDbDataSnapshot,
    type LegacyFileInput,
    type MigrationConflictPolicy,
    type MigrationExecutionState,
    type MigrationPlan,
    type MigrationTargetAdapter,
    type PreMigrationBackup,
}

/**
 * OneLook 数据库（浏览器本地后端）
 */
class OneLookDB extends Dexie {
    documents!: Table<AnyDocument, string>
    datasets!: Table<Dataset, string>
    graphs!: Table<GraphDataset, string>
    codeSlices!: Table<CodeSlice, string>
    literature!: Table<LiteratureExcerpt, string>

    constructor(name = 'OneLookDB') {
        super(name)

        this.version(1).stores({
            documents: 'id, name, updatedAt',
        })

        // v2：应用级数据集（表视图的数据源，全局共享，不随文档走）
        this.version(2).stores({
            documents: 'id, name, updatedAt',
            datasets: 'id, name, updatedAt',
        })

        // v3：图数据集（粒子生命语义图谱）
        this.version(3).stores({
            documents: 'id, name, updatedAt',
            datasets: 'id, name, updatedAt',
            graphs: 'id, name, updatedAt',
        })

        // v4：代码仓切片 + 文献仓摘录（离线回退存储；Vault 激活时优先落 .unimap/datasets/）
        this.version(4).stores({
            documents: 'id, name, updatedAt',
            datasets: 'id, name, updatedAt',
            graphs: 'id, name, updatedAt',
            codeSlices: 'id, name, updatedAt',
            literature: 'id, name, updatedAt',
        })
    }
}

export let db = new OneLookDB()
let localWorkspace: string | undefined

// Bound once per page. Workspace changes open a fresh page so delayed store
// writes and cached Pinia instances can never be retargeted to a different DB.
export function bindLocalWorkspace(workspaceId: string): void {
    if (localWorkspace === workspaceId) return
    if (localWorkspace) throw new Error('请在新页面打开另一个工作区。')
    localWorkspace = workspaceId
    if (workspaceId !== 'ws-local-default') db = new OneLookDB(`OneLookDB:${encodeURIComponent(workspaceId)}`)
    loadWorkbenchDrafts(workspaceId)
}

export function isLocalWorkspace(): boolean {
    return localWorkspace !== undefined
}

/**
 * 卷后端激活探测：
 * 1. VSCode 扩展宿主（vscodeVol，VSCode Webview 优先，不破坏插件行为）
 * 2. UniEngine Gateway（gatewayVol，当 Gateway 已配置且 /health 在线时直连 Vault）
 * 3. triple host（tripleVol，宿主声明 org.star.vol 时以文件写入卷目录）
 * 4. 本地 IndexedDB（Dexie 离线兜底）。失败静默回落。
 */
let backendReady: Promise<void> | null = null
let activeVol: VolBackend | null = null

export const workbenchRevisionCoordinator = new CrossWindowRevisionCoordinator()
export const offlineDocumentMirror = new OfflineDocumentMirror()
export const offlineMigrationManager = new OfflineMigrationManager()

/** 待确认的离线/IndexedDB 迁移候选数（不静默写入，需用户显式触发） */
export const pendingOfflineMigrationCount = ref<number>(0)

function currentRevisionScope() {
    if (localWorkspace) return { instanceKey: 'local-offline', workspaceId: localWorkspace }
    const scope = gatewayBusinessSession.getScope()
    return {
        instanceKey: gatewayVol.active ? gatewayBusinessSession.getInstanceKey() : 'local-offline',
        workspaceId: scope.workspaceId,
    }
}

export interface DatasetVolAdapter {
    listDatasets<T = unknown>(category: VscodeDatasetCategory): Promise<T[]>
    saveDataset(category: VscodeDatasetCategory, id: string, data: unknown): Promise<unknown>
    deleteDataset(category: VscodeDatasetCategory, id: string): Promise<unknown>
}

/** 当前活跃的数据集远端后端（VSCode 宿主优先，其次 UniEngine Gateway） */
export function activeDatasetVol(): DatasetVolAdapter | null {
    if (localWorkspace) return null
    if (vscodeVol.active) return vscodeVol
    if (gatewayVol.active) return gatewayVol
    return null
}

/** 当前已解析的卷后端实例（尚未探测或处于离线 IndexedDB 模式时返回 null） */
export function getActiveVol(): VolBackend | null {
    return activeVol
}

/** 重置卷后端探测状态（Gateway 连接/切换/断开或单元测试重置用） */
export function resetVolBackend(): void {
    backendReady = null
    activeVol = null
}

/** 仅供单元测试重置跨窗口修订、离线镜像与迁移状态 */
export function _resetDbSessionStateForTest(): void {
    resetVolBackend()
    workbenchRevisionCoordinator.resetForTest()
    offlineDocumentMirror.resetForTest()
    pendingOfflineMigrationCount.value = 0
}

async function resolveVol(): Promise<VolBackend | null> {
    if (localWorkspace) return null
    if (!backendReady) {
        backendReady = (async () => {
            if (await vscodeVol.probe()) {
                activeVol = vscodeVol
            } else if (isVsCodeEnv()) {
                return
            } else if (await gatewayVol.probe()) {
                activeVol = gatewayVol
            } else if (await tripleVol.probe()) {
                activeVol = tripleVol
            }
            if (activeVol && vscodeHostMode.value !== 'editor' && vscodeHostMode.value !== 'dataset') {
                await detectPendingDexieMigrations(activeVol)
            }
        })()
    }
    await backendReady
    return activeVol
}

/** 仅检测待迁移的本地 IndexedDB 文档数量（不静默写入，原数据完整保留等待用户显式确认） */
async function detectPendingDexieMigrations(vol: VolBackend): Promise<number> {
    if (typeof indexedDB === 'undefined') {
        pendingOfflineMigrationCount.value = 0
        return 0
    }
    try {
        const local = await db.documents.toArray()
        if (local.length === 0) {
            pendingOfflineMigrationCount.value = 0
            return 0
        }
        const index = await vol.index()
        const pending = local.filter(doc => !index.byId.has(doc.id)).length
        pendingOfflineMigrationCount.value = pending
        return pending
    } catch {
        return 0
    }
}

export async function readIndexedDbSnapshot(): Promise<IndexedDbDataSnapshot> {
    if (typeof indexedDB === 'undefined') {
        return {
            documents: offlineDocumentMirror.listCachedDocuments().map(e => e.doc),
            datasets: [],
            graphs: [],
            codeSlices: [],
            literature: [],
        }
    }
    const [documents, datasets, graphs, codeSlices, literature] = await Promise.all([
        db.documents.toArray().catch(() => [] as AnyDocument[]),
        db.datasets.toArray().catch(() => [] as Dataset[]),
        db.graphs.toArray().catch(() => [] as GraphDataset[]),
        db.codeSlices.toArray().catch(() => [] as CodeSlice[]),
        db.literature.toArray().catch(() => [] as LiteratureExcerpt[]),
    ])
    return { documents, datasets, graphs, codeSlices, literature }
}

export async function restoreIndexedDbSnapshot(snapshot: IndexedDbDataSnapshot): Promise<void> {
    if (typeof indexedDB === 'undefined') {
        offlineDocumentMirror.resetForTest()
        for (const doc of snapshot.documents) {
            offlineDocumentMirror.cacheDocument(doc, 'local-offline')
        }
        return
    }
    await db.transaction('rw', [db.documents, db.datasets, db.graphs, db.codeSlices, db.literature], async () => {
        await db.documents.clear()
        await db.datasets.clear()
        await db.graphs.clear()
        await db.codeSlices.clear()
        await db.literature.clear()
        if (snapshot.documents.length) await db.documents.bulkPut(snapshot.documents)
        if (snapshot.datasets.length) await db.datasets.bulkPut(snapshot.datasets)
        if (snapshot.graphs.length) await db.graphs.bulkPut(snapshot.graphs)
        if (snapshot.codeSlices.length) await db.codeSlices.bulkPut(snapshot.codeSlices)
        if (snapshot.literature.length) await db.literature.bulkPut(snapshot.literature)
    })
}

export function createVolMigrationTarget(vol?: VolBackend | null): MigrationTargetAdapter {
    const resolvedVol = vol ?? activeVol
    if (!resolvedVol) {
        return {
            instanceKey: 'local-offline',
            async listDocuments() {
                if (typeof indexedDB === 'undefined') {
                    return offlineDocumentMirror.listCachedDocuments('local-offline').map(e => e.doc)
                }
                return await db.documents.toArray()
            },
            async writeDocument(doc: AnyDocument) {
                if (typeof indexedDB !== 'undefined') {
                    await db.documents.put(doc)
                }
                offlineDocumentMirror.cacheDocument(doc, 'local-offline')
                return `${doc.id}.um`
            },
            async deleteDocument(id: string) {
                if (typeof indexedDB !== 'undefined') {
                    await db.documents.delete(id)
                }
                offlineDocumentMirror.removeCachedDocument(id, 'local-offline')
            },
        }
    }

    const instanceKey = resolvedVol === gatewayVol ? gatewayBusinessSession.getInstanceKey() : 'host-vol'
    const datasetAdapter = resolvedVol === gatewayVol ? gatewayVol : null
    const categoryMap: Record<'dataset' | 'graph' | 'codeSlice' | 'literature', 'tables' | 'graphs' | 'code' | 'literature'> = {
        dataset: 'tables',
        graph: 'graphs',
        codeSlice: 'code',
        literature: 'literature',
    }

    return {
        instanceKey,
        async listDocuments() {
            return await resolvedVol.getAll()
        },
        async writeDocument(doc: AnyDocument) {
            return await resolvedVol.write(doc)
        },
        async deleteDocument(id: string) {
            await resolvedVol.delete(id)
        },
        async listCollection(kind) {
            if (!datasetAdapter) return []
            return await datasetAdapter.listDatasets<{ id: string; updatedAt?: number }>(categoryMap[kind])
        },
        async writeCollectionItem(kind, item) {
            if (!datasetAdapter) return
            const obj = item as { id: string }
            await datasetAdapter.saveDataset(categoryMap[kind], obj.id, obj)
        },
        async deleteCollectionItem(kind, id) {
            if (!datasetAdapter) return
            await datasetAdapter.deleteDataset(categoryMap[kind], id)
        },
    }
}

/** 显式规划从 .olook / .um / IndexedDB 向当前活跃后端（或离线库）的迁移 */
export async function planExplicitOfflineMigration(options: {
    files?: LegacyFileInput[]
    includeIndexedDb?: boolean
    indexedDbSnapshot?: Partial<IndexedDbDataSnapshot>
    conflictPolicy?: MigrationConflictPolicy
    target?: MigrationTargetAdapter
} = {}): Promise<MigrationPlan> {
    const vol = await resolveVol()
    const target = options.target ?? createVolMigrationTarget(vol)
    const idbData = options.indexedDbSnapshot
        ? options.indexedDbSnapshot
        : options.includeIndexedDb !== false
            ? await readIndexedDbSnapshot()
            : undefined
    return await offlineMigrationManager.planMigration({
        target,
        files: options.files,
        indexedDb: idbData,
        conflictPolicy: options.conflictPolicy,
    })
}

/** 显式执行离线迁移（含预备份、用户取消、去重与中断续传） */
export async function executeExplicitOfflineMigration(options: {
    plan: MigrationPlan
    confirmed: boolean
    signal?: AbortSignal
    target?: MigrationTargetAdapter
}): Promise<MigrationExecutionState> {
    const vol = await resolveVol()
    const target = options.target ?? createVolMigrationTarget(vol)
    const snapshot = await readIndexedDbSnapshot()
    const state = await offlineMigrationManager.executeMigration({
        plan: options.plan,
        target,
        indexedDbBefore: snapshot,
        confirmed: options.confirmed,
        signal: options.signal,
    })
    if (vol) {
        await detectPendingDexieMigrations(vol)
    }
    return state
}

/**
 * 文档存储服务
 */
const dirty = createDirtyTracker()
export const dirtyTracker = dirty

function normalizeDocument<T extends AnyDocument>(doc: T): T {
    // 导图名称 = 根节点文本；流程图没有根节点，保留独立名称
    if (isMindMapDocument(doc)) syncMindMapName(doc)
    return doc
}

// Serialize immutable snapshots per file. A later undo may match the old
// baseline until a preceding write settles, so test dirtiness inside the queue.
export const editorSaves = shallowReactive(new Map<string, 'saving' | 'error'>())
const pendingWrites = new Map<string, Promise<void>>()

async function writeEditorSnapshot(doc: AnyDocument, overwriteRevision?: number): Promise<void> {
    const snapshot: AnyDocument = JSON.parse(JSON.stringify(doc))
    const { id } = snapshot
    const revision = editorRevision.value
    let wrote = false
    const previous = pendingWrites.get(id)
    const write = async () => {
        const vol = await resolveVol()
        if (vol !== vscodeVol) throw new Error('未连接到 VS Code 文档，无法保存')
        if (revision !== editorRevision.value || (editorChange.value && overwriteRevision !== revision)) {
            throw new Error('文件已在其他位置更改，请先处理版本冲突')
        }
        if (overwriteRevision === undefined && !dirty.isDirty(snapshot)) return
        snapshot.updatedAt = Date.now()
        await vol.write(snapshot)
        if (revision !== editorRevision.value) throw new Error('保存期间文件版本发生变化，请核对内容')
        if (overwriteRevision === revision) editorChange.value = null
        dirty.markSaved(snapshot)
        wrote = true
    }
    if (editorChange.value && overwriteRevision !== revision) throw new Error('请先处理文件变更')
    editorSaves.set(id, 'saving')
    const task = previous ? previous.then(write, write) : write()
    pendingWrites.set(id, task)
    try {
        await task
        if (pendingWrites.get(id) === task) editorSaves.delete(id)
    } catch (error) {
        if (pendingWrites.get(id) === task) editorSaves.set(id, 'error')
        throw error
    } finally {
        if (pendingWrites.get(id) === task) pendingWrites.delete(id)
    }
    // Keep propagation outside the write queue. It may save other documents.
    if (wrote && isMindMapDocument(snapshot) && !pendingWrites.has(id)) {
        await syncVaultReferences(snapshot)
    }
}

export const documentService = {
    /**
     * 保存文档（独立工作台与离线模式下自动执行跨窗口修订冲突校验与失败草稿保留）
     */
    async save(doc: AnyDocument, overwriteRevision?: number): Promise<void> {
        normalizeDocument(doc)
        if (isVsCodeEnv()) return writeEditorSnapshot(doc, overwriteRevision)
        // 脏检查：与上次保存内容一致则跳过（避免打开即写、无编辑重存产生的噪音）
        if (overwriteRevision === undefined && !dirty.isDirty(doc)) return
        doc.updatedAt = Date.now()
        if (localWorkspace) {
            await writeWorkbenchItem(db.documents, doc)
            dirty.markSaved(doc)
            return
        }
        const vol = await resolveVol()
        const scope = currentRevisionScope()
        await workbenchRevisionCoordinator.saveWithConflictCheck(
            doc,
            async (targetDoc) => {
                try {
                    if (vol) {
                        await vol.write(targetDoc)
                        offlineDocumentMirror.cacheDocument(targetDoc, scope.instanceKey, scope.workspaceId)
                    } else {
                        if (typeof indexedDB !== 'undefined') {
                            await db.documents.put(targetDoc)
                        }
                        offlineDocumentMirror.cacheDocument(targetDoc, scope.instanceKey, scope.workspaceId)
                    }
                    dirty.markSaved(targetDoc)
                } catch (err) {
                    console.error('[onelook] 保存失败', err)
                    if (typeof indexedDB !== 'undefined') {
                        await db.documents.put(targetDoc)
                    }
                    offlineDocumentMirror.cacheDocument(targetDoc, scope.instanceKey, scope.workspaceId)
                    dirty.markSaved(targetDoc)
                }
            },
            {
                overwriteRevision,
                scope,
                readRemoteDoc: vol ? (id => vol.get(id)) : undefined,
            },
        )
        // 绑定同步只作用于导图文档；流程图是独立类型，永不参与绑定
        if (isMindMapDocument(doc)) {
            await syncVaultReferences(doc)
        }
    },

    /**
     * 获取文档
     */
    async get(id: string): Promise<AnyDocument | undefined> {
        const vol = await resolveVol()
        const scope = currentRevisionScope()
        try {
            if (vol) {
                const doc = await vol.get(id)
                if (doc) {
                    const normalized = normalizeDocument(doc)
                    dirty.markSaved(normalized)
                    if (!isVsCodeEnv()) {
                        workbenchRevisionCoordinator.recordLoad(normalized, scope)
                        offlineDocumentMirror.cacheDocument(normalized, scope.instanceKey, scope.workspaceId)
                    }
                    return normalized
                }
            }
        } catch (err) {
            console.error('[onelook] 卷读取失败，回落 IndexedDB', err)
        }
        const local = typeof indexedDB !== 'undefined' ? await db.documents.get(id) : undefined
        if (local && localWorkspace) rememberWorkbenchItems(db.documents, [local])
        const fallback = local ?? (!isVsCodeEnv() && !localWorkspace
            ? offlineDocumentMirror.getCachedDocument(id, undefined, scope.workspaceId) : undefined)
        if (!fallback) return undefined
        const normalized = normalizeDocument(fallback)
        dirty.markSaved(normalized)
        if (!isVsCodeEnv()) {
            workbenchRevisionCoordinator.recordLoad(normalized, scope)
        }
        return normalized
    },

    /**
     * 获取所有文档
     */
    async getAll(): Promise<AnyDocument[]> {
        const vol = await resolveVol()
        const scope = currentRevisionScope()
        try {
            if (vol) {
                const docs = await vol.getAll()
                return docs.map(doc => {
                    const normalized = normalizeDocument(doc)
                    dirty.markSaved(normalized)
                    if (!isVsCodeEnv()) {
                        workbenchRevisionCoordinator.recordLoad(normalized, scope)
                        offlineDocumentMirror.cacheDocument(normalized, scope.instanceKey, scope.workspaceId)
                    }
                    return normalized
                })
            }
        } catch (err) {
            console.error('[onelook] 卷列表失败，回落 IndexedDB', err)
        }
        const local = typeof indexedDB !== 'undefined'
            ? await db.documents.orderBy('updatedAt').reverse().toArray()
            : []
        const byId = new Map<string, AnyDocument>(local.map(d => [d.id, d]))
        if (!isVsCodeEnv() && !localWorkspace) {
            for (const entry of offlineDocumentMirror.listCachedDocuments(undefined, scope.workspaceId)) {
                if (!byId.has(entry.doc.id)) {
                    byId.set(entry.doc.id, entry.doc)
                }
            }
        }
        return Array.from(byId.values())
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
            .map(doc => {
                const normalized = normalizeDocument(doc)
                dirty.markSaved(normalized)
                if (!isVsCodeEnv()) {
                    workbenchRevisionCoordinator.recordLoad(normalized, scope)
                }
                return normalized
            })
    },

    /**
     * 删除文档
     */
    async delete(id: string): Promise<void> {
        dirty.forget(id)
        const scope = currentRevisionScope()
        if (localWorkspace) {
            const existing = await db.documents.get(id)
            if (existing) await writeWorkbenchItem(db.documents, existing, true)
            return
        }
        if (!isVsCodeEnv()) {
            workbenchRevisionCoordinator.forgetDoc(id, scope)
            offlineDocumentMirror.removeCachedDocument(id, scope.instanceKey, scope.workspaceId)
        }
        const vol = await resolveVol()
        try {
            if (vol) {
                await vol.delete(id)
                return
            }
        } catch (err) {
            console.error('[onelook] 卷删除失败，回落 IndexedDB', err)
        }
        if (typeof indexedDB !== 'undefined') {
            await db.documents.delete(id)
        }
    },

    /** 获取当前冲突/未保存草稿 */
    getPreservedDraft(docId: string): ConflictDraftRecord | null {
        return workbenchRevisionCoordinator.getPreservedDraft(docId, currentRevisionScope())
    },

    /** 列出当前作用域全部保留草稿 */
    listPreservedDrafts(): ConflictDraftRecord[] {
        return workbenchRevisionCoordinator.listPreservedDrafts(currentRevisionScope())
    },

    /** 放弃草稿 */
    discardDraft(docId: string): void {
        workbenchRevisionCoordinator.discardDraft(docId, currentRevisionScope())
    },

    /**
     * 获取最近的文档
     */
    async getRecent(limit = 10): Promise<AnyDocument[]> {
        const all = await this.getAll()
        return all.slice(0, limit)
    },

    /**
     * 导出为 JSON
     */
    exportToJSON(doc: AnyDocument): string {
        return JSON.stringify(doc, null, 2)
    },

    /**
     * 从 JSON 导入
     */
    importFromJSON(json: string): AnyDocument {
        return JSON.parse(json)
    },
}
