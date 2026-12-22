import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unisearch-test-'))
const require = createRequire(import.meta.url)

await build({
  entryPoints: [path.join(root, 'src', 'searchHelpers.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir: tempDir,
  logLevel: 'silent',
})

const {
  isLikelyUrl,
  normalizeOmniboxInput,
  renderSafeMarkdownToHtml,
  formatRelativeTime,
  filterSearchEvents,
  extractDomain,
  formatUrlDisplay,
  formatTabDisplayTitle,
  formatTabSubtitle,
  mergeRemoteTabsIntoLocal,
  resolveNextActiveTabId,
  mapClientToViewportCoords,
  computeCdpModifiers,
  resolveOmniboxToCdpUrl,
  mapDomMouseButtonToCdp,
  clampCdpViewportSize,
  extractBinaryBasename,
  clampDeviceScaleFactor,
  normalizeArtifactsResponse,
  computeRetinaCanvasSize,
  assertNoDirectNetworkBypass,
  validateSafeSearchUrl,
  queryOfflineIndex,
} = require(path.join(tempDir, 'searchHelpers.js'))

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

test('isLikelyUrl identifies URLs, bare domains, localhost, and rejects queries', () => {
  assert.equal(isLikelyUrl('https://arxiv.org/abs/2401.00001'), true)
  assert.equal(isLikelyUrl('http://localhost:47290/health'), true)
  assert.equal(isLikelyUrl('localhost:3000'), true)
  assert.equal(isLikelyUrl('127.0.0.1:8080/api'), true)
  assert.equal(isLikelyUrl('docs.python.org/3/library'), true)
  assert.equal(isLikelyUrl('github.com'), true)

  assert.equal(isLikelyUrl(''), false)
  assert.equal(isLikelyUrl('   '), false)
  assert.equal(isLikelyUrl('attention is all you need'), false)
  assert.equal(isLikelyUrl('v1.2'), false)
  assert.equal(isLikelyUrl('transformer'), false)
})

test('normalizeOmniboxInput classifies empty, URL, and search queries', () => {
  assert.deepEqual(normalizeOmniboxInput('   '), { mode: 'empty' })
  assert.deepEqual(normalizeOmniboxInput('arxiv.org/abs/1706.03762'), {
    mode: 'url',
    url: 'https://arxiv.org/abs/1706.03762',
  })
  assert.deepEqual(normalizeOmniboxInput('localhost:47290/health'), {
    mode: 'url',
    url: 'http://localhost:47290/health',
  })
  assert.deepEqual(normalizeOmniboxInput('https://example.com/a'), {
    mode: 'url',
    url: 'https://example.com/a',
  })
  assert.deepEqual(normalizeOmniboxInput('  flash attention 3  '), {
    mode: 'search',
    query: 'flash attention 3',
  })
})

test('renderSafeMarkdownToHtml renders structure safely and neutralizes XSS', () => {
  const md = [
    '# Heading <script>alert(1)</script>',
    '',
    'Paragraph with **bold**, *italic*, `code <tag>`, and [ArXiv](https://arxiv.org/abs/1706.03762).',
    'Bad link: [click](javascript:alert(1)) and <img src=x onerror=alert(1)>',
    '',
    '- item one',
    '- item two',
    '',
    '```ts',
    'const x = "<script>"',
    '```',
  ].join('\n')

  const html = renderSafeMarkdownToHtml(md)
  assert.ok(html.includes('<h1>Heading &lt;script&gt;alert(1)&lt;/script&gt;</h1>'))
  assert.ok(html.includes('<strong>bold</strong>'))
  assert.ok(html.includes('<em>italic</em>'))
  assert.ok(html.includes('<code>code &lt;tag&gt;</code>'))
  assert.ok(html.includes('data-nav-url="https://arxiv.org/abs/1706.03762"'))
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<img '))
  assert.ok(!html.includes('javascript:'))
  assert.ok(html.includes('<ul>'))
  assert.ok(html.includes('<li>item one</li>'))
  assert.ok(html.includes('<pre><code>const x = &quot;&lt;script&gt;&quot;</code></pre>'))

  const fallback = renderSafeMarkdownToHtml('', 'Plain text fallback')
  assert.ok(fallback.includes('<p>Plain text fallback</p>'))
})

test('formatRelativeTime formats Chinese relative timestamps accurately', () => {
  const now = Date.UTC(2026, 5, 10, 12, 0, 0)
  assert.equal(formatRelativeTime(now - 15_000, now), '刚刚')
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5 分钟前')
  assert.equal(formatRelativeTime(now - 3 * 3600_000, now), '3 小时前')
  assert.equal(formatRelativeTime(now - 26 * 3600_000, now), '昨天')
  assert.equal(formatRelativeTime(now - 6 * 86400_000, now), '6 天前')
  assert.equal(formatRelativeTime(Math.floor((now - 120_000) / 1000), now), '2 分钟前')
  assert.equal(formatRelativeTime(undefined, now), '')
})

test('filterSearchEvents filters by actor, status, and keyword', () => {
  const sample = [
    { id: '1', kind: 'query', actor: 'agent', agentName: 'Researcher', query: 'FlashAttention', status: 'ok', createdAt: 1000 },
    { id: '2', kind: 'fetch', actor: 'agent', agentName: 'Coder', url: 'https://arxiv.org/abs/2307.08691', status: 'error', createdAt: 2000 },
    { id: '3', kind: 'query', actor: 'user', query: 'VSCode Webview CSP', status: 'ok', createdAt: 3000 },
  ]

  assert.equal(filterSearchEvents(sample, { actor: 'all' }).length, 3)
  assert.deepEqual(filterSearchEvents(sample, { actor: 'agent' }).map((e) => e.id), ['1', '2'])
  assert.deepEqual(filterSearchEvents(sample, { actor: 'user' }).map((e) => e.id), ['3'])
  assert.deepEqual(filterSearchEvents(sample, { actor: 'agent', status: 'ok' }).map((e) => e.id), ['1'])
  assert.deepEqual(filterSearchEvents(sample, { query: 'arxiv' }).map((e) => e.id), ['2'])
})

test('extractDomain and formatUrlDisplay produce clean compact strings', () => {
  assert.equal(extractDomain('https://www.arxiv.org/abs/2401.00001'), 'arxiv.org')
  assert.equal(formatUrlDisplay('https://www.github.com/org/repo'), 'github.com/org/repo')
  assert.ok(formatUrlDisplay('https://example.com/' + 'a'.repeat(100), 30).endsWith('…'))
})

test('formatTabDisplayTitle and formatTabSubtitle provide clean fallbacks without duplication', () => {
  assert.equal(formatTabDisplayTitle({ title: 'Attention Is All You Need', url: 'https://arxiv.org/abs/1706.03762' }), 'Attention Is All You Need')
  assert.equal(formatTabDisplayTitle({ title: '', url: 'https://www.arxiv.org/abs/1706.03762' }), 'arxiv.org')
  assert.equal(formatTabDisplayTitle({ title: '  ', query: 'flash attention' }), 'flash attention')
  assert.equal(formatTabDisplayTitle({}), '新标签页')

  assert.equal(formatTabSubtitle({ title: 'Paper', url: 'https://arxiv.org/abs/1706.03762', loading: true }), '加载中…')
  assert.equal(formatTabSubtitle({ title: 'Paper', url: 'https://www.arxiv.org/abs/1706.03762' }), 'arxiv.org/abs/1706.03762')
  assert.equal(formatTabSubtitle({ title: 'flash attention', query: 'flash attention' }), '')
  assert.equal(formatTabSubtitle({ title: '新标签页' }), '')
})

test('mergeRemoteTabsIntoLocal hydrates empty local state and preserves live local tabs', () => {
  const remote = [
    { id: 'r1', title: 'Remote Page', url: 'https://example.com/a' },
    { id: 'r2', title: '', query: 'graph notebook' },
  ]
  const hydrated = mergeRemoteTabsIntoLocal([], remote, (rt) => ({
    id: rt.id,
    title: formatTabDisplayTitle(rt),
    url: rt.url,
    query: rt.query,
  }))
  assert.equal(hydrated.length, 2)
  assert.equal(hydrated[0].title, 'Remote Page')
  assert.equal(hydrated[1].title, 'graph notebook')

  const liveLocal = [{ id: 'l1', title: 'Live Edited Title', url: 'https://example.com/live' }]
  const kept = mergeRemoteTabsIntoLocal(liveLocal, remote, (rt) => ({
    id: rt.id,
    title: formatTabDisplayTitle(rt),
  }))
  assert.equal(kept, liveLocal)
  assert.equal(kept[0].title, 'Live Edited Title')
})

test('resolveNextActiveTabId selects valid active tab or neighbor after close', () => {
  const tabs = [{ id: 't1' }, { id: 't2' }, { id: 't3' }]
  assert.equal(resolveNextActiveTabId([], 't1'), '')
  assert.equal(resolveNextActiveTabId(tabs, 't2'), 't2')
  assert.equal(resolveNextActiveTabId(tabs, 'missing'), 't1')
  assert.equal(resolveNextActiveTabId([{ id: 't1' }, { id: 't3' }], '', 1), 't3')
  assert.equal(resolveNextActiveTabId([{ id: 't1' }, { id: 't2' }], '', 5), 't2')
})

test('mapClientToViewportCoords maps scaled client coords to CDP viewport with clamping', () => {
  const rect = { left: 100, top: 50, width: 640, height: 400 }
  const vp = { width: 1280, height: 800 }

  assert.deepEqual(mapClientToViewportCoords(100, 50, rect, vp), { x: 0, y: 0 })
  assert.deepEqual(mapClientToViewportCoords(420, 250, rect, vp), { x: 640, y: 400 })
  assert.deepEqual(mapClientToViewportCoords(740, 450, rect, vp), { x: 1280, y: 800 })
  // Clamping out-of-bounds pointer coordinates
  assert.deepEqual(mapClientToViewportCoords(20, 10, rect, vp), { x: 0, y: 0 })
  assert.deepEqual(mapClientToViewportCoords(1200, 900, rect, vp), { x: 1280, y: 800 })
  // Invalid rect / viewport
  assert.deepEqual(mapClientToViewportCoords(200, 200, { left: 0, top: 0, width: 0, height: 400 }, vp), { x: 0, y: 0 })
  assert.deepEqual(mapClientToViewportCoords(200, 200, null, vp), { x: 0, y: 0 })
})

test('computeCdpModifiers computes Alt=1, Ctrl=2, Meta=4, Shift=8 bitmask', () => {
  assert.equal(computeCdpModifiers(null), 0)
  assert.equal(computeCdpModifiers({}), 0)
  assert.equal(computeCdpModifiers({ altKey: true }), 1)
  assert.equal(computeCdpModifiers({ ctrlKey: true }), 2)
  assert.equal(computeCdpModifiers({ metaKey: true }), 4)
  assert.equal(computeCdpModifiers({ shiftKey: true }), 8)
  assert.equal(computeCdpModifiers({ ctrlKey: true, shiftKey: true }), 10)
  assert.equal(computeCdpModifiers({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true }), 15)
})

test('resolveOmniboxToCdpUrl resolves URLs, bare domains, search queries, and empty input', () => {
  assert.equal(resolveOmniboxToCdpUrl('   '), '')
  assert.equal(resolveOmniboxToCdpUrl('https://arxiv.org/abs/2401.00001'), 'https://arxiv.org/abs/2401.00001')
  assert.equal(resolveOmniboxToCdpUrl('github.com/org/repo'), 'https://github.com/org/repo')
  assert.equal(resolveOmniboxToCdpUrl('localhost:3000/app'), 'http://localhost:3000/app')
  assert.equal(
    resolveOmniboxToCdpUrl('flash attention 3'),
    'https://duckduckgo.com/?q=flash%20attention%203',
  )
})

test('mapDomMouseButtonToCdp, clampCdpViewportSize, and extractBinaryBasename work cleanly', () => {
  assert.equal(mapDomMouseButtonToCdp(0), 'left')
  assert.equal(mapDomMouseButtonToCdp(1), 'middle')
  assert.equal(mapDomMouseButtonToCdp(2), 'right')
  assert.equal(mapDomMouseButtonToCdp(9), 'none')

  assert.deepEqual(clampCdpViewportSize(100, 100), { width: 320, height: 240 })
  assert.deepEqual(clampCdpViewportSize(4000, 3000), { width: 2560, height: 1600 })
  assert.deepEqual(clampCdpViewportSize(1280.4, 799.6), { width: 1280, height: 800 })

  assert.equal(extractBinaryBasename('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), 'Google Chrome')
  assert.equal(extractBinaryBasename(''), '')
})

test('clampDeviceScaleFactor and computeRetinaCanvasSize enforce safe Retina backing buffers', () => {
  assert.equal(clampDeviceScaleFactor(undefined), 1)
  assert.equal(clampDeviceScaleFactor(0), 1)
  assert.equal(clampDeviceScaleFactor(-2), 1)
  assert.equal(clampDeviceScaleFactor(1.5), 1.5)
  assert.equal(clampDeviceScaleFactor(2), 2)
  assert.equal(clampDeviceScaleFactor(3), 2)

  assert.deepEqual(computeRetinaCanvasSize(800, 600, 2), { width: 1600, height: 1200, dpr: 2 })
  assert.deepEqual(computeRetinaCanvasSize(800.4, 600.2, 1.5), { width: 1201, height: 900, dpr: 1.5 })
  assert.deepEqual(computeRetinaCanvasSize(0, 0, 3), { width: 2560, height: 1600, dpr: 2 })
})

test('normalizeArtifactsResponse safely normalizes .uswl collections, snapshots, and extracts', () => {
  assert.deepEqual(normalizeArtifactsResponse(null), { links: [], snapshots: [], extracts: [] })

  const normalized = normalizeArtifactsResponse({
    links: [
      {
        name: 'AI Papers',
        relPath: 'UniSearch/links/ai-papers.uswl',
        links: [
          { url: 'https://arxiv.org/abs/1706.03762', title: 'Attention Is All You Need' },
          { url: '   ' },
        ],
      },
      {
        relPath: 'UniSearch/links/unnamed.uswl',
        links: [{ url: 'https://github.com/org/repo' }],
      },
    ],
    snapshots: [
      { name: 'page.snap.md', relPath: 'UniSearch/snapshots/page.snap.md', mtimeMs: 1700000000000 },
    ],
    extracts: [
      { relPath: 'UniSearch/extracts/paper.extract.md', mtimeMs: 1700000005000 },
    ],
  })

  assert.equal(normalized.links.length, 2)
  assert.equal(normalized.links[0].name, 'AI Papers')
  assert.equal(normalized.links[0].links.length, 1)
  assert.equal(normalized.links[1].name, 'unnamed')
  assert.equal(normalized.snapshots.length, 1)
  assert.equal(normalized.snapshots[0].name, 'page.snap.md')
  assert.equal(normalized.extracts.length, 1)
  assert.equal(normalized.extracts[0].name, 'paper.extract.md')
})

test('controlled search helpers block direct network bypass, validate URLs, and query offline index', () => {
  assert.doesNotThrow(() => assertNoDirectNetworkBypass({ query: 'flash attention', limit: 5 }))
  assert.doesNotThrow(() => assertNoDirectNetworkBypass({ bypassFlowEngine: false }))
  for (const key of ['bypassFlowEngine', 'directFetch', 'rawFetch', 'fetchFn', 'externalUrl', 'unproxied', 'directNetwork']) {
    assert.throws(
      () => assertNoDirectNetworkBypass({ query: 'x', [key]: true }),
      (err) => err?.code === 'DIRECT_NETWORK_BYPASS_FORBIDDEN',
    )
  }

  assert.equal(validateSafeSearchUrl('https://arxiv.org/abs/2307.08691'), 'https://arxiv.org/abs/2307.08691')
  assert.throws(() => validateSafeSearchUrl('file:///etc/passwd'), (err) => err?.code === 'INVALID_INPUT')
  assert.throws(() => validateSafeSearchUrl('https://user:secret@example.com'), (err) => err?.code === 'INVALID_INPUT')

  const hits = queryOfflineIndex(
    [
      {
        id: 'idx-1',
        origin: 'offline-index',
        docId: 'paper-attn',
        title: 'Attention Mechanism Snapshot',
        authors: ['Vaswani'],
        page: 2,
        anchor: 'p=2;char=0-20',
        snippet: 'Scaled dot-product attention uses queries and keys.',
        digest: 'abc',
        tags: ['transformer'],
        indexedAt: 1000,
      },
      {
        id: 'idx-2',
        origin: 'offline-index',
        docId: 'paper-chem',
        title: 'Perovskite Crystal Lattices',
        authors: ['Pauling'],
        page: 1,
        anchor: 'p=1;char=0-15',
        snippet: 'SrTiO3 cubic unit cell.',
        digest: 'def',
        tags: ['crystal'],
        indexedAt: 2000,
      },
    ],
    'attention',
  )
  assert.equal(hits.length, 1)
  assert.equal(hits[0].docId, 'paper-attn')
})
