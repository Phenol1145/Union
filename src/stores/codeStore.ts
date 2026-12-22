import { defineStore } from 'pinia'
import { ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type { CodeSlice } from '@/types'
import { activeDatasetVol, db, isLocalWorkspace } from '@/services/db'
import { rememberWorkbenchItems, writeWorkbenchItem } from '@/services/workbenchWrites'
import { sliceContent, syncDocumentCodeViews } from '@/services/codeViews'
import { useMapStore } from './mapStore'
import { vscodeVol, readCodeSliceSource } from '@/services/vscodeVol'
import { gatewayVol } from '@/services/gatewayVol'

/**
 * 应用级代码仓数据集（CodeBlock View 的数据源）。
 * - 优先持久化在 Vault 的 .unimap/datasets/code/ 目录中（每个切片一个独立 JSON）；
 * - 本地离线环境回退到 IndexedDB（Dexie codeSlices 表），双向兼容；
 * - 每次变更后防抖落盘，并重新物化当前文档中引用它的代码仓视图节点；
 * - refreshFromSource 经宿主 RPC 只读重读源文件（绝不写源文件）。
 */

const flushTimers = new Map<string, number>()
type SourceSlice = NonNullable<Awaited<ReturnType<typeof readCodeSliceSource>>>

export const useCodeStore = defineStore('codeSlices', () => {
    const slices = ref<CodeSlice[]>([])
    const loaded = ref(false)

    async function load(): Promise<void> {
        if (loaded.value) return
        try {
            const vol = activeDatasetVol()
            if (vol) {
                const vaultItems = await vol.listDatasets<CodeSlice>('code')
                if (vaultItems.length > 0) {
                    slices.value = vaultItems.sort((a: CodeSlice, b: CodeSlice) => b.updatedAt - a.updatedAt)
                } else {
                    // 若 Vault 尚无数据，但 Dexie 有，将现有本地数据初次落入 Vault
                    const local = await db.codeSlices.orderBy('updatedAt').reverse().toArray()
                    slices.value = local
                    for (const item of local) {
                        void vol.saveDataset('code', item.id, item)
                    }
                }
            } else {
                slices.value = await db.codeSlices.orderBy('updatedAt').reverse().toArray()
                if (isLocalWorkspace()) rememberWorkbenchItems(db.codeSlices, slices.value)
            }
            // 初始加载完成后兜底同步一次（画布文档 watch 可能早于加载完成）
            syncViews()
        } catch (error) {
            console.error('[codeSlices] 加载失败', error)
        } finally {
            loaded.value = true
        }
    }

    function byId(id: string): CodeSlice | undefined {
        return slices.value.find(s => s.id === id)
    }

    function slicesById(): Map<string, CodeSlice> {
        return new Map(slices.value.map(s => [s.id, s]))
    }

    function scheduleFlush(id: string) {
        if (isLocalWorkspace()) {
            const item = byId(id)
            if (item) void writeWorkbenchItem(db.codeSlices, item)
            return
        }
        const existing = flushTimers.get(id)
        if (existing) clearTimeout(existing)
        flushTimers.set(id, window.setTimeout(async () => {
            flushTimers.delete(id)
            const slice = byId(id)
            if (!slice) return
            const snapshot = JSON.parse(JSON.stringify(slice))
            try {
                const vol = activeDatasetVol()
                if (vol) {
                    await vol.saveDataset('code', slice.id, snapshot)
                }
                await db.codeSlices.put(snapshot)
            } catch (error) {
                console.error('[codeSlices] 保存失败', error)
            }
        }, 400))
    }

    /** 变更统一入口：更新 updatedAt、防抖落盘、同步当前文档的视图缓存 */
    function touch(slice: CodeSlice) {
        slice.updatedAt = Date.now()
        scheduleFlush(slice.id)
        syncViews(slice.id)
    }

    function syncViews(sliceId?: string) {
        const mapStore = useMapStore()
        if (!mapStore.document?.root) return
        const changed = syncDocumentCodeViews(mapStore.document, slicesById(), sliceId)
        if (changed > 0) {
            mapStore.document.updatedAt = Date.now()
        }
    }

    // ---------- CRUD ----------

    function create(input: {
        name?: string
        path?: string
        language?: string
        startLine?: number
        endLine?: number
        lines?: string[]
    }): CodeSlice {
        const lines = input.lines ?? []
        const startLine = Math.max(1, Math.floor(input.startLine ?? 1) || 1)
        const slice: CodeSlice = {
            id: uuidv4(),
            name: input.name?.trim() || `代码切片 ${slices.value.length + 1}`,
            path: (input.path ?? 'src/example.ts').trim() || 'src/example.ts',
            language: input.language?.trim() || 'text',
            startLine,
            endLine: Math.max(startLine, Math.floor(input.endLine ?? (startLine + lines.length - 1)) || startLine),
            lines,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        }
        slices.value.unshift(slice)
        scheduleFlush(slice.id)
        return slice
    }

    function rename(id: string, name: string) {
        const slice = byId(id)
        if (!slice || !name.trim()) return
        slice.name = name.trim()
        touch(slice)
    }

    function updateMeta(id: string, patch: Partial<Pick<CodeSlice, 'name' | 'path' | 'language' | 'startLine' | 'endLine'>>) {
        const slice = byId(id)
        if (!slice) return
        if (patch.name !== undefined && patch.name.trim()) slice.name = patch.name.trim()
        if (patch.path !== undefined && patch.path.trim()) slice.path = patch.path.trim()
        if (patch.language !== undefined && patch.language.trim()) slice.language = patch.language.trim()
        if (patch.startLine !== undefined) slice.startLine = Math.max(1, Math.floor(patch.startLine) || 1)
        if (patch.endLine !== undefined) slice.endLine = Math.max(slice.startLine, Math.floor(patch.endLine) || slice.startLine)
        if (slice.endLine < slice.startLine) slice.endLine = slice.startLine
        touch(slice)
    }

    /** 更新切片内容快照（采集/刷新后）；endLine 随行数收敛 */
    function setLines(id: string, content: string[] | string) {
        const slice = byId(id)
        if (!slice) return
        if (Array.isArray(content)) {
            delete slice.source
            slice.lines = [...content]
        } else {
            Object.assign(slice, sliceContent(content))
        }
        slice.endLine = slice.startLine + Math.max(1, slice.lines.length) - 1
        touch(slice)
    }

    /**
     * 经宿主只读重读源文件，刷新切片快照。
     * 非VSCode 宿主或读取失败返回 false（快照保持不变）。
     */
    async function refreshFromSource(id: string): Promise<boolean> {
        const slice = byId(id)
        if (!slice) return false
        const { path, startLine, endLine, lines } = slice
        let fresh: SourceSlice | null = null
        if (vscodeVol.active) {
            fresh = await readCodeSliceSource(path, startLine, endLine)
        } else if (gatewayVol.active) {
            try {
                fresh = await gatewayVol.rpc<SourceSlice>('vault', 'readSourceSlice', { path, startLine, endLine })
            } catch {
                fresh = null
            }
        }
        if (!fresh || fresh.lines.length === 0) return false
        if (slice !== byId(id) || slice.path !== path || slice.startLine !== startLine ||
            slice.endLine !== endLine || slice.lines !== lines) return false
        setLines(id, fresh.source ?? fresh.lines)
        return true
    }

    async function remove(id: string) {
        if (isLocalWorkspace()) {
            const item = byId(id)
            if (!item) return
            await writeWorkbenchItem(db.codeSlices, item, true)
            slices.value = slices.value.filter(entry => entry.id !== id)
            return
        }
        slices.value = slices.value.filter(s => s.id !== id)
        const timer = flushTimers.get(id)
        if (timer) clearTimeout(timer)
        flushTimers.delete(id)
        try {
            const vol = activeDatasetVol()
            if (vol) {
                void vol.deleteDataset('code', id)
            }
            await db.codeSlices.delete(id)
        } catch (error) {
            console.error('[codeSlices] 删除失败', error)
        }
    }

    return {
        slices, loaded,
        load, byId, slicesById,
        create, rename, updateMeta, setLines, refreshFromSource, remove,
    }
})
