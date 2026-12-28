/**
 * UniData (vscode-unidataset) 打包激活与 Phase M3 适配验证脚本：
 * 1. 将 esbuild 产物 dist/extension.js 复制到隔离临时目录（阻断 @uni/* 外部解析），
 *    验证导出 activate / deactivate、成功激活且 package.json 声明的全部 19 个命令均已注册；
 * 2. 验证 O(1) loadDatasetFromApi（优先 dataset.read / NOT_FOUND / 旧版服务端降级 dataset.list）；
 * 3. 验证 Pointer Kernel 命令辅助函数（resolvePointerTarget / formatPointerQueryMarkdown / formatPointerDecomposeMarkdown）；
 * 4. 验证 Phase M3 聚焦侧边栏（TableDB + GraphDB 主分类 + 按需折叠旧桶归档）与 .xlsx / UniOffice 活块导出。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distExtension = path.join(root, 'dist', 'extension.js')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const MOCK_VSCODE_SOURCE = [
  "'use strict'",
  'const registeredCommands = new Map()',
  'const registeredTreeViews = []',
  'const registeredCustomEditors = []',
  'const registeredContentProviders = []',
  'class EventEmitter {',
  '  constructor() { this.listeners = new Set() }',
  '  get event() {',
  '    const self = this',
  '    return (l) => { self.listeners.add(l); return { dispose: () => self.listeners.delete(l) } }',
  '  }',
  '  fire(d) { for (const l of Array.from(this.listeners)) l(d) }',
  '  dispose() { this.listeners.clear() }',
  '}',
  'class Disposable { constructor(fn) { this.fn = fn } dispose() { if (typeof this.fn === "function") this.fn() } }',
  'class ThemeIcon { constructor(id) { this.id = id } }',
  'class ThemeColor { constructor(id) { this.id = id } }',
  'class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state } }',
  'class Uri {',
  '  constructor(raw) { this.raw = raw; const m = /^([^:]+):([^?#]*)(?:\\?([^#]*))?/.exec(raw) || []; this.scheme = m[1] || ""; this.path = m[2] || ""; this.query = m[3] || "" }',
  '  toString() { return this.raw }',
  '  static parse(raw) { return new Uri(raw) }',
  '  static file(fsPath) { return new Uri("file://" + fsPath) }',
  '}',
  'const commands = {',
  '  registerCommand: (id, cb) => { registeredCommands.set(id, cb); return new Disposable(() => registeredCommands.delete(id)) },',
  '  executeCommand: async () => undefined,',
  '}',
  'const env = {',
  '  clipboard: { writeText: async () => undefined, readText: async () => "" },',
  '}',
  'const window = {',
  '  createTreeView: (id) => { registeredTreeViews.push(id); return new Disposable() },',
  '  createStatusBarItem: () => ({ name: "", text: "", tooltip: "", command: undefined, backgroundColor: undefined, show() {}, hide() {}, dispose() {} }),',
  '  registerCustomEditorProvider: (viewType) => { registeredCustomEditors.push(viewType); return new Disposable() },',
  '  createWebviewPanel: () => ({ webview: { html: "", postMessage: async () => true, onDidReceiveMessage: () => new Disposable() }, onDidDispose: () => new Disposable(), reveal() {}, dispose() {} }),',
  '  tabGroups: { onDidChangeTabs: () => new Disposable() },',
  '  onDidChangeActiveTextEditor: () => new Disposable(),',
  '  createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),',
  '  showInformationMessage: async () => undefined,',
  '  showWarningMessage: async () => undefined,',
  '  showErrorMessage: async () => undefined,',
  '  showQuickPick: async () => undefined,',
  '  showInputBox: async () => undefined,',
  '  showSaveDialog: async () => undefined,',
  '  showTextDocument: async () => undefined,',
  '  withProgress: async (_opts, task) => task({}),',
  '}',
  'const workspace = {',
  '  workspaceFolders: [],',
  '  fs: { writeFile: async () => undefined },',
  '  getConfiguration: () => ({ get: (_k, d) => d, update: async () => undefined }),',
  '  registerTextDocumentContentProvider: (scheme) => { registeredContentProviders.push(scheme); return new Disposable() },',
  '  onDidChangeConfiguration: () => new Disposable(),',
  '  openTextDocument: async (uri) => ({ uri }),',
  '}',
  'module.exports = {',
  '  EventEmitter, Disposable, ThemeIcon, ThemeColor, TreeItem, Uri,',
  '  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },',
  '  StatusBarAlignment: { Left: 1, Right: 2 },',
  '  ConfigurationTarget: { Global: 1, Workspace: 2 },',
  '  ProgressLocation: { Notification: 15 },',
  '  ViewColumn: { Active: -1 },',
  '  commands, env, window, workspace,',
  '  __hooks: { registeredCommands, registeredTreeViews, registeredCustomEditors, registeredContentProviders },',
  '}',
].join('\n')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidataset-bundle-verify-'))
const nodeRequire = createRequire(import.meta.url)
const moduleApi = nodeRequire('node:module')
const originalResolveFilename = moduleApi._resolveFilename

let failures = 0
function check(name, cond) {
  if (cond) console.log(`  PASS  ${name}`)
  else {
    failures++
    console.log(`  FAIL  ${name}`)
  }
}

try {
  console.log('\n[A] Bundle 自包含加载与全量命令注册校验')
  check('dist/extension.js 存在', fs.existsSync(distExtension))
  const bundleSrc = fs.readFileSync(distExtension, 'utf8')
  check('bundle 零 require("@uni/*") 残留', !/require\((['"])@uni\//.test(bundleSrc))

  const isolatedExt = path.join(tempDir, 'extension.js')
  const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')
  fs.copyFileSync(distExtension, isolatedExt)
  fs.writeFileSync(mockVscodePath, MOCK_VSCODE_SOURCE)
  const mockVscodeReal = fs.realpathSync(mockVscodePath)

  moduleApi._resolveFilename = function patchedResolve(request, ...rest) {
    if (request === 'vscode') return mockVscodeReal
    if (request === '@uni/gateway-client' || request.startsWith('@uni/')) {
      throw Object.assign(new Error(`Cannot find module '${request}'`), { code: 'MODULE_NOT_FOUND' })
    }
    return originalResolveFilename.apply(this, [request, ...rest])
  }

  const reqFromTemp = createRequire(path.join(tempDir, 'anchor.js'))
  const ext = reqFromTemp('./extension.js')
  check('bundle 导出 activate() 与 deactivate()', typeof ext.activate === 'function' && typeof ext.deactivate === 'function')

  const subscriptions = []
  ext.activate({ subscriptions })
  const hooks = reqFromTemp('./mockVscode.cjs').__hooks

  const declared = pkg.contributes.commands.map(c => c.command)
  const missing = declared.filter(id => !hooks.registeredCommands.has(id))
  check(`全部 ${declared.length} 个声明命令均已注册（缺失: ${missing.join(', ') || '无'}）`, declared.length === 19 && missing.length === 0)
  check('注册 Phase M3 新命令（openQueryConsole / migrateToUniMaterials / exportTableToUniOffice）',
    hooks.registeredCommands.has('unidataset.openQueryConsole') &&
    hooks.registeredCommands.has('unidataset.migrateToUniMaterials') &&
    hooks.registeredCommands.has('unidataset.exportTableToUniOffice'))
  check('注册 unidataset.queryPointer 与 unidataset.decomposePointer',
    hooks.registeredCommands.has('unidataset.queryPointer') &&
    hooks.registeredCommands.has('unidataset.decomposePointer'))
  check('注册 unidataset 与 unidata-pointer 双虚拟文档 scheme',
    hooks.registeredContentProviders.includes('unidataset') &&
    hooks.registeredContentProviders.includes('unidata-pointer'))
  check('注册自定义编辑器与数据集侧边栏树',
    hooks.registeredCustomEditors.includes('unidataset.dataset-editor') &&
    hooks.registeredTreeViews.includes('unidataset.datasets'))

  await new Promise(r => setTimeout(r, 30))
  ext.deactivate()
  for (const s of subscriptions) {
    if (s && typeof s.dispose === 'function') s.dispose()
  }

  console.log('\n[B] O(1) dataset.read 优先读取与旧版服务端降级 + Pointer 格式化行为校验')
  await build({
    entryPoints: [
      path.join(root, 'src/datasetsView.ts'),
      path.join(root, 'src/pointerCommands.ts'),
      path.join(root, 'src/xlsxExport.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    outdir: tempDir,
    logLevel: 'silent',
  })

  const {
    loadDatasetFromApi,
    collectSidebarRootNodes,
    DatasetsView,
    PRIMARY_DB_CATEGORIES,
    LEGACY_BUCKET_CATEGORIES,
  } = reqFromTemp('./datasetsView.js')
  const {
    POINTER_QUERY_PRESETS,
    resolvePointerTarget,
    formatPointerQueryMarkdown,
    formatPointerDecomposeMarkdown,
  } = reqFromTemp('./pointerCommands.js')
  const {
    createXlsxFromTable,
    tableDatasetToSheetMatrix,
    queryResultToTableDataset,
    formatLiveTableDirective,
  } = reqFromTemp('./xlsxExport.js')

  let listCalls = 0
  let readCalls = 0
  const hit = await loadDatasetFromApi(
    {
      read: async ({ category, id }) => {
        readCalls++
        return { id, category, name: 'DirectHit' }
      },
      list: async () => {
        listCalls++
        return []
      },
    },
    'tables',
    'kpi_1',
  )
  check('O(1) dataset.read 命中且零 list 扫描', hit?.name === 'DirectHit' && readCalls === 1 && listCalls === 0)

  listCalls = 0
  const miss = await loadDatasetFromApi(
    {
      read: async () => {
        throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' })
      },
      list: async () => {
        listCalls++
        return [{ id: 'other' }]
      },
    },
    'tables',
    'missing_id',
  )
  check('dataset.read 返回 NOT_FOUND 时直接返回 undefined（不扫描 list）', miss === undefined && listCalls === 0)

  listCalls = 0
  const fallback = await loadDatasetFromApi(
    {
      read: async () => {
        throw Object.assign(new Error('method not found'), { code: 'METHOD_NOT_FOUND' })
      },
      list: async () => {
        listCalls++
        return [{ id: 'a' }, { meta: { id: 'papers', title: 'Zotero' } }]
      },
    },
    'literature',
    'papers',
  )
  check('旧版服务端 METHOD_NOT_FOUND 自动回退 dataset.list 精确过滤', fallback?.meta?.title === 'Zotero' && listCalls === 1)

  listCalls = 0
  let netThrown = false
  try {
    await loadDatasetFromApi(
      {
        read: async () => {
          throw Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' })
        },
        list: async () => {
          listCalls++
          return []
        },
      },
      'tables',
      'x',
    )
  } catch {
    netThrown = true
  }
  check('NETWORK_ERROR 直接上抛且不触发二次 list', netThrown && listCalls === 0)

  check('数据集项拼装 unidataset://<category>/<id>',
    resolvePointerTarget({ kind: 'item', category: 'tables', id: 'kpi', name: 'KPI', ref: 'tables/kpi', mtime: 1 })?.idOrAlias === 'unidataset://tables/kpi')
  check('虚拟文件夹项拼装 unidataset://<category>/<id>',
    resolvePointerTarget({ kind: 'virtualFolderItem', folderId: 'group-a', category: 'graphs', id: 'g1', name: 'G', systemFolder: false, mtime: 1 })?.idOrAlias === 'unidataset://graphs/g1')
  check('虚拟文件夹拼装 unidataset://folder/<folderId>',
    resolvePointerTarget({ kind: 'virtualFolder', id: 'group-a', name: 'group-a', system: false, count: 2 })?.idOrAlias === 'unidataset://folder/group-a')
  check('显式 Pointer ID / 别名字符串原样保留',
    resolvePointerTarget('  ptr:01TEST123  ')?.idOrAlias === 'ptr:01TEST123')

  check('预设模板同时包含 Cypher 与 SQL 示例',
    POINTER_QUERY_PRESETS.some(p => p.paradigm === 'cypher' && p.query.includes('MATCH (n) RETURN n.id, n.kind, n.label LIMIT 20')) &&
    POINTER_QUERY_PRESETS.some(p => p.paradigm === 'sql' && p.query.includes('SELECT id, kind, label FROM nodes LIMIT 20')) &&
    POINTER_QUERY_PRESETS.some(p => p.paradigm === 'sql' && p.query.includes('pointer_aliases')))

  const qMd = formatPointerQueryMarkdown({
    paradigm: 'cypher',
    query: 'MATCH (n) RETURN n.id, n.kind, n.label LIMIT 20',
    rows: [{ 'n.id': 'ptr:1', 'n.kind': 'dataset.tables', 'n.label': 'KPI' }],
    durationMs: 4,
    serverUrl: 'http://127.0.0.1:47290',
  })
  check('Cypher 报告包含表格预览与完整 JSON', qMd.includes('Pointer CYPHER 检索结果') && qMd.includes('dataset.tables') && qMd.includes('```json'))

  const dMd = formatPointerDecomposeMarkdown({
    idOrAlias: 'unidataset://folder/group-a',
    decomposed: {
      root: { id: 'ptr:folder1', kind: 'dataset.folder', label: 'group-a', props: { system: false }, contentHash: null, createdAt: 1, updatedAt: 2 },
      members: [
        {
          node: { id: 'ptr:tbl1', kind: 'dataset.tables', label: 'VaultTable', props: {}, contentHash: 'h1', createdAt: 1, updatedAt: 2 },
          orderIndex: 0,
          edgeId: 'e1',
          props: {},
        },
      ],
      internalEdges: [
        { id: 'ie1', srcId: 'ptr:tbl1', dstId: 'ptr:g1', relType: 'LINKS_TO', orderIndex: 0, props: {}, scopePointerId: 'ptr:folder1', createdAt: 1 },
      ],
    },
    whereUsed: [
      { id: 'ptr:doc1', kind: 'office.doc', label: 'Quarterly Report', props: {}, contentHash: 'h2', createdAt: 1, updatedAt: 3 },
    ],
    durationMs: 6,
  })
  check('Decompose/WhereUsed 报告完整包含根节点、成员、内部边与跨模态引用者',
    dMd.includes('ptr:folder1') &&
    dMd.includes('VaultTable') &&
    dMd.includes('LINKS_TO') &&
    dMd.includes('Quarterly Report'))

  console.log('\n[C] Phase M3 聚焦侧边栏与 UniOffice .xlsx / 活块导出校验')
  check('PRIMARY_DB_CATEGORIES 仅包含 tables / graphs',
    JSON.stringify(PRIMARY_DB_CATEGORIES) === JSON.stringify(['tables', 'graphs']) &&
    LEGACY_BUCKET_CATEGORIES.length === 6)

  // C1: 旧桶全空时，根节点不渲染旧桶分类也不渲染 legacyArchiveGroup
  const emptyLegacyRoots = await collectSidebarRootNodes({
    listVirtualFolders: async () => [{ kind: 'virtualFolder', id: 'group-a', name: 'group-a', system: false, count: 1 }],
    listCategory: async (cat) => cat === 'tables'
      ? [{ kind: 'item', category: 'tables', id: 't1', name: 'KPI', ref: 'tables/t1', mtime: 10 }]
      : [],
  })
  check('旧桶全空时仅渲染虚拟文件夹 + TableDB + GraphDB（无 legacyArchiveGroup）',
    emptyLegacyRoots.length === 3 &&
    emptyLegacyRoots[0].kind === 'virtualFolder' &&
    emptyLegacyRoots[1].kind === 'category' && emptyLegacyRoots[1].category === 'tables' &&
    emptyLegacyRoots[2].kind === 'category' && emptyLegacyRoots[2].category === 'graphs')

  // C2: 旧桶非空时，底部追加单个折叠节点 legacyArchiveGroup，子项只读可打开
  const withLegacyRoots = await collectSidebarRootNodes({
    listVirtualFolders: async () => [],
    listCategory: async (cat) => cat === 'literature'
      ? [{ kind: 'item', category: 'literature', id: 'papers', name: 'Zotero', ref: 'literature/papers', mtime: 5 }]
      : [],
  })
  const archiveGroup = withLegacyRoots.find(n => n.kind === 'legacyArchiveGroup')
  check('旧桶非空时底部出现单个 legacyArchiveGroup（且不出现顶层 literature 分类）',
    !!archiveGroup &&
    archiveGroup.count === 1 &&
    !withLegacyRoots.some(n => n.kind === 'category' && n.category === 'literature'))

  const view = new DatasetsView()
  const archiveTreeItem = view.getTreeItem(archiveGroup)
  const legacyChildItem = view.getTreeItem(archiveGroup.items[0])
  check('legacyArchiveGroup 默认折叠 + 正确标签与 contextValue',
    archiveTreeItem.label === '旧桶归档（已迁至 UniMaterials）' &&
    archiveTreeItem.collapsibleState === 1 &&
    archiveTreeItem.contextValue === 'unidataset.legacyArchiveGroup')
  check('legacyItem 可只读打开 (unidataset.openDataset) + contextValue 为 unidataset.legacyItem',
    legacyChildItem.contextValue === 'unidataset.legacyItem' &&
    legacyChildItem.command?.command === 'unidataset.openDataset')

  // C3: 查询结果转 TableDB + 活块指令 + .xlsx 导出 ZIP 结构验证
  const tblPayload = queryResultToTableDataset({
    id: 'sales_q4',
    name: 'Q4 营收表',
    columns: ['region', 'revenue'],
    rows: [['CN', 1200], ['US', 950]],
  })
  const matrix = tableDatasetToSheetMatrix(tblPayload)
  check('queryResultToTableDataset + tableDatasetToSheetMatrix 转换正确',
    matrix.sheetName === 'Q4 营收表' &&
    JSON.stringify(matrix.rows) === JSON.stringify([['region', 'revenue'], ['CN', '1200'], ['US', '950']]))

  const xlsxBuf = createXlsxFromTable(matrix.sheetName, matrix.rows)
  check('.xlsx 输出有效 PK ZIP 头且包含全部必需 OOXML 部件',
    xlsxBuf.subarray(0, 2).toString('ascii') === 'PK' &&
    xlsxBuf.includes('[Content_Types].xml') &&
    xlsxBuf.includes('xl/workbook.xml') &&
    xlsxBuf.includes('xl/sharedStrings.xml') &&
    xlsxBuf.includes('xl/worksheets/sheet1.xml') &&
    xlsxBuf.includes('xl/styles.xml'))

  check('formatLiveTableDirective 输出 UniOffice :::live-table 指令',
    formatLiveTableDirective('sales_q4', 'Q4 营收表') === ':::live-table{src="unidataset://tables/sales_q4" caption="Q4 营收表"}\n:::')
} finally {
  moduleApi._resolveFilename = originalResolveFilename
  fs.rmSync(tempDir, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? 'ALL BUNDLE & PHASE5 CHECKS PASSED' : failures + ' CHECKS FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
