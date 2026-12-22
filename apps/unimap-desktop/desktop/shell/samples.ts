import type { Dataset, LiteratureExcerpt, MindMapDocument, MindMapNode } from '@/types'
import { activeDatasetVol, db, documentService } from '@/services/db'
import { useDatasetStore } from '@/stores/datasetStore'
import { useLiteratureStore } from '@/stores/literatureStore'

/**
 * 独立工作台本地离线样本库
 *
 * - 支持直接打开导图、表格、文献三类本地样本，打开表格/文献样本时
 *   绝不强制创建或保存任何思维导图文档；
 * - 样本采用确定性 ID，重复打开时直接复用现有样本而非重复生成；
 * - 创建后立即写入 Dexie（及活跃的 Vault 卷后端），避免防抖窗口内关闭导致丢数据。
 */

export const SAMPLE_MINDMAP_ID = 'union-sample-mindmap'
export const SAMPLE_TABLE_ID = 'union-sample-table'
export const SAMPLE_LITERATURE_ID = 'union-sample-literature'

export function buildSampleMindMapDocument(now = Date.now()): MindMapDocument {
  const rootId = 'sample-root-union'
  const branchDataId = 'sample-branch-data'
  const branchLitId = 'sample-branch-lit'
  const branchWorkId = 'sample-branch-work'

  const node = (id: string, text: string, parentId?: string): MindMapNode => ({
    id,
    text,
    parentId,
    children: [],
    isExpanded: true,
  })

  const root = node(rootId, 'Union 独立工作台架构示例')
  const branchData = node(branchDataId, '数据与表格 (UniData / UniStorage)', rootId)
  branchData.children = [
    node('sample-leaf-table', '结构化数据集直接编辑', branchDataId),
    node('sample-leaf-pointer', 'Pointer Kernel 跨结构引用', branchDataId),
  ]

  const branchLit = node(branchLitId, '文献与卡片 (UniPapers / UniAnki)', rootId)
  branchLit.children = [
    node('sample-leaf-excerpt', '原文摘录与上下文锚点', branchLitId),
    node('sample-leaf-cards', '复习牌组与引用回查', branchLitId),
  ]

  const branchWork = node(branchWorkId, '任务与执行 (UniLab / UniTime)', rootId)
  branchWork.children = [
    node('sample-leaf-offline', '本地离线 IndexedDB / Vault 切换', branchWorkId),
    node('sample-leaf-shortcuts', '全键盘导航与命令面板 (Ctrl/Cmd+K)', branchWorkId),
  ]

  root.children = [branchData, branchLit, branchWork]

  return {
    id: SAMPLE_MINDMAP_ID,
    name: 'Union 独立工作台架构示例',
    root,
    layout: 'mind',
    theme: 'light',
    createdAt: now,
    updatedAt: now,
    version: '0.1.0',
  }
}

export function buildSampleTableDataset(now = Date.now()): Dataset {
  const colMethod = 'sample-col-method'
  const colLatency = 'sample-col-latency'
  const colFormula = 'sample-col-formula'
  const colNotes = 'sample-col-notes'

  return {
    id: SAMPLE_TABLE_ID,
    name: '实验基准与指标对照表 (样本)',
    columns: [
      { id: colMethod, name: '方案 / 模块' },
      { id: colLatency, name: '冷启动延迟 (ms)' },
      { id: colFormula, name: '复杂度 / 公式' },
      { id: colNotes, name: '独立运行说明' },
    ],
    rows: [
      {
        id: 'sample-row-1',
        cells: {
          [colMethod]: 'Union Workbench (独立壳)',
          [colLatency]: '42',
          [colFormula]: '$O(n \\log n)$',
          [colNotes]: '可直接打开表格或文献，不强制建导图',
        },
      },
      {
        id: 'sample-row-2',
        cells: {
          [colMethod]: 'UniData 离线数据集',
          [colLatency]: '12',
          [colFormula]: '$\\Delta t < 16\\text{ ms}$',
          [colNotes]: '持久化至 IndexedDB / Vault .unimap/datasets',
        },
      },
      {
        id: 'sample-row-3',
        cells: {
          [colMethod]: 'UniPapers 文献摘录',
          [colLatency]: '15',
          [colFormula]: '$\\text{SHA-256}$',
          [colNotes]: '保留出处元数据与上下文定位锚点',
        },
      },
    ],
    createdAt: now,
    updatedAt: now,
  }
}

export function buildSampleLiteratureExcerpt(now = Date.now()): LiteratureExcerpt {
  return {
    id: SAMPLE_LITERATURE_ID,
    name: 'Attention Is All You Need · 摘录样本',
    path: 'papers/vaswani-2017-attention.pdf',
    anchor: 'section-3.2',
    source: {
      title: 'Attention Is All You Need',
      author: 'Ashish Vaswani, Noam Shazeer, et al.',
      year: '2017',
      locator: 'p.3 · §3.2 Scaled Dot-Product Attention',
    },
    text: 'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.',
    contextBefore: 'Recurrent models typically factor computation along the symbol positions of the input and output sequences.',
    contextAfter: 'Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable.',
    tags: ['transformer', 'attention', 'sample'],
    createdAt: now,
    updatedAt: now,
  }
}

export async function ensureSampleMindMap(): Promise<MindMapDocument> {
  const existing = await documentService.get(SAMPLE_MINDMAP_ID)
  if (existing && 'root' in existing) {
    return existing
  }
  const doc = buildSampleMindMapDocument()
  await documentService.save(doc)
  return doc
}

export async function ensureSampleTableDataset(): Promise<Dataset> {
  const dsStore = useDatasetStore()
  await dsStore.load()
  const existing = dsStore.byId(SAMPLE_TABLE_ID)
  if (existing) {
    return existing
  }
  const sample = buildSampleTableDataset()
  dsStore.datasets.unshift(sample)
  const snapshot = JSON.parse(JSON.stringify(sample)) as Dataset
  const vol = activeDatasetVol()
  if (vol) {
    await vol.saveDataset('tables', sample.id, snapshot).catch(() => {})
  }
  if (typeof indexedDB !== 'undefined') {
    await db.datasets.put(snapshot).catch(() => {})
  }
  return sample
}

export async function ensureSampleLiteratureExcerpt(): Promise<LiteratureExcerpt> {
  const litStore = useLiteratureStore()
  await litStore.load()
  const existing = litStore.byId(SAMPLE_LITERATURE_ID)
  if (existing) {
    return existing
  }
  const sample = buildSampleLiteratureExcerpt()
  litStore.excerpts.unshift(sample)
  const snapshot = JSON.parse(JSON.stringify(sample)) as LiteratureExcerpt
  const vol = activeDatasetVol()
  if (vol) {
    await vol.saveDataset('literature', sample.id, snapshot).catch(() => {})
  }
  if (typeof indexedDB !== 'undefined') {
    await db.literature.put(snapshot).catch(() => {})
  }
  return sample
}
