import { defineStore } from 'pinia'
import { ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type { LiteratureExcerpt, LiteratureSource } from '@/types'
import { activeDatasetVol, db, isLocalWorkspace } from '@/services/db'
import { rememberWorkbenchItems, writeWorkbenchItem } from '@/services/workbenchWrites'
import { syncDocumentExcerptViews } from '@/services/literatureViews'
import { useMapStore } from './mapStore'

/**
 * 应用级文献仓数据集（Excerpt View 的数据源）。
 * - 优先持久化在 Vault 的 .unimap/datasets/literature/ 目录中（每条摘录一个独立 JSON）；
 * - 本地离线环境回退到 IndexedDB（Dexie literature 表），双向兼容；
 * - 每次变更后防抖落盘，并重新物化当前文档中引用它的文摘视图节点。
 */

const flushTimers = new Map<string, number>()

export const useLiteratureStore = defineStore('literature', () => {
    const excerpts = ref<LiteratureExcerpt[]>([])
    const loaded = ref(false)

    async function load(): Promise<void> {
        if (loaded.value) return
        try {
            const vol = activeDatasetVol()
            if (vol) {
                const vaultItems = await vol.listDatasets<LiteratureExcerpt>('literature')
                if (vaultItems.length > 0) {
                    excerpts.value = vaultItems.sort((a: LiteratureExcerpt, b: LiteratureExcerpt) => b.updatedAt - a.updatedAt)
                } else {
                    // 若 Vault 尚无数据，但 Dexie 有，将现有本地数据初次落入 Vault
                    const local = await db.literature.orderBy('updatedAt').reverse().toArray()
                    excerpts.value = local
                    for (const item of local) {
                        void vol.saveDataset('literature', item.id, item)
                    }
                }
            } else {
                excerpts.value = await db.literature.orderBy('updatedAt').reverse().toArray()
                if (isLocalWorkspace()) rememberWorkbenchItems(db.literature, excerpts.value)
            }
            // 初始加载完成后兜底同步一次（画布文档 watch 可能早于加载完成）
            syncViews('*')
        } catch (error) {
            console.error('[literature] 加载失败', error)
        } finally {
            loaded.value = true
        }
    }

    function byId(id: string): LiteratureExcerpt | undefined {
        return excerpts.value.find(e => e.id === id)
    }

    function excerptsById(): Map<string, LiteratureExcerpt> {
        return new Map(excerpts.value.map(e => [e.id, e]))
    }

    function scheduleFlush(id: string) {
        if (isLocalWorkspace()) {
            const item = byId(id)
            if (item) void writeWorkbenchItem(db.literature, item)
            return
        }
        const existing = flushTimers.get(id)
        if (existing) clearTimeout(existing)
        flushTimers.set(id, window.setTimeout(async () => {
            flushTimers.delete(id)
            const excerpt = byId(id)
            if (!excerpt) return
            const snapshot = JSON.parse(JSON.stringify(excerpt))
            try {
                const vol = activeDatasetVol()
                if (vol) {
                    await vol.saveDataset('literature', excerpt.id, snapshot)
                }
                await db.literature.put(snapshot)
            } catch (error) {
                console.error('[literature] 保存失败', error)
            }
        }, 400))
    }

    /** 变更统一入口：更新 updatedAt、防抖落盘、同步当前文档的视图缓存 */
    function touch(excerpt: LiteratureExcerpt) {
        excerpt.updatedAt = Date.now()
        scheduleFlush(excerpt.id)
        syncViews(excerpt.id)
    }

    function syncViews(_excerptId: string) {
        const mapStore = useMapStore()
        if (!mapStore.document?.root) return
        const changed = syncDocumentExcerptViews(mapStore.document, excerptsById())
        if (changed > 0) {
            mapStore.document.updatedAt = Date.now()
        }
    }

    // ---------- CRUD ----------

    function create(input: {
        name?: string
        source: LiteratureSource
        text: string
        path?: string
        anchor?: string
        contextBefore?: string
        contextAfter?: string
        tags?: string[]
    }): LiteratureExcerpt {
        const excerpt: LiteratureExcerpt = {
            id: uuidv4(),
            name: input.name?.trim() || input.source.title?.trim() || `摘录 ${excerpts.value.length + 1}`,
            path: input.path?.trim() || undefined,
            anchor: input.anchor?.trim() || undefined,
            source: { ...input.source },
            text: input.text ?? '',
            contextBefore: input.contextBefore || undefined,
            contextAfter: input.contextAfter || undefined,
            tags: input.tags?.length ? [...input.tags] : undefined,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        }
        excerpts.value.unshift(excerpt)
        scheduleFlush(excerpt.id)
        return excerpt
    }

    function rename(id: string, name: string) {
        const excerpt = byId(id)
        if (!excerpt || !name.trim()) return
        excerpt.name = name.trim()
        touch(excerpt)
    }

    function update(id: string, patch: Partial<Pick<LiteratureExcerpt, 'name' | 'source' | 'text' | 'path' | 'anchor' | 'contextBefore' | 'contextAfter' | 'tags'>>) {
        const excerpt = byId(id)
        if (!excerpt) return
        if (patch.name !== undefined && patch.name.trim()) excerpt.name = patch.name.trim()
        if (patch.source !== undefined) excerpt.source = { ...patch.source }
        if (patch.text !== undefined) excerpt.text = patch.text
        if (patch.path !== undefined) excerpt.path = patch.path.trim() || undefined
        if (patch.anchor !== undefined) excerpt.anchor = patch.anchor.trim() || undefined
        if (patch.contextBefore !== undefined) excerpt.contextBefore = patch.contextBefore || undefined
        if (patch.contextAfter !== undefined) excerpt.contextAfter = patch.contextAfter || undefined
        if (patch.tags !== undefined) excerpt.tags = patch.tags.length ? [...patch.tags] : undefined
        touch(excerpt)
    }

    async function remove(id: string) {
        if (isLocalWorkspace()) {
            const item = byId(id)
            if (!item) return
            await writeWorkbenchItem(db.literature, item, true)
            excerpts.value = excerpts.value.filter(entry => entry.id !== id)
            return
        }
        excerpts.value = excerpts.value.filter(e => e.id !== id)
        const timer = flushTimers.get(id)
        if (timer) clearTimeout(timer)
        flushTimers.delete(id)
        try {
            const vol = activeDatasetVol()
            if (vol) {
                void vol.deleteDataset('literature', id)
            }
            await db.literature.delete(id)
        } catch (error) {
            console.error('[literature] 删除失败', error)
        }
        // 视图缓存切到「摘录缺失」占位
        syncViews(id)
    }

    return {
        excerpts, loaded,
        load, byId, excerptsById,
        create, rename, update, remove,
    }
})
