import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidataset-unit-'))
const nodeRequire = createRequire(import.meta.url)

await build({
    entryPoints: [
        path.join(root, 'src/queryConsoleHtml.ts'),
        path.join(root, 'src/datasetsView.ts'),
        path.join(root, 'src/xlsxExport.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    outdir: tempDir,
    logLevel: 'silent',
})

const moduleApi = nodeRequire('node:module')
const originalResolveFilename = moduleApi._resolveFilename
const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')
fs.writeFileSync(
    mockVscodePath,
    `
    module.exports = {
      TreeItem: class { constructor(l, s) { this.label = l; this.collapsibleState = s } },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
      ThemeIcon: class { constructor(id) { this.id = id } },
      EventEmitter: class { get event() { return () => ({ dispose() {} }) } fire() {} },
    }
    `,
)
moduleApi._resolveFilename = function (req, ...rest) {
    if (req === 'vscode') return fs.realpathSync(mockVscodePath)
    return originalResolveFilename.apply(this, [req, ...rest])
}

const req = createRequire(path.join(tempDir, 'anchor.js'))
const { buildQueryConsoleHtml, QUERY_CONSOLE_PRESETS } = req('./queryConsoleHtml.js')
const { collectSidebarRootNodes, PRIMARY_DB_CATEGORIES, LEGACY_BUCKET_CATEGORIES, DatasetsView, loadDatasetFromApi } = req('./datasetsView.js')
const { createXlsxFromTable, queryResultToTableDataset, formatLiveTableDirective } = req('./xlsxExport.js')

test.after(() => {
    moduleApi._resolveFilename = originalResolveFilename
    fs.rmSync(tempDir, { recursive: true, force: true })
})

test('queryConsoleHtml enforces strict CSP, nonce, HTML escaping, and zero inline handlers', () => {
    const html = buildQueryConsoleHtml('nonce-xyz')
    assert.ok(html.includes("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-nonce-xyz'"))
    assert.ok(html.includes('<script nonce="nonce-xyz">'))
    assert.ok(html.includes('<title>UniData 查询控制台 (SQL / openCypher)</title>'))
    assert.ok(html.includes('<span class="qc-title">UniData 查询控制台</span>'))
    const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')
    assert.equal(/\son[a-z]+\s*=/i.test(markupOnly), false)
    const xssAttempt = buildQueryConsoleHtml('a" onclick="alert(1)')
    assert.equal(xssAttempt.includes('onclick="alert(1)'), false)
    assert.ok(QUERY_CONSOLE_PRESETS.some(p => p.mode === 'sql'))
    assert.ok(QUERY_CONSOLE_PRESETS.some(p => p.mode === 'cypher'))
})

test('datasetsView focuses root on TableDB + GraphDB and collapses legacy non-DB buckets', async () => {
    assert.deepEqual([...PRIMARY_DB_CATEGORIES], ['tables', 'graphs'])
    assert.deepEqual([...LEGACY_BUCKET_CATEGORIES], ['literature', 'web', 'materials', 'docs', 'code', 'mixed'])

    const cleanRoots = await collectSidebarRootNodes({
        listVirtualFolders: async () => [],
        listCategory: async () => [],
    })
    assert.equal(cleanRoots.length, 2)
    assert.equal(cleanRoots[0].category, 'tables')
    assert.equal(cleanRoots[1].category, 'graphs')

    const legacyRoots = await collectSidebarRootNodes({
        listVirtualFolders: async () => [],
        listCategory: async (cat) =>
            cat === 'web'
                ? [{ kind: 'item', category: 'web', id: 'w1', name: 'Clip', ref: 'web/w1', mtime: 1 }]
                : [],
    })
    assert.equal(legacyRoots.length, 3)
    const legacyGroup = legacyRoots[2]
    assert.equal(legacyGroup.kind, 'legacyArchiveGroup')
    assert.equal(legacyGroup.count, 1)

    const view = new DatasetsView()
    const groupItem = view.getTreeItem(legacyGroup)
    assert.equal(groupItem.contextValue, 'unidataset.legacyArchiveGroup')
    assert.equal(groupItem.collapsibleState, 1)
    const children = await view.getChildren(legacyGroup)
    assert.equal(children.length, 1)
    assert.equal(view.getTreeItem(children[0]).contextValue, 'unidataset.legacyItem')
})

test('xlsxExport creates valid OOXML workbook and live-table directives', () => {
    const tbl = queryResultToTableDataset({
        id: 'bench_1',
        name: 'Benchmark',
        columns: ['metric', 'score'],
        rows: [['latency', 4.2]],
    })
    const buf = createXlsxFromTable('Benchmark', [['metric', 'score'], ['latency', '4.2']])
    assert.equal(buf.subarray(0, 2).toString('ascii'), 'PK')
    assert.ok(buf.includes('xl/workbook.xml'))
    assert.ok(buf.includes('xl/worksheets/sheet1.xml'))
    assert.equal(tbl.id, 'bench_1')
    assert.equal(
        formatLiveTableDirective('bench_1', 'Benchmark'),
        ':::live-table{src="unidataset://tables/bench_1" caption="Benchmark"}\n:::',
    )
})

test('migrateToUniMaterials is wired to materials.migrateLegacyDatasets and unimaterials.openWorkbench', () => {
    const extSrc = fs.readFileSync(path.join(root, 'src/extension.ts'), 'utf8')
    assert.ok(extSrc.includes("registerCommand('unidataset.migrateToUniMaterials'"))
    assert.ok(extSrc.includes('materials.migrateLegacyDatasets'))
    assert.ok(extSrc.includes("'literature', 'web', 'materials'"))
    assert.ok(extSrc.includes("executeCommand('unimaterials.openWorkbench')"))
})

test('no colored Unicode emojis exist in vscode-unidataset source, manifest, README, or tests', () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u
    const dirs = ['src', 'scripts', 'tests']
    for (const d of dirs) {
        for (const f of fs.readdirSync(path.join(root, d))) {
            const p = path.join(root, d, f)
            const txt = fs.readFileSync(p, 'utf8')
            assert.equal(emojiRe.test(txt), false, `Colored emoji found in ${d}/${f}`)
        }
    }
    for (const f of ['package.json', 'README.md']) {
        const txt = fs.readFileSync(path.join(root, f), 'utf8')
        assert.equal(emojiRe.test(txt), false, `Colored emoji found in ${f}`)
    }
})

test('loadDatasetFromApi forwards includeTensor when requested', async () => {
    let seenParams = null
    const loaded = await loadDatasetFromApi(
        {
            read: async (params) => {
                seenParams = params
                return {
                    id: params.id,
                    tensorBinding: { revision: 1, elements: [{ rowId: 'r1', columnId: 'c1', elementId: 'el-1' }] },
                }
            },
            list: async () => [],
        },
        'tables',
        'tab-1',
        true,
    )
    assert.deepEqual(seenParams, { category: 'tables', id: 'tab-1', includeTensor: true })
    assert.equal(loaded?.tensorBinding?.elements?.[0]?.elementId, 'el-1')
})
