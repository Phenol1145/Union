import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type ViteDevServer } from 'vite'
import { createSSRApp, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'

let server: ViteDevServer
let presenter: Component

beforeAll(async () => {
  server = await createServer({
    server: { middlewareMode: true, open: false, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  })
  presenter = (await server.ssrLoadModule('/src/components/editor/QueryResultView.vue')).default
  await (await server.ssrLoadModule('/src/utils/highlight.ts')).ensureHighlighter()
})
afterAll(async () => { await server?.close() })

const empty = { columns: [], rows: [], nodes: [], edges: [] }
function render(view: 'table' | 'list' | 'graph', result: object) {
  return renderToString(createSSRApp(presenter, { view, result }))
}

for (const view of ['table', 'list'] as const) {
  it(`keeps types, links and escaped text in the ${view} projection`, async () => {
    const data = {
      ...empty,
      columns: ['名称', '公式', '源码'],
      rows: [
        { id: 'sample', cells: ['<img> $x^2$', '\\frac{a}{b}', '\t<script>bad()</script>\nnext'],
          types: [null, { kind: 'formula' }, { kind: 'code', language: 'custom' }],
          links: [{ label: 'CF', url: 'https://example.org/1' }, { label: 'LG', url: 'https://example.org/2' }] },
        { id: 'plain', cells: ['test', '', ''], url: 'https://example.org/3' },
        { id: 'no', cells: ['no url', '', ''], url: 'javascript:bad()' },
      ],
    }
    const original = structuredClone(data)
    const html = await render(view, data)
    expect(html).toContain(view === 'table' ? '<table' : '<ol')
    expect(html).toContain('data-row-id="sample"')
    expect(html).toContain('名称')
    expect(html).toContain('&lt;img&gt;')
    expect(html).toContain('katex-display')
    expect(html).toContain('msupsub')
    expect(html).toContain('custom')
    expect(html).toContain('\t&lt;script&gt;bad()&lt;/script&gt;\nnext')
    expect(html.match(/href="https:\/\/example.org\/[123]"/g)).toHaveLength(3)
    expect(html).toContain('noopener noreferrer')
    expect(html).not.toMatch(/javascript:|<img>|<script>/)
    expect(data).toEqual(original)
  })
}

it('draws shared vertices once, directed, parallel and loop edges, plus isolated vertices', async () => {
  const data = {
    ...empty, warning: '筛选已失效',
    nodes: [{ id: 'a', label: '原题' }, { id: 'b', label: '同名' }, { id: 'c', label: '同名' }],
    edges: [
      { id: 'a1', from: 'a', to: 'b', label: '收录', directed: true },
      { id: 'a2', from: 'a', to: 'b', label: '重复' },
      { id: 'a3', from: 'a', to: 'a', label: '<loop>', directed: true },
    ],
  }
  const html = await render('graph', data)
  expect(html).toContain('<svg')
  expect(html.match(/data-node-id=/g)).toHaveLength(3)
  expect(html.match(/data-edge-id=/g)).toHaveLength(3)
  expect(html.match(/marker-end=/g)).toHaveLength(2)
  expect(html).toContain('收录')
  expect(html).toContain('重复')
  expect(html).toContain('筛选已失效')
  expect(html).toContain('&lt;loop&gt;')
  expect(html).not.toMatch(/NaN|Infinity|<loop>/)
})

it('centres a lone vertex and keeps the unabridged caption for inspection', async () => {
  const label = '算法题目及全部约束条件的完整标题'
  const html = await render('graph', { ...empty, nodes: [{id:'one', label}] })
  expect(html).toContain('translate(220 ')
  expect(html).toContain(label)
  expect(html).toContain('…')
})

it('shows an explicit empty state and keeps large projections paged and reachable', async () => {
  for (const view of ['table','list','graph'] as const) {
    expect(await render(view, empty)).toContain('无匹配结果')
    const items = Array.from({length: 500}, (_, i) => ({ id: String(i), label: 'V' + i, cells: ['V' + i] }))
    const html = await render(view, { ...empty, columns: ['Name'], rows: items, nodes: items })
    expect(html).toContain('V0')
    expect(html).toContain('500')
    expect(html).toContain('下一页')
    expect(html).not.toContain('V499')
  }
})
