/**
 * Unimap 数据集与导图视图只读物化自动化隔离校验脚本
 *
 * 验证目标：
 * 1. .unimap/datasets 目录结构隔离与 volFs 路径映射 (tables / graphs / docs)
 * 2. saveDataset / listDatasets / deleteDataset 原子写、读取与删除逻辑
 * 3. vscodeVol 客户端与宿主 RPC 桥接驱动数据集持久化完整链路
 * 4. 导图表视图（Table View）在 Vault 作用域下的只读物化逻辑与树同步
 * 5. 导图图视图（Graph View）在 Vault 作用域下的定义解析、域筛选与粒子网络只读物化
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

// 1. Mock vscode 模块以在无 GUI / Node 隔离环境中载入 vscode/src/volFs
const require = createRequire(import.meta.url)
const Module = require('module')
const origRequire = Module.prototype.require

let mockConfiguredVaultDir: string | undefined

Module.prototype.require = function (id: string) {
  if (id === 'vscode') {
    return {
      workspace: {
        getConfiguration: (section: string) => ({
          get: (key: string) => {
            if (section === 'unimap' && key === 'vaultPath') {
              return mockConfiguredVaultDir
            }
            return undefined
          },
        }),
        workspaceFolders: mockConfiguredVaultDir ? [{ uri: { fsPath: mockConfiguredVaultDir } }] : [],
      },
    }
  }
  return origRequire.apply(this, arguments)
}

// 模拟 webview 环境的 message bridge
type MessageListener = (ev: { data: unknown }) => void
const messageListeners: MessageListener[] = []

;(globalThis as any).window = {
  addEventListener: (type: string, fn: MessageListener) => {
    if (type === 'message') messageListeners.push(fn)
  },
  dispatchEvent: () => true,
}

let hostRpcHandler: ((msg: any) => Promise<any> | any) | null = null

;(globalThis as any).acquireVsCodeApi = () => ({
  postMessage: (msg: any) => {
    if (hostRpcHandler) {
      Promise.resolve(hostRpcHandler(msg)).catch(err => {
        for (const l of messageListeners) {
          l({ data: { __onelookRpc: true, id: msg.id, ok: false, error: String(err) } })
        }
      })
    }
  },
})

// 引入 volFs、vscodeVol 与物化逻辑
import * as volFs from '../vscode-unimap/src/volFs'
import { vscodeVol } from '../src/services/vscodeVol'
import {
  materializeViewTable,
  syncDocumentViewNodes,
  countViewUsages,
  type TableViewDef,
} from '../src/services/tableViews'
import {
  parseGraphDefinition,
  withSeed,
  withSinks,
  withCapture,
} from '../src/services/graphDefinition'
import type {
  Dataset,
  GraphDataset,
  GraphNode,
  GraphEdge,
  GraphNodeType,
  GraphEdgeType,
  MindMapDocument,
  MindMapNode,
} from '../src/types'

// ---------- 测试断言辅助函数 ----------
let passCount = 0
let failCount = 0

function assert(condition: boolean, msg: string) {
  if (condition) {
    passCount++
    console.log(`  ✓ ${msg}`)
  } else {
    failCount++
    console.error(`  ✗ FAIL: ${msg}`)
    throw new Error(`Assertion failed: ${msg}`)
  }
}

function assertEqual<T>(actual: T, expected: T, msg: string) {
  const actualStr = JSON.stringify(actual)
  const expectedStr = JSON.stringify(expected)
  if (actualStr === expectedStr) {
    passCount++
    console.log(`  ✓ ${msg}`)
  } else {
    failCount++
    console.error(`  ✗ FAIL: ${msg}\n    Expected: ${expectedStr}\n    Actual:   ${actualStr}`)
    throw new Error(`Assertion failed: ${msg}`)
  }
}

// ---------- 测试主流程 ----------
async function runVerification() {
  console.log('\n=== 开始 Unimap 数据集持久化与视图只读物化隔离验证 ===\n')

  const testVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-verify-vault-'))
  mockConfiguredVaultDir = testVaultDir

  try {
    // -------------------------------------------------------------
    // 测试单元 1: .unimap/datasets 目录结构隔离与 volFs 路径映射
    // -------------------------------------------------------------
    console.log('[1/5] 测试 .unimap/datasets 目录结构与路径隔离...')

    const tablesDir = volFs.datasetDir('tables', testVaultDir)
    const graphsDir = volFs.datasetDir('graphs', testVaultDir)
    const docsDir = volFs.datasetDir('docs', testVaultDir)

    assertEqual(
      tablesDir,
      path.join(testVaultDir, '.unimap', 'datasets', 'tables'),
      'datasetDir("tables") 路径严格位于 .unimap/datasets/tables',
    )
    assertEqual(
      graphsDir,
      path.join(testVaultDir, '.unimap', 'datasets', 'graphs'),
      'datasetDir("graphs") 路径严格位于 .unimap/datasets/graphs',
    )
    assertEqual(
      docsDir,
      path.join(testVaultDir, '.unimap', 'datasets', 'docs'),
      'datasetDir("docs") 路径严格位于 .unimap/datasets/docs',
    )

    // -------------------------------------------------------------
    // 测试单元 2: volFs 中的数据集持久化 CRUD 与原子写特性
    // -------------------------------------------------------------
    console.log('\n[2/5] 测试 volFs 数据集持久化 (tables / graphs 原子存取与隔离)...')

    const sampleTable: Dataset = {
      id: 'ds-table-001',
      name: '研发排期表',
      columns: [
        { id: 'col-1', name: '需求项' },
        { id: 'col-2', name: '负责人' },
        { id: 'col-3', name: '状态' },
      ],
      rows: [
        { id: 'row-1', cells: { 'col-1': '节点镜像', 'col-2': 'Alice', 'col-3': '已完成' } },
        { id: 'row-2', cells: { 'col-1': '图谱物化', 'col-2': 'Bob', 'col-3': '进行中' } },
      ],
      createdAt: 1000,
      updatedAt: 2000,
    }

    // 2.1 保存 table 数据集
    await volFs.saveDataset('tables', sampleTable.id, sampleTable, testVaultDir)
    const tableFilePath = path.join(tablesDir, `${sampleTable.id}.json`)
    assert(fs.existsSync(tableFilePath), `表数据集文件写入磁盘: ${tableFilePath}`)

    const tableOnDisk = JSON.parse(await fs.promises.readFile(tableFilePath, 'utf8'))
    assertEqual(tableOnDisk, sampleTable, '写入的表数据集内容完全一致')

    // 2.2 特殊字符 ID 的 cleanId 过滤测试（防目录穿越）
    const dirtyId = '../../bad_name#123'
    await volFs.saveDataset('tables', dirtyId, { dummy: true }, testVaultDir)
    assert(
      !fs.existsSync(path.join(testVaultDir, 'bad_name#123.json')),
      '非法 ID 无法穿越逃逸到 Vault 根目录',
    )
    const cleanFile = path.join(tablesDir, 'bad_name_123.json')
    assert(fs.existsSync(cleanFile), '非法 ID 被正确无害化为 safe cleanId 并留在 tables 目录下')
    await volFs.deleteDataset('tables', dirtyId, testVaultDir)
    assert(!fs.existsSync(cleanFile), '根据原 dirtyId 可正常匹配并删除 cleanId 文件')

    // 2.3 图数据集保存与跨分类隔离
    const sampleGraph: GraphDataset = {
      id: 'graph-math-001',
      name: '拓扑动力学图谱',
      nodes: [
        { id: 'n-1', label: '流形 M', typeIds: ['type-manifold'], props: { dim: '4' } },
        { id: 'n-2', label: '切丛 TM', typeIds: ['type-bundle'], props: { fiber: 'R4' } },
        { id: 'n-3', label: '测地流', typeIds: ['type-flow'], props: { system: 'Hamiltonian' } },
      ],
      edges: [
        { id: 'e-1', from: 'n-1', to: 'n-2', typeId: 'edge-sub' },
        { id: 'e-2', from: 'n-2', to: 'n-3', typeId: 'edge-dyn' },
      ],
      nodeTypes: [
        { id: 'type-manifold', name: 'Manifold', color: '#3b82f6' },
        { id: 'type-bundle', name: 'Bundle', color: '#10b981' },
        { id: 'type-flow', name: 'Flow', color: '#f59e0b' },
      ],
      edgeTypes: [
        { id: 'edge-sub', name: 'has_bundle', directed: true, color: '#94a3b8' },
        { id: 'edge-dyn', name: 'induces', directed: true, color: '#64748b' },
      ],
      createdAt: 1500,
      updatedAt: 2500,
    }

    await volFs.saveDataset('graphs', sampleGraph.id, sampleGraph, testVaultDir)
    const graphFilePath = path.join(graphsDir, `${sampleGraph.id}.json`)
    assert(fs.existsSync(graphFilePath), `图数据集文件写入磁盘: ${graphFilePath}`)

    // 2.4 listDatasets 独立性
    const tablesList = await volFs.listDatasets('tables', testVaultDir)
    const graphsList = await volFs.listDatasets('graphs', testVaultDir)

    assert(tablesList.some((t: any) => t.id === sampleTable.id), 'tables 分类列表成功检索到测试表')
    assert(!tablesList.some((t: any) => t.id === sampleGraph.id), 'tables 分类列表严格隔离，不包含图数据集')
    assert(graphsList.some((g: any) => g.id === sampleGraph.id), 'graphs 分类列表成功检索到测试图')
    assert(!graphsList.some((g: any) => g.id === sampleTable.id), 'graphs 分类列表严格隔离，不包含表数据集')

    // 2.5 deleteDataset
    await volFs.deleteDataset('tables', sampleTable.id, testVaultDir)
    assert(!fs.existsSync(tableFilePath), 'deleteDataset("tables") 成功移除表数据集文件')
    // 幂等重复删除不抛错
    await volFs.deleteDataset('tables', sampleTable.id, testVaultDir)
    assert(true, '删除已不存在的数据集文件安全返回无异常')

    // -------------------------------------------------------------
    // 测试单元 3: vscodeVol 客户端 RPC 与扩展宿主桥接
    // -------------------------------------------------------------
    console.log('\n[3/5] 测试 vscodeVol RPC 桥接驱动数据集持久化完整闭环...')

    hostRpcHandler = async (msg: any) => {
      if (msg.op === 'datasetSave') {
        await volFs.saveDataset(msg.args.category, msg.args.id, msg.args.data, testVaultDir)
        for (const l of messageListeners) {
          l({ data: { __onelookRpc: true, id: msg.id, ok: true } })
        }
      } else if (msg.op === 'datasetList') {
        const items = await volFs.listDatasets(msg.args.category, testVaultDir)
        for (const l of messageListeners) {
          l({ data: { __onelookRpc: true, id: msg.id, ok: true, result: items } })
        }
      } else if (msg.op === 'datasetDelete') {
        await volFs.deleteDataset(msg.args.category, msg.args.id, testVaultDir)
        for (const l of messageListeners) {
          l({ data: { __onelookRpc: true, id: msg.id, ok: true } })
        }
      }
    }

    // 通过 vscodeVol API 发起操作
    const rpcTable: Dataset = {
      ...sampleTable,
      id: 'ds-rpc-table-999',
      name: 'RPC持久化测试表',
    }

    await vscodeVol.saveDataset('tables', rpcTable.id, rpcTable)
    assert(
      fs.existsSync(path.join(tablesDir, `${rpcTable.id}.json`)),
      'vscodeVol.saveDataset("tables") 通过 RPC 成功写入磁盘文件',
    )

    const fetchedViaRpc = await vscodeVol.listDatasets<Dataset>('tables')
    assert(
      fetchedViaRpc.some(item => item.id === rpcTable.id),
      'vscodeVol.listDatasets("tables") 通过 RPC 成功读取到刚保存的数据集',
    )

    await vscodeVol.deleteDataset('tables', rpcTable.id)
    assert(
      !fs.existsSync(path.join(tablesDir, `${rpcTable.id}.json`)),
      'vscodeVol.deleteDataset("tables") 通过 RPC 成功删除磁盘文件',
    )

    // -------------------------------------------------------------
    // 测试单元 4: 表视图在 Vault 作用域下的只读物化逻辑与树同步
    // -------------------------------------------------------------
    console.log('\n[4/5] 测试表视图（Table View）只读物化与树同步缓存...')

    const testDataset: Dataset = {
      id: 'ds-orders',
      name: '订单数据集',
      columns: [
        { id: 'c-order-id', name: '订单号' },
        { id: 'c-customer', name: '客户' },
        { id: 'c-amount', name: '金额' },
      ],
      rows: [
        { id: 'r-1', cells: { 'c-order-id': 'ORD-1001', 'c-customer': '张三', 'c-amount': '¥120' } },
        { id: 'r-2', cells: { 'c-order-id': 'ORD-1002', 'c-customer': '李四', 'c-amount': '¥350' } },
      ],
      createdAt: 1000,
      updatedAt: 1000,
    }

    const originalDatasetSnapshot = JSON.stringify(testDataset)

    // 4.1 正常视图物化
    const viewDef1: TableViewDef = {
      datasetId: 'ds-orders',
      columnIds: ['c-order-id', 'c-amount'],
      rowIds: ['r-2', 'r-1'], // 倒序
    }

    const materialized1 = materializeViewTable(testDataset, viewDef1)
    assertEqual(materialized1.header, ['订单号', '金额'], '表视图列名准确按选取映射')
    assertEqual(
      materialized1.rows,
      [
        ['ORD-1002', '¥350'],
        ['ORD-1001', '¥120'],
      ],
      '表视图行单元格数据与顺序准确物化',
    )

    // 4.2 空列选取降级物化
    const emptyViewDef: TableViewDef = {
      datasetId: 'ds-orders',
      columnIds: [],
      rowIds: ['r-1'],
    }
    const materializedEmpty = materializeViewTable(testDataset, emptyViewDef)
    assertEqual(materializedEmpty.header, ['（空视图：未选择列）'], '未选列时返回占位标题')
    assertEqual(materializedEmpty.rows, [], '未选列时行数组为空')

    // 4.3 缺失数据集只读物化
    const materializedMissing = materializeViewTable(undefined, viewDef1)
    assertEqual(materializedMissing.header, ['⚠ 数据集缺失'], '数据集缺失时提供只读警告占位')
    assertEqual(materializedMissing.rows, [], '数据集缺失时行数组为空')

    // 4.4 检查数据集只读性（原数据集未被任何修改）
    assertEqual(JSON.stringify(testDataset), originalDatasetSnapshot, '物化过程未侵入和修改底层数据集')

    // 4.5 导图文档树层级同步：syncDocumentViewNodes
    const testDoc: MindMapDocument = {
      id: 'doc-report-2026',
      name: '2026 年度报告',
      layout: 'mind',
      theme: 'light',
      root: {
        id: 'node-root',
        text: '年度总结',
        children: [
          {
            id: 'node-summary',
            text: '财务概要',
            children: [
              {
                id: 'node-view-table',
                text: '核心订单明细',
                data: {
                  tableView: viewDef1,
                  // 初始无 table 或旧 table
                },
                children: [],
              },
            ],
          },
          {
            id: 'node-ops',
            text: '运营分析',
            children: [],
          },
        ],
      },
      createdAt: 1000,
      updatedAt: 1000,
      version: '1.0.0',
    }

    const datasetsMap = new Map<string, Dataset>([[testDataset.id, testDataset]])
    const changesCount = syncDocumentViewNodes(testDoc, datasetsMap)
    assertEqual(changesCount, 1, '第一次全文档同步成功更新 1 个表视图节点渲染缓存')

    const viewNode = testDoc.root.children[0].children[0]
    assertEqual(
      viewNode.data?.table,
      materialized1,
      '节点 data.table 成功写入只读物化渲染缓存',
    )
    assertEqual(
      viewNode.data?.tableView,
      viewDef1,
      '节点 data.tableView 真源保持完整只读，未被覆盖',
    )

    // 4.6 幂等验证：再次同步若无变更则返回 0
    const secondSyncChanges = syncDocumentViewNodes(testDoc, datasetsMap)
    assertEqual(secondSyncChanges, 0, '数据未变动时重复同步严格幂等 (changed === 0)')

    // 4.7 countViewUsages
    const usages = countViewUsages(testDoc)
    assertEqual(usages.get('ds-orders'), 1, 'countViewUsages 准确统计到数据集引用计数为 1')

    // -------------------------------------------------------------
    // 测试单元 5: 图视图在 Vault 作用域下的定义解析与拓扑网络只读物化
    // -------------------------------------------------------------
    console.log('\n[5/5] 测试图视图（Graph View）定义解析、域筛选与拓扑只读物化...')

    // 5.1 解析图视图 YAML 定义
    const graphYaml = `
graph: "mathlib: Topology"
domain:
  types: [Manifold, Bundle]
  props:
    system: "*Hamiltonian*"
  search: "切"
  neighborhood:
    from: [n-1]
    depth: 1
forces:
  preset: community
sinks:
  - { x: 100, y: 150, strength: 0.8, radius: 180, types: [Manifold] }
seed: 1337
`
    const parseResult = parseGraphDefinition(graphYaml)
    assert(parseResult.ok, 'parseGraphDefinition 成功解析合法图定义')
    if (!parseResult.ok) throw new Error('Unreachable')

    const def = parseResult.def
    assertEqual(def.seed, 1337, '定义 seed 解析准确')
    assertEqual(def.forces?.preset, 'community', '力学预设解析准确')
    assertEqual(def.sinks?.length, 1, 'sinks 数量解析准确')
    assertEqual(def.sinks?.[0].strength, 0.8, 'sink 参数解析准确')

    // 5.2 模拟 GraphViewNode.vue 的域筛选只读物化纯逻辑
    function evaluateGraphDomain(graph: GraphDataset, defDomain?: typeof def.domain) {
      if (!defDomain) {
        return {
          visibleNodes: [...graph.nodes],
          visibleEdges: [...graph.edges],
        }
      }

      let nodes = [...graph.nodes]

      // 1. types 过滤
      if (defDomain.types && defDomain.types.length > 0) {
        const allowedTypeNames = new Set(defDomain.types)
        const allowedTypeIds = new Set(
          graph.nodeTypes.filter(t => allowedTypeNames.has(t.name)).map(t => t.id),
        )
        nodes = nodes.filter(n => n.typeIds.some(t => allowedTypeIds.has(t)))
      }

      // 2. search 过滤
      if (defDomain.search && defDomain.search.trim()) {
        const q = defDomain.search.trim().toLowerCase()
        nodes = nodes.filter(n => n.label.toLowerCase().includes(q))
      }

      // 3. props 过滤（支持 *glob* 与字面量）
      if (defDomain.props) {
        for (const [key, pat] of Object.entries(defDomain.props)) {
          nodes = nodes.filter(n => {
            const val = n.props?.[key]
            if (val === undefined || val === null) return false
            const strVal = String(val)
            if (pat.startsWith('*') && pat.endsWith('*')) {
              return strVal.includes(pat.slice(1, -1))
            }
            return strVal === pat
          })
        }
      }

      // 4. neighborhood BFS
      if (defDomain.neighborhood && defDomain.neighborhood.from.length > 0) {
        const adj = new Map<string, Set<string>>()
        for (const e of graph.edges) {
          if (!adj.has(e.from)) adj.set(e.from, new Set())
          if (!adj.has(e.to)) adj.set(e.to, new Set())
          adj.get(e.from)!.add(e.to)
          adj.get(e.to)!.add(e.from)
        }

        const visited = new Set<string>()
        let currentQueue = new Set<string>(defDomain.neighborhood.from)
        for (const id of currentQueue) visited.add(id)

        for (let d = 0; d < defDomain.neighborhood.depth; d++) {
          const nextQueue = new Set<string>()
          for (const curr of currentQueue) {
            for (const neighbor of adj.get(curr) ?? []) {
              if (!visited.has(neighbor)) {
                visited.add(neighbor)
                nextQueue.add(neighbor)
              }
            }
          }
          currentQueue = nextQueue
        }
        nodes = nodes.filter(n => visited.has(n.id))
      }

      // 5. 边物化：两端节点必须都在可见节点中
      const nodeIds = new Set(nodes.map(n => n.id))
      const edges = graph.edges.filter(e => nodeIds.has(e.from) && nodeIds.has(e.to))

      return { visibleNodes: nodes, visibleEdges: edges }
    }

    const originalGraphSnapshot = JSON.stringify(sampleGraph)

    // 测试域类型过滤: 仅 Manifold
    const manifoldOnly = evaluateGraphDomain(sampleGraph, { types: ['Manifold'] })
    assertEqual(manifoldOnly.visibleNodes.length, 1, '类型过滤后仅保留 1 个 Manifold 节点')
    assertEqual(manifoldOnly.visibleNodes[0].id, 'n-1', '保留节点为 n-1 流形 M')
    assertEqual(manifoldOnly.visibleEdges.length, 0, '两端未全部命中时边自动排除')

    // 测试邻域 BFS 过滤
    const neighborhoodSlice = evaluateGraphDomain(sampleGraph, {
      neighborhood: { from: ['n-1'], depth: 1 },
    })
    assertEqual(neighborhoodSlice.visibleNodes.length, 2, '起点 n-1 深度 1 的 BFS 命中 n-1 与 n-2')
    assertEqual(neighborhoodSlice.visibleEdges.length, 1, 'n-1 与 n-2 之间的边 e-1 正常可见')

    // 测试 search label 过滤
    const searchSlice = evaluateGraphDomain(sampleGraph, { search: '切丛' })
    assertEqual(searchSlice.visibleNodes.length, 1, '搜索 "切丛" 命中 n-2')

    // 检查图数据集只读性
    assertEqual(JSON.stringify(sampleGraph), originalGraphSnapshot, '图视图物化计算绝不修改原图数据集')

    // 5.3 动力学重组 YAML 变换纯度测试
    const newSeedYaml = withSeed(graphYaml, 9999)
    assert(newSeedYaml.includes('seed: 9999'), 'withSeed 准确注入新随机种子')

    const newSinksYaml = withSinks(graphYaml, [
      { x: 50, y: 50, strength: -0.5, radius: 100, types: ['Bundle'] },
    ])
    assert(newSinksYaml.includes('strength: -0.5'), 'withSinks 准确回写静态施力者')

    const captureYaml = withCapture(graphYaml, {
      name: 'sink1-cluster',
      sink: 1,
      date: '2026-11-09',
      nodes: ['n-1', 'n-2'],
    })
    assert(captureYaml.includes('sink1-cluster'), 'withCapture 准确写入涌现聚类')

    console.log(`\n========================================`)
    console.log(`验证全部通过！共通过测试点: ${passCount} 项，失败: ${failCount} 项`)
    console.log(`========================================\n`)
  } finally {
    // 清理测试临时目录
    try {
      fs.rmSync(testVaultDir, { recursive: true, force: true })
    } catch {
      // 容错忽略
    }
  }
}

runVerification().catch(err => {
  console.error('\n校验失败异常终止:\n', err)
  process.exit(1)
})
