import { defineStore } from 'pinia'
import { ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import type { GraphDataset, GraphNode, GraphEdge, GraphNodeType, GraphEdgeType } from '@/types'
import { activeDatasetVol, db, isLocalWorkspace } from '@/services/db'
import { rememberWorkbenchItems, writeWorkbenchItem } from '@/services/workbenchWrites'
import { setGraphNodeCountProvider } from '@/utils/specialNodes'
import { pickDistantColor } from '@/utils/colorPick'

/**
 * 应用级图数据集仓库（粒子生命语义图谱）。
 * - 优先持久化在 Vault 的 .unimap/datasets/graphs/ 目录（每个图谱一个独立 JSON）；
 * - 本地离线环境回退到 IndexedDB（Dexie graphs 表），双向兼容；
 * - 每次变更防抖落盘；图视图节点通过响应式引用直接消费（物化在渲染层）。
 */

const flushTimers = new Map<string, number>()

const DEFAULT_EDGE_PARAMS: GraphEdgeType['params'] = {
  linkStrength: 0.5,
  linkRadius: 90,
}

const DEFAULT_BG_RADIUS = 140

export const useGraphStore = defineStore('graphs', () => {
  const graphs = ref<GraphDataset[]>([])
  const loaded = ref(false)

  /** 旧数据迁移：typeId→typeIds、补 bgMatrix/bgRadius/边型 directed+accelSplit、剥离废弃字段 */
  function migrate(raw: GraphDataset): GraphDataset {
    const g = raw as GraphDataset & {
      nodes?: Array<GraphNode & { typeId?: string }>
      edgeTypes?: Array<GraphEdgeType & { fromTypeId?: unknown; toTypeId?: unknown; params?: { bgStrength?: number; bgRadius?: number } & GraphEdgeType['params'] }>
    }
    if (!g.bgMatrix || typeof g.bgMatrix !== 'object') g.bgMatrix = {}
    if (typeof g.bgRadius !== 'number' || !Number.isFinite(g.bgRadius)) g.bgRadius = DEFAULT_BG_RADIUS
    for (const et of g.edgeTypes ?? []) {
      et.directed = !!et.directed
      et.accelSplit = typeof et.accelSplit === 'number' && Number.isFinite(et.accelSplit)
        ? Math.max(0, Math.min(1, et.accelSplit))
        : 0.5
      delete et.fromTypeId
      delete et.toTypeId
      if (et.params) {
        delete et.params.bgStrength
        delete et.params.bgRadius
      }
    }
    for (const n of g.nodes ?? []) {
      const legacy = n as GraphNode & { typeId?: string }
      if (!Array.isArray(n.typeIds)) {
        n.typeIds = legacy.typeId ? [legacy.typeId] : []
        delete legacy.typeId
      }
    }
    return g
  }

  async function load(): Promise<void> {
    if (loaded.value) return
    try {
      const vol = activeDatasetVol()
      if (vol) {
        const vaultItems = await vol.listDatasets<GraphDataset>('graphs')
        if (vaultItems.length > 0) {
          graphs.value = vaultItems.map(migrate).sort((a: GraphDataset, b: GraphDataset) => b.updatedAt - a.updatedAt)
        } else {
          // 若 Vault 尚无数据，但 Dexie 有，初次将本地图谱落入 Vault
          const raw = await db.graphs.orderBy('updatedAt').reverse().toArray()
          const migrated = raw.map(migrate)
          graphs.value = migrated
          for (const item of migrated) {
            void vol.saveDataset('graphs', item.id, item)
          }
        }
      } else {
        const raw = await db.graphs.orderBy('updatedAt').reverse().toArray()
        if (isLocalWorkspace()) rememberWorkbenchItems(db.graphs, raw)
        graphs.value = raw.map(migrate)
      }
    } catch (error) {
      console.error('[graphs] 加载失败', error)
    } finally {
      loaded.value = true
    }
  }

  function byId(id: string): GraphDataset | undefined {
    return graphs.value.find(g => g.id === id)
  }

  // 图视图自适应几何（specialNodes.getGraphGeometry）的数据源：布局与渲染共用
  setGraphNodeCountProvider((graphId: string) => byId(graphId)?.nodes.length ?? 0)

  function scheduleFlush(id: string) {
    if (isLocalWorkspace()) {
      const item = byId(id)
      if (item) void writeWorkbenchItem(db.graphs, item)
      return
    }
    const existing = flushTimers.get(id)
    if (existing) clearTimeout(existing)
    flushTimers.set(id, window.setTimeout(async () => {
      flushTimers.delete(id)
      const graph = byId(id)
      if (!graph) return
      const snapshot = JSON.parse(JSON.stringify(graph))
      try {
        const vol = activeDatasetVol()
        if (vol) {
          await vol.saveDataset('graphs', graph.id, snapshot)
        }
        if (isLocalWorkspace()) await writeWorkbenchItem(db.graphs, snapshot)
        else await db.graphs.put(snapshot)
      } catch (error) {
        console.error('[graphs] 保存失败', error)
      }
    }, 400))
  }

  function touch(graph: GraphDataset) {
    graph.updatedAt = Date.now()
    scheduleFlush(graph.id)
  }

  // ---------- 数据集 CRUD ----------

  function create(name?: string): GraphDataset {
    const graph: GraphDataset = {
      id: uuidv4(),
      name: name?.trim() || `图谱 ${graphs.value.length + 1}`,
      nodeTypes: [],
      edgeTypes: [],
      nodes: [],
      edges: [],
      bgMatrix: {},
      bgRadius: DEFAULT_BG_RADIUS,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    graphs.value.unshift(graph)
    scheduleFlush(graph.id)
    return graph
  }

  function rename(id: string, name: string) {
    const graph = byId(id)
    if (!graph || !name.trim()) return
    graph.name = name.trim()
    touch(graph)
  }

  async function remove(id: string) {
    if (isLocalWorkspace()) {
      const item = byId(id)
      if (!item) return
      await writeWorkbenchItem(db.graphs, item, true)
      graphs.value = graphs.value.filter(entry => entry.id !== id)
      return
    }
    graphs.value = graphs.value.filter(g => g.id !== id)
    const timer = flushTimers.get(id)
    if (timer) clearTimeout(timer)
    flushTimers.delete(id)
    try {
      const vol = activeDatasetVol()
      if (vol) {
        void vol.deleteDataset('graphs', id)
      }
      await db.graphs.delete(id)
    } catch (error) {
      console.error('[graphs] 删除失败', error)
    }
  }

  // ---------- 节点类型 ----------

  function addNodeType(id: string, name?: string): GraphNodeType | null {
    const graph = byId(id)
    if (!graph) return null
    const color = pickDistantColor(graph.nodeTypes.map(t => t.color))
    const type: GraphNodeType = { id: uuidv4(), name: name?.trim() || `类型 ${graph.nodeTypes.length + 1}`, color }
    graph.nodeTypes.push(type)
    touch(graph)
    return type
  }

  function renameNodeType(id: string, typeId: string, name: string) {
    const graph = byId(id)
    const type = graph?.nodeTypes.find(t => t.id === typeId)
    if (!graph || !type) return
    type.name = name
    touch(graph)
  }

  function setNodeTypeColor(id: string, typeId: string, color: string) {
    const graph = byId(id)
    const type = graph?.nodeTypes.find(t => t.id === typeId)
    if (!graph || !type) return
    type.color = color
    touch(graph)
  }

  function removeNodeType(id: string, typeId: string) {
    const graph = byId(id)
    if (!graph) return
    graph.nodeTypes = graph.nodeTypes.filter(t => t.id !== typeId)
    // 多标签节点：摘除该标签；空集合挂到第一个剩余类型，没有则删节点
    const fallback = graph.nodeTypes[0]?.id
    graph.nodes = graph.nodes.filter(n => {
      n.typeIds = n.typeIds.filter(t => t !== typeId)
      if (n.typeIds.length) return true
      if (fallback) { n.typeIds = [fallback]; return true }
      return false
    })
    if (graph.bgMatrix[typeId]) {
      delete graph.bgMatrix[typeId]
      for (const row of Object.values(graph.bgMatrix)) delete row[typeId]
    }
    touch(graph)
  }

  /** 名称 → typeId：已存在按名复用，不存在自动建类型（颜色 farthest-point 选取） */
  function resolveOrCreateNodeTypes(id: string, names: string[]): string[] {
    const graph = byId(id)
    if (!graph) return []
    const out: string[] = []
    for (const raw of names) {
      const name = raw.trim()
      if (!name) continue
      let type = graph.nodeTypes.find(t => t.name === name)
      if (!type) {
        type = {
          id: uuidv4(),
          name,
          color: pickDistantColor(graph.nodeTypes.map(t => t.color)),
        }
        graph.nodeTypes.push(type)
      }
      if (!out.includes(type.id)) out.push(type.id)
    }
    touch(graph)
    return out
  }

  // ---------- 边类型（沿边力学定律） ----------

  function addEdgeType(id: string, name?: string): GraphEdgeType | null {
    const graph = byId(id)
    if (!graph) return null
    const type: GraphEdgeType = {
      id: uuidv4(),
      name: name?.trim() || `关系 ${graph.edgeTypes.length + 1}`,
      directed: false,
      accelSplit: 0.5,
      params: { ...DEFAULT_EDGE_PARAMS },
    }
    graph.edgeTypes.push(type)
    touch(graph)
    return type
  }

  function updateEdgeType(id: string, typeId: string, patch: Partial<Omit<GraphEdgeType, 'id'>>) {
    const graph = byId(id)
    const type = graph?.edgeTypes.find(t => t.id === typeId)
    if (!graph || !type) return
    Object.assign(type, patch)
    if (typeof type.accelSplit === 'number') {
      type.accelSplit = Math.max(0, Math.min(1, type.accelSplit))
    }
    touch(graph)
  }

  function setEdgeTypeParam(id: string, typeId: string, key: keyof GraphEdgeType['params'], value: number) {
    const graph = byId(id)
    const type = graph?.edgeTypes.find(t => t.id === typeId)
    if (!graph || !type) return
    type.params[key] = value
    touch(graph)
  }

  function removeEdgeType(id: string, typeId: string) {
    const graph = byId(id)
    if (!graph) return
    graph.edgeTypes = graph.edgeTypes.filter(t => t.id !== typeId)
    graph.edges = graph.edges.filter(e => e.typeId !== typeId)
    touch(graph)
  }

  // ---------- 背景力矩阵 ----------

  function setBgMatrix(id: string, subjectTypeId: string, objectTypeId: string, value: number) {
    const graph = byId(id)
    if (!graph) return
    if (!graph.bgMatrix[subjectTypeId]) graph.bgMatrix[subjectTypeId] = {}
    if (value === 0) {
      delete graph.bgMatrix[subjectTypeId][objectTypeId]
      if (!Object.keys(graph.bgMatrix[subjectTypeId]).length) delete graph.bgMatrix[subjectTypeId]
    } else {
      graph.bgMatrix[subjectTypeId][objectTypeId] = Math.max(-1, Math.min(1, value))
    }
    touch(graph)
  }

  /** 整体替换背景力矩阵（⚙ 面板力学预设应用） */
  function setBgMatrixAll(id: string, matrix: Record<string, Record<string, number>>) {
    const graph = byId(id)
    if (!graph) return
    graph.bgMatrix = matrix
    touch(graph)
  }

  function setBgRadius(id: string, value: number) {
    const graph = byId(id)
    if (!graph || !Number.isFinite(value)) return
    graph.bgRadius = Math.max(30, Math.min(600, value))
    touch(graph)
  }

  // ---------- 节点 / 边 ----------

  function addNode(id: string, typeIds: string[], label?: string, props?: Record<string, string>): GraphNode | null {
    const graph = byId(id)
    if (!graph || !graph.nodeTypes.length) return null
    const valid = typeIds.filter(t => graph.nodeTypes.some(nt => nt.id === t))
    const node: GraphNode = {
      id: uuidv4(),
      typeIds: valid.length ? [...new Set(valid)] : [graph.nodeTypes[0].id],
      label: label?.trim() || `节点 ${graph.nodes.length + 1}`,
      props: props ?? {},
    }
    graph.nodes.push(node)
    touch(graph)
    return node
  }

  function updateNode(id: string, nodeId: string, patch: Partial<Omit<GraphNode, 'id'>>) {
    const graph = byId(id)
    const node = graph?.nodes.find(n => n.id === nodeId)
    if (!graph || !node) return
    if (patch.typeIds) {
      const valid = patch.typeIds.filter(t => graph.nodeTypes.some(nt => nt.id === t))
      patch = { ...patch, typeIds: [...new Set(valid)] }
    }
    Object.assign(node, patch)
    touch(graph)
  }

  function removeNode(id: string, nodeId: string) {
    const graph = byId(id)
    if (!graph) return
    graph.nodes = graph.nodes.filter(n => n.id !== nodeId)
    graph.edges = graph.edges.filter(e => e.from !== nodeId && e.to !== nodeId)
    touch(graph)
  }

  function addEdge(id: string, typeId: string, from: string, to: string): GraphEdge | null {
    const graph = byId(id)
    if (!graph || from === to) return null
    const type = graph.edgeTypes.find(t => t.id === typeId)
    if (!type) return null
    // 去重：有向边按 (typeId,from,to) 有序对；无向边按无序对
    const dup = type.directed
      ? graph.edges.some(e => e.typeId === typeId && e.from === from && e.to === to)
      : graph.edges.some(e =>
          e.typeId === typeId &&
          ((e.from === from && e.to === to) || (e.from === to && e.to === from)))
    if (dup) return null
    const edge: GraphEdge = { id: uuidv4(), typeId, from, to }
    graph.edges.push(edge)
    touch(graph)
    return edge
  }

  function removeEdge(id: string, edgeId: string) {
    const graph = byId(id)
    if (!graph) return
    graph.edges = graph.edges.filter(e => e.id !== edgeId)
    touch(graph)
  }

  // ---------- 导入（GraphManagerDialog「导入图 JSON」） ----------

  function isRecord(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v)
  }

  /**
   * 导入完整 GraphDataset 形状 JSON：{ name, nodeTypes, edgeTypes, nodes, edges, bgMatrix?, bgRadius? }。
   * 节点/边/类型 id 原样保留（引用关系不重建）；数据集 id 重新生成。
   * 兼容旧字段（node.typeId、edgeType.fromTypeId/toTypeId、params.bg*）——迁移后入库。
   * 落盘走立即 put（不走 400ms 防抖——导入对象可能上百 MB，JSON 快照后再 put）。
   */
  function importDataset(raw: unknown): GraphDataset | null {
    if (!isRecord(raw)) return null
    if (
      typeof raw.name !== 'string' ||
      !Array.isArray(raw.nodeTypes) ||
      !Array.isArray(raw.edgeTypes) ||
      !Array.isArray(raw.nodes) ||
      !Array.isArray(raw.edges)
    ) {
      return null
    }

    const nodeTypes: GraphNodeType[] = []
    for (const t of raw.nodeTypes) {
      if (!isRecord(t) || typeof t.id !== 'string' || typeof t.name !== 'string') return null
      nodeTypes.push({
        id: t.id,
        name: t.name,
        color: typeof t.color === 'string' ? t.color : pickDistantColor(nodeTypes.map(x => x.color)),
      })
    }

    const edgeTypes: GraphEdgeType[] = []
    for (const t of raw.edgeTypes) {
      if (!isRecord(t) || typeof t.id !== 'string' || typeof t.name !== 'string') return null
      const p = isRecord(t.params) ? t.params : {}
      const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
      edgeTypes.push({
        id: t.id,
        name: t.name,
        directed: !!t.directed,
        accelSplit: Math.max(0, Math.min(1, num(t.accelSplit, 0.5))),
        params: {
          linkStrength: num(p.linkStrength, DEFAULT_EDGE_PARAMS.linkStrength),
          linkRadius: num(p.linkRadius, DEFAULT_EDGE_PARAMS.linkRadius),
        },
      })
    }

    const nodeIds = new Set<string>()
    const nodes: GraphNode[] = []
    for (const n of raw.nodes) {
      if (!isRecord(n) || typeof n.id !== 'string') return null
      if (nodeIds.has(n.id)) continue
      // 新数据 typeIds（string[]）；旧数据 typeId（string）兜底
      let typeIds: string[] = []
      if (Array.isArray(n.typeIds)) {
        typeIds = n.typeIds.filter((t): t is string => typeof t === 'string')
      } else if (typeof n.typeId === 'string') {
        typeIds = [n.typeId]
      }
      const props: Record<string, string> = {}
      if (isRecord(n.props)) {
        for (const [k, v] of Object.entries(n.props)) {
          if (typeof v === 'string') props[k] = v
        }
      }
      nodeIds.add(n.id)
      nodes.push({
        id: n.id,
        typeIds: [...new Set(typeIds)],
        label: typeof n.label === 'string' && n.label ? n.label : `节点 ${nodes.length + 1}`,
        props,
      })
    }

    const edgeTypeIds = new Set(edgeTypes.map(t => t.id))
    const fallbackEdgeType = edgeTypes[0]?.id
    const edgeKeys = new Set<string>()
    const edges: GraphEdge[] = []
    for (const e of raw.edges) {
      if (!isRecord(e) || typeof e.from !== 'string' || typeof e.to !== 'string') return null
      if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue
      const typeId = typeof e.typeId === 'string' && edgeTypeIds.has(e.typeId) ? e.typeId : fallbackEdgeType
      if (!typeId) continue
      const id = typeof e.id === 'string' && e.id ? e.id : uuidv4()
      const key = `${typeId}:${e.from}->${e.to}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      edges.push({ id, typeId, from: e.from, to: e.to })
    }

    const bgMatrix: GraphDataset['bgMatrix'] = {}
    if (isRecord(raw.bgMatrix)) {
      for (const [a, row] of Object.entries(raw.bgMatrix)) {
        if (!nodeTypes.some(t => t.id === a) || !isRecord(row)) continue
        const cleaned: Record<string, number> = {}
        for (const [b, v] of Object.entries(row)) {
          if (nodeTypes.some(t => t.id === b) && typeof v === 'number' && Number.isFinite(v) && v !== 0) {
            cleaned[b] = Math.max(-1, Math.min(1, v))
          }
        }
        if (Object.keys(cleaned).length) bgMatrix[a] = cleaned
      }
    }

    const graph: GraphDataset = {
      id: uuidv4(),
      name: raw.name.trim() || `导入图谱 ${graphs.value.length + 1}`,
      nodeTypes,
      edgeTypes,
      nodes,
      edges,
      bgMatrix,
      bgRadius: typeof raw.bgRadius === 'number' && Number.isFinite(raw.bgRadius) ? raw.bgRadius : DEFAULT_BG_RADIUS,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    // 先快照（脱离响应式代理 + 剔除 undefined），再入列；大对象整体 put
    const snapshot = JSON.parse(JSON.stringify(graph)) as GraphDataset
    graphs.value.unshift(graph)
    ;(async () => {
      try {
        if (isLocalWorkspace()) await writeWorkbenchItem(db.graphs, snapshot)
        else await db.graphs.put(snapshot)
      } catch (error) {
        console.error('[graphs] 导入落盘失败', error)
      }
    })()
    return graph
  }

  return {
    graphs, loaded,
    load, byId,
    create, rename, remove,
    addNodeType, renameNodeType, setNodeTypeColor, removeNodeType, resolveOrCreateNodeTypes,
    addEdgeType, updateEdgeType, setEdgeTypeParam, removeEdgeType,
    setBgMatrix, setBgMatrixAll, setBgRadius,
    addNode, updateNode, removeNode,
    addEdge, removeEdge,
    importDataset,
  }
})
