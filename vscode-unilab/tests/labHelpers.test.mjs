import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

let tempDir
let helpers

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unilab-unit-'))
  await build({
    entryPoints: [path.join(root, 'src', 'labHelpers.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'labHelpers.js'))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('CSP, HTML escaping, and rich HTML sanitization', () => {
  it('escapes HTML special characters and builds strict CSP', () => {
    assert.equal(helpers.escapeHtml('a&b"c\'<d>'), 'a&amp;b&quot;c&#39;&lt;d&gt;')
    const csp = helpers.buildWebviewCsp('vscode-webview://abc', 'nonce-123')
    assert.equal(
      csp,
      "default-src 'none'; img-src vscode-webview://abc data:; style-src vscode-webview://abc 'unsafe-inline'; script-src 'nonce-nonce-123';",
    )
  })

  it('strips scripts, iframes, inline handlers, and javascript: URIs in sanitizeHtmlPreview', () => {
    const dirty = '<div>Hello</div><script>alert(1)</script><iframe src="https://evil"></iframe><a href="javascript:alert(2)" onclick="steal()">link</a>'
    const clean = helpers.sanitizeHtmlPreview(dirty)
    assert.ok(!clean.includes('<script'))
    assert.ok(!clean.includes('<iframe'))
    assert.ok(!clean.includes('onclick='))
    assert.ok(!clean.includes('javascript:'))
    assert.ok(clean.includes('<div>Hello</div>'))
    assert.ok(clean.includes('blocked:alert(2)'))
  })
})

describe('Formatting, trace filtering, and sorting', () => {
  it('formats durations, percentages, and timestamps cleanly', () => {
    assert.equal(helpers.formatDurationMs(undefined), '-')
    assert.equal(helpers.formatDurationMs(0.456), '0.46 ms')
    assert.equal(helpers.formatDurationMs(124.7), '125 ms')
    assert.equal(helpers.formatDurationMs(2345), '2.35 s')
    assert.equal(helpers.formatPercent(0.952), '95.2%')
    assert.equal(helpers.formatPercent(88.4), '88.4%')
    assert.equal(helpers.formatTimestamp(0), '-')
    assert.match(helpers.formatTimestamp(Date.UTC(2026, 0, 1, 12, 5, 9)), /^\d{2}:\d{2}:\d{2}$/)
  })

  it('builds LabTraceFilter and ignores invalid source values', () => {
    const f = helpers.buildTraceFilter({
      source: 'ptc',
      ok: 'false',
      agentName: '  ResearchWorker ',
      search: ' numpy ',
      limit: 50,
    })
    assert.deepEqual(f, {
      source: 'ptc',
      ok: false,
      agentName: 'ResearchWorker',
      search: 'numpy',
      limit: 50,
      order: 'desc',
    })

    const f2 = helpers.buildTraceFilter({ source: 'invalid', ok: '' })
    assert.equal('source' in f2, false)
    assert.equal('ok' in f2, false)
    assert.equal(f2.limit, 200)
  })

  it('sorts trace records by duration, status, toolName, and timestamp', () => {
    const traces = [
      { id: '1', timestamp: 100, source: 'ptc', toolName: 'zeta', durationMs: 50, ok: true, createdAt: 100 },
      { id: '2', timestamp: 200, source: 'mcp', toolName: 'alpha', durationMs: 120, ok: false, createdAt: 200 },
      { id: '3', timestamp: 150, source: 'notebook', toolName: 'beta', durationMs: 10, ok: true, createdAt: 150 },
    ]
    assert.deepEqual(helpers.sortTraces(traces, 'durationMs', 'desc').map((t) => t.id), ['2', '1', '3'])
    assert.deepEqual(helpers.sortTraces(traces, 'toolName', 'asc').map((t) => t.id), ['2', '3', '1'])
    assert.deepEqual(helpers.sortTraces(traces, 'ok', 'asc').map((t) => t.id), ['2', '1', '3'])
  })
})

describe('Notebook document & cell output helpers', () => {
  it('normalizes notebook relPaths and creates valid empty nbformat v4.5 notebooks', () => {
    assert.equal(helpers.normalizeNotebookRelPath('exp1'), 'exp1.ipynb')
    assert.equal(helpers.normalizeNotebookRelPath('/lab\\demo.ipynb'), 'lab/demo.ipynb')
    assert.equal(helpers.normalizeNotebookRelPath('   '), 'unilab-notebook.ipynb')

    const nb = helpers.createEmptyNotebook('Demo', 'python')
    assert.equal(nb.nbformat, 4)
    assert.equal(nb.nbformatMinor, 5)
    assert.equal(nb.cells.length, 2)
    assert.equal(nb.cells[0].cellType, 'markdown')
    assert.equal(nb.cells[1].cellType, 'code')
  })

  it('converts LabExecuteCellResult into notebook cell outputs cleanly', () => {
    const nb = helpers.createEmptyNotebook('Demo', 'python')
    const updated = helpers.applyExecuteCellResultToNotebook(nb, 1, {
      ok: true,
      sessionId: 'sess-1',
      executionCount: 3,
      stdout: 'hello\n',
      stderr: '',
      output: '42',
      richOutputs: [{ mimeType: 'image/png', data: 'AAAA' }],
      durationMs: 18,
    })
    assert.equal(updated.cells[1].executionCount, 3)
    assert.equal(updated.cells[1].outputs.length, 2)
    assert.equal(updated.cells[1].outputs[0].outputType, 'stream')
    assert.equal(updated.cells[1].outputs[1].outputType, 'execute_result')
    assert.equal(updated.cells[1].outputs[1].data['image/png'], 'AAAA')
  })
})

describe('Pure inline SVG chart builders', () => {
  it('renders empty and populated time-series and horizontal bar SVGs safely', () => {
    const emptyTs = helpers.buildTimeSeriesSvg(null)
    assert.ok(emptyTs.startsWith('<svg '))
    assert.ok(emptyTs.includes('No time-series buckets available'))

    const ts = helpers.buildTimeSeriesSvg({
      totalCalls: 10,
      successCalls: 8,
      errorCalls: 2,
      successRate: 0.8,
      avgDurationMs: 42,
      p50DurationMs: 30,
      p95DurationMs: 110,
      byTool: [],
      byAgent: [],
      bySource: [],
      timeSeries: [
        { bucketStartTs: 1000, label: '10:00', totalCalls: 6, errorCalls: 1, avgDurationMs: 40 },
        { bucketStartTs: 2000, label: '10:05', totalCalls: 4, errorCalls: 1, avgDurationMs: 45 },
      ],
      slowestCalls: [],
      recentErrors: [],
    })
    assert.ok(ts.includes('<polyline'))
    assert.ok(ts.includes('10:00'))
    assert.ok(ts.includes('10:05'))

    const bars = helpers.buildHorizontalBarsSvg(
      [{ label: 'tool<xss>', value: 12, secondaryValue: 2, sublabel: '40 ms' }],
      'Tools',
    )
    assert.ok(bars.startsWith('<svg '))
    assert.ok(!bars.includes('<xss>'))
    assert.ok(bars.includes('tool&lt;xss&gt;'))
  })

  it('computes 2D diverging bar layout math and renders positive green / negative red SVG bars', () => {
    const emptySvg = helpers.buildDivergingBarSvg(null)
    assert.ok(emptySvg.startsWith('<svg '))
    assert.ok(emptySvg.includes('暂无修改数据'))

    const report = {
      days: 7,
      buckets: [
        { date: '2026-11-24', label: '11-24', added: 20, deleted: 5, net: 15, events: 3 },
        { date: '2026-11-25', label: '11-25', added: 0, deleted: 10, net: -10, events: 2 },
        { date: '2026-11-26', label: '11-26', added: 0, deleted: 0, net: 0, events: 0 },
      ],
      totals: { added: 20, deleted: 15, net: 5 },
    }
    const layout = helpers.computeDivergingBarLayout(report, 600, 200)
    assert.equal(layout.maxAbs, 20)
    assert.equal(layout.bars.length, 3)

    const [b0, b1, b2] = layout.bars
    // Positive bar extends upward above midY
    assert.ok(b0.posH > 0)
    assert.equal(b0.posY + b0.posH, layout.midY)
    // Negative bar extends downward below midY
    assert.ok(b0.negH > 0)
    assert.equal(b0.negY, layout.midY)
    assert.ok(b0.posH > b0.negH)
    assert.equal(b0.tooltip, '2026-11-24 · +20 / -5 (净变化 +15)')

    assert.equal(b1.posH, 0)
    assert.ok(b1.negH > 0)
    assert.equal(b1.tooltip, '2026-11-25 · +0 / -10 (净变化 -10)')

    assert.equal(b2.posH, 0)
    assert.equal(b2.negH, 0)

    const svg = helpers.buildDivergingBarSvg(report, 600, 200)
    assert.ok(svg.startsWith('<svg '))
    assert.ok(svg.includes('--vscode-charts-green'))
    assert.ok(svg.includes('--vscode-charts-red'))
    assert.ok(svg.includes('+20'))
    assert.ok(svg.includes('-20'))
    assert.ok(svg.includes('11-24'))
    assert.ok(svg.includes('净变化 +15'))
  })
})

describe('Kernel validation and policy badge helpers', () => {
  it('validates kernel IDs, parses args, and formats policy badges', () => {
    assert.equal(helpers.validateKernelId('python-default'), true)
    assert.equal(helpers.validateKernelId('py3-ml-01'), true)
    assert.equal(helpers.validateKernelId(''), false)
    assert.equal(helpers.validateKernelId('-bad'), false)
    assert.equal(helpers.validateKernelId('Upper_Case'), false)

    assert.deepEqual(helpers.parseKernelArgs('-u, --isolated  -O'), ['-u', '--isolated', '-O'])
    assert.deepEqual(helpers.parseKernelArgs('   '), [])

    assert.deepEqual(
      helpers.formatKernelPolicyBadges({
        persistentSession: true,
        allowBash: true,
        allowNetwork: true,
        allowFileWrite: true,
      }),
      ['持久', 'Bash 开'],
    )
    assert.deepEqual(
      helpers.formatKernelPolicyBadges({
        persistentSession: false,
        allowBash: false,
        allowNetwork: false,
        allowFileWrite: false,
      }),
      ['无状态', 'Bash 关'],
    )
    assert.deepEqual(
      helpers.formatKernelPolicyBadges({
        enabled: false,
        persistentSession: true,
        allowBash: true,
        allowNetwork: true,
        allowFileWrite: true,
      }),
      ['已禁用', '持久', 'Bash 开'],
    )
  })
})

it('packages only approved fixed cell coordinates and drops the source',()=>{
    const ref = {projectId:'p', tensorId:'book', elementId:'id', revision:1}
    const cell = {cellType:'code',source:'private',metadata:{unionCell:{...ref,code:'hidden'}}}
    assert.deepEqual(helpers.pinnedCell(cell),ref)
    assert.throws(()=>helpers.pinnedCell({...cell,cellType:'raw'}))
    assert.throws(()=>helpers.pinnedCell({...cell,metadata:{}}))
    assert.throws(()=>helpers.pinnedCell({...cell,metadata:{unionCell:{...ref,revision:'live'}}}))
})

describe('Pinned revision validation and local shell bypass guard', () => {
  it('validates pinned js/javascript cells and rejects live/non-code/unsupported languages', () => {
    const valid = helpers.validatePinnedLabCell({
      projectId: 'p1',
      tensorId: 'book',
      elementId: 'cell-1',
      revision: 2,
      formatKind: 'code',
      language: 'js',
    })
    assert.deepEqual(valid, {
      projectId: 'p1',
      tensorId: 'book',
      elementId: 'cell-1',
      revision: 2,
      language: 'js',
    })

    assert.throws(
      () => helpers.validatePinnedLabCell({ projectId: 'p1', tensorId: 'book', elementId: 'c', revision: 'live', formatKind: 'code', language: 'javascript' }),
      (err) => err.code === 'PINNED_REVISION_REQUIRED',
    )
    assert.throws(
      () => helpers.validatePinnedLabCell({ projectId: 'p1', tensorId: 'book', elementId: 'c', revision: 0, formatKind: 'code', language: 'javascript' }),
      (err) => err.code === 'PINNED_REVISION_REQUIRED',
    )
    assert.throws(
      () => helpers.validatePinnedLabCell({ projectId: 'p1', tensorId: 'book', elementId: 'c', revision: 1, formatKind: 'code', language: 'python' }),
      (err) => err.code === 'UNSUPPORTED_LANGUAGE',
    )
    assert.throws(
      () => helpers.validatePinnedLabCell({ projectId: 'p1', tensorId: 'book', elementId: 'c', revision: 1, formatKind: 'markdown', language: 'javascript' }),
      (err) => err.code === 'INVALID_INPUT',
    )
  })

  it('rejects any local shell/terminal bypass with FORBIDDEN', () => {
    assert.throws(
      () => helpers.rejectLocalShellBypass('bash -c id'),
      (err) => err.code === 'FORBIDDEN',
    )
  })
})
