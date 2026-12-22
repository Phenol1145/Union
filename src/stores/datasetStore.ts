import { defineStore } from 'pinia'
import { ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type { Dataset, DatasetColumn, DatasetRow } from '@/types'
import { activeDatasetVol, db, isLocalWorkspace } from '@/services/db'
import { rememberWorkbenchItems, writeWorkbenchItem } from '@/services/workbenchWrites'
import { syncDocumentViewNodes } from '@/services/tableViews'
import { useMapStore } from './mapStore'

/**
 * 应用级数据集仓库（表视图的数据源）。
 * - 优先持久化在 Vault 的 .unimap/datasets/tables/ 目录中（每个数据集一个独立 JSON）；
 * - 本地离线环境回退到 IndexedDB（Dexie datasets 表），双向兼容；
 * - 每次变更后防抖落盘，并重新物化当前文档中引用它的表视图节点；
 * - 视图缓存（node.data.table）的重建只改数据，布局由画布对 document 的 deep watch 自动接管。
 */

const flushTimers = new Map<string, number>()

export const useDatasetStore = defineStore('datasets', () => {
  const datasets = ref<Dataset[]>([])
  const loaded = ref(false)

  async function load(): Promise<void> {
    if (loaded.value) return
    try {
      const vol = activeDatasetVol()
      if (vol) {
        const vaultItems = await vol.listDatasets<Dataset>('tables')
        if (vaultItems.length > 0) {
          datasets.value = vaultItems.sort((a: Dataset, b: Dataset) => b.updatedAt - a.updatedAt)
        } else {
          // 若 Vault 尚无数据，但 Dexie 有，将现有本地数据初次落入 Vault
          const local = await db.datasets.orderBy('updatedAt').reverse().toArray()
          datasets.value = local
          for (const item of local) {
            const {tensorBinding: _binding, ...data} = item
            void vol.saveDataset('tables', item.id, data)
          }
        }
      } else {
        datasets.value = await db.datasets.orderBy('updatedAt').reverse().toArray()
        if (isLocalWorkspace()) rememberWorkbenchItems(db.datasets, datasets.value)
      }
      // 初始加载完成后兜底同步一次（画布文档 watch 可能早于加载完成）
      syncViews('*')
    } catch (error) {
      console.error('[datasets] 加载失败', error)
    } finally {
      loaded.value = true
    }
  }

  function byId(id: string): Dataset | undefined {
    return datasets.value.find(d => d.id === id)
  }

  /**
   * 外部变更静默热重载（宿主 datasets-changed 命令驱动）：
   * 以 Vault 磁盘为准重建内存列表并重新物化表视图节点。
   * 用户有进行中的编辑（防抖落盘未完成）时跳过本轮，避免覆盖未保存输入。
   */
  async function reloadFromVault(): Promise<void> {
    const vol = activeDatasetVol()
    if (!vol) return
    if (flushTimers.size > 0) return
    try {
      const vaultItems = await vol.listDatasets<Dataset>('tables')
      datasets.value = vaultItems.sort((a, b) => b.updatedAt - a.updatedAt)
      await db.datasets.bulkPut(vaultItems)
      syncViews('*')
    } catch (error) {
      console.warn('[datasets] 外部变更热重载失败', error)
    }
  }

  function datasetsById(): Map<string, Dataset> {
    return new Map(datasets.value.map(d => [d.id, d]))
  }

  function scheduleFlush(id: string) {
    if (isLocalWorkspace()) {
      const item = byId(id)
      if (item) void writeWorkbenchItem(db.datasets, item)
      return
    }
    const existing = flushTimers.get(id)
    if (existing) clearTimeout(existing)
    flushTimers.set(id, window.setTimeout(async () => {
      flushTimers.delete(id)
      const dataset = byId(id)
      if (!dataset) return
      const snapshot = JSON.parse(JSON.stringify(dataset))
      try {
        const vol = activeDatasetVol()
        if (vol) {
          const {tensorBinding: _binding, ...data} = snapshot
          await vol.saveDataset('tables', dataset.id, data)
        }
        await db.datasets.put(snapshot)
      } catch (error) {
        console.error('[datasets] 保存失败', error)
      }
    }, 400))
  }

  /** 变更统一入口：更新 updatedAt、防抖落盘、同步当前文档的视图缓存 */
  function touch(dataset: Dataset) {
    dataset.updatedAt = Date.now()
    scheduleFlush(dataset.id)
    syncViews(dataset.id)
  }

  function syncViews(_datasetId: string) {
    const mapStore = useMapStore()
    if (!mapStore.document?.root) return
    const changed = syncDocumentViewNodes(mapStore.document, datasetsById())
    if (changed > 0) {
      mapStore.document.updatedAt = Date.now()
    }
  }

  // ---------- CRUD ----------

  function create(name?: string): Dataset {
    const dataset: Dataset = {
      id: uuidv4(),
      name: name?.trim() || `数据集 ${datasets.value.length + 1}`,
      columns: [],
      rows: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    datasets.value.unshift(dataset)
    scheduleFlush(dataset.id)
    return dataset
  }

  function rename(id: string, name: string) {
    const dataset = byId(id)
    if (!dataset || !name.trim()) return
    dataset.name = name.trim()
    touch(dataset)
  }

  async function remove(id: string) {
    if (isLocalWorkspace()) {
      const item = byId(id)
      if (!item) return
      await writeWorkbenchItem(db.datasets, item, true)
      datasets.value = datasets.value.filter(entry => entry.id !== id)
      return
    }
    datasets.value = datasets.value.filter(d => d.id !== id)
    const timer = flushTimers.get(id)
    if (timer) clearTimeout(timer)
    flushTimers.delete(id)
    try {
      const vol = activeDatasetVol()
      if (vol) {
        void vol.deleteDataset('tables', id)
      }
      await db.datasets.delete(id)
    } catch (error) {
      console.error('[datasets] 删除失败', error)
    }
  }

  // ---------- 列 ----------

  function addColumn(id: string, name?: string, index?: number): DatasetColumn | null {
    const dataset = byId(id)
    if (!dataset) return null
    const column: DatasetColumn = { id: uuidv4(), name: name?.trim() || `列 ${dataset.columns.length + 1}` }
    const at = index === undefined ? dataset.columns.length : Math.max(0, Math.min(dataset.columns.length, index))
    dataset.columns.splice(at, 0, column)
    touch(dataset)
    return column
  }

  function renameColumn(id: string, columnId: string, name: string) {
    const dataset = byId(id)
    const column = dataset?.columns.find(c => c.id === columnId)
    if (!dataset || !column) return
    column.name = name
    touch(dataset)
  }

  function moveColumn(id: string, columnId: string, delta: -1 | 1) {
    const dataset = byId(id)
    if (!dataset) return
    const index = dataset.columns.findIndex(c => c.id === columnId)
    const next = index + delta
    if (index < 0 || next < 0 || next >= dataset.columns.length) return
    const [column] = dataset.columns.splice(index, 1)
    dataset.columns.splice(next, 0, column)
    touch(dataset)
  }

  function removeColumn(id: string, columnId: string) {
    const dataset = byId(id)
    if (!dataset) return
    dataset.columns = dataset.columns.filter(c => c.id !== columnId)
    for (const row of dataset.rows) {
      delete row.cells[columnId]
      if (row.cellTypes) delete row.cellTypes[columnId]
    }
    touch(dataset)
  }

  // ---------- 行 ----------

  function addRow(id: string, values?: string[], index?: number): DatasetRow | null {
    const dataset = byId(id)
    if (!dataset) return null
    const row: DatasetRow = { id: uuidv4(), cells: {} }
    dataset.columns.forEach((column, i) => {
      row.cells[column.id] = values?.[i] ?? ''
    })
    const at = index === undefined ? dataset.rows.length : Math.max(0, Math.min(dataset.rows.length, index))
    dataset.rows.splice(at, 0, row)
    touch(dataset)
    return row
  }

  function removeRow(id: string, rowId: string) {
    const dataset = byId(id)
    if (!dataset) return
    dataset.rows = dataset.rows.filter(r => r.id !== rowId)
    touch(dataset)
  }

  function moveRow(id: string, rowId: string, delta: -1 | 1) {
    const dataset = byId(id)
    if (!dataset) return
    const index = dataset.rows.findIndex(r => r.id === rowId)
    const next = index + delta
    if (index < 0 || next < 0 || next >= dataset.rows.length) return
    const [row] = dataset.rows.splice(index, 1)
    dataset.rows.splice(next, 0, row)
    touch(dataset)
  }

  function setCell(id: string, rowId: string, columnId: string, value: string) {
    const dataset = byId(id)
    const row = dataset?.rows.find(r => r.id === rowId)
    if (!dataset || !row) return
    row.cells[columnId] = value
    touch(dataset)
  }

  return {
    datasets, loaded,
    load, byId, datasetsById, reloadFromVault,
    create, rename, remove,
    addColumn, renameColumn, moveColumn, removeColumn,
    addRow, removeRow, moveRow, setCell,
  }
})
