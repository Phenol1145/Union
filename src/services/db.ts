import { shallowReactive } from 'vue'
import Dexie, { type Table } from 'dexie'
import type { AnyDocument, CodeSlice, Dataset, GraphDataset, LiteratureExcerpt } from '@/types'
import { isMindMapDocument } from '@/types'
import { tripleVol } from './tripleVol'
import { gatewayVol } from './gatewayVol'
import { editorChange, editorRevision, isVsCodeEnv, vscodeVol, vscodeHostMode, type VscodeDatasetCategory } from './vscodeVol'
import type { VolBackend } from './volBackend'
import { createDirtyTracker } from './dirtyTracker'
import { syncVaultReferences } from './vault'
import { syncMindMapName } from '@/utils/documentName'

/**
 * OneLook 数据库（浏览器本地后端）
 */
class OneLookDB extends Dexie {
    documents!: Table<AnyDocument, string>
    datasets!: Table<Dataset, string>
    graphs!: Table<GraphDataset, string>
    codeSlices!: Table<CodeSlice, string>
    literature!: Table<LiteratureExcerpt, string>

    constructor() {
        super('OneLookDB')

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

export const db = new OneLookDB()

/**
 * 卷后端激活探测：
 * 1. VSCode 扩展宿主（vscodeVol，VSCode Webview 优先，不破坏插件行为）
 * 2. UniEngine Gateway（gatewayVol，当 Gateway 已配置且 /health 在线时直连 Vault）
 * 3. triple host（tripleVol，宿主声明 org.star.vol 时以文件写入卷目录）
 * 4. 本地 IndexedDB（Dexie 离线兜底）。失败静默回落。
 */
let backendReady: Promise<void> | null = null
let activeVol: VolBackend | null = null

export interface DatasetVolAdapter {
    listDatasets<T = unknown>(category: VscodeDatasetCategory): Promise<T[]>
    saveDataset(category: VscodeDatasetCategory, id: string, data: unknown): Promise<unknown>
    deleteDataset(category: VscodeDatasetCategory, id: string): Promise<unknown>
}

/** 当前活跃的数据集远端后端（VSCode 宿主优先，其次 UniEngine Gateway） */
export function activeDatasetVol(): DatasetVolAdapter | null {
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

async function resolveVol(): Promise<VolBackend | null> {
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
                await migrateFromDexie(activeVol)
            }
        })()
    }
    await backendReady
    return activeVol
}

/** 卷首次激活时把 IndexedDB 里的文档搬进卷（原库保留作备份） */
async function migrateFromDexie(vol: VolBackend): Promise<void> {
    if (typeof indexedDB === 'undefined') return
    try {
        const local = await db.documents.toArray()
        if (local.length === 0) return
        const index = await vol.index()
        let moved = 0
        for (const doc of local) {
            if (!index.byId.has(doc.id)) {
                await vol.write(doc)
                index.byId.set(doc.id, doc)
                moved += 1
            }
        }
        if (moved > 0) {
            console.info(`[onelook] 卷后端已激活，迁移 ${moved} 篇本地文档（IndexedDB 原样保留）`)
        }
    } catch (err) {
        console.warn('[onelook] 卷迁移失败，本地文档不受影响', err)
    }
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
     * 保存文档
     */
    async save(doc: AnyDocument, overwriteRevision?: number): Promise<void> {
        normalizeDocument(doc)
        if (isVsCodeEnv()) return writeEditorSnapshot(doc, overwriteRevision)
        // 脏检查：与上次保存内容一致则跳过（避免打开即写、无编辑重存产生的噪音）
        if (!dirty.isDirty(doc)) return
        doc.updatedAt = Date.now()
        const vol = await resolveVol()
        try {
            if (vol) {
                await vol.write(doc)
            } else {
                await db.documents.put(doc)
            }
            dirty.markSaved(doc)
        } catch (err) {
            console.error('[onelook] 保存失败', err)
            await db.documents.put(doc)
            dirty.markSaved(doc)
        }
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
        try {
            if (vol) {
                const doc = await vol.get(id)
                if (doc) {
                    const normalized = normalizeDocument(doc)
                    dirty.markSaved(normalized)
                    return normalized
                }
            }
        } catch (err) {
            console.error('[onelook] 卷读取失败，回落 IndexedDB', err)
        }
        const local = await db.documents.get(id)
        if (!local) return local
        const normalized = normalizeDocument(local)
        dirty.markSaved(normalized)
        return normalized
    },

    /**
     * 获取所有文档
     */
    async getAll(): Promise<AnyDocument[]> {
        const vol = await resolveVol()
        try {
            if (vol) {
                const docs = await vol.getAll()
                return docs.map(doc => {
                    const normalized = normalizeDocument(doc)
                    dirty.markSaved(normalized)
                    return normalized
                })
            }
        } catch (err) {
            console.error('[onelook] 卷列表失败，回落 IndexedDB', err)
        }
        const local = await db.documents.orderBy('updatedAt').reverse().toArray()
        return local.map(doc => {
            const normalized = normalizeDocument(doc)
            dirty.markSaved(normalized)
            return normalized
        })
    },

    /**
     * 删除文档
     */
    async delete(id: string): Promise<void> {
        dirty.forget(id)
        const vol = await resolveVol()
        try {
            if (vol) {
                await vol.delete(id)
                return
            }
        } catch (err) {
            console.error('[onelook] 卷删除失败，回落 IndexedDB', err)
        }
        await db.documents.delete(id)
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
