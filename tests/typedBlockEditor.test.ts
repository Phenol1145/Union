import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type ViteDevServer } from 'vite'
import { createSSRApp, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'

let server: ViteDevServer
let component: Component

beforeAll(async () => {
    server = await createServer({
        server: { middlewareMode: true, open: false, watch: null, hmr: false, ws: false },
        optimizeDeps: { noDiscovery: true },
    })
    component = (await server.ssrLoadModule('/src/components/editor/CodeBlockView.vue')).default
    await (await server.ssrLoadModule('/src/utils/highlight.ts')).ensureHighlighter()
})

afterAll(async () => { await server?.close() })

it('renders an unknown inline language with the title separate and the code inert', async () => {
    const node = { text: '标题', data: {
        code: { language: 'sample-unknown' },
        codeFence: '~~~sample-unknown\r\n  <script>throw 1</script>\r\n\r\n~~~',
    } }
    const html = await renderToString(createSSRApp(component, { node }))
    expect(html).toContain('标题')
    expect(html).toContain('sample-unknown')
    expect(html).toMatch(/<pre[^>]*>  &lt;script&gt;throw 1&lt;\/script&gt;\r\n\r\n<\/pre>/)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('刷新')
})

it('shows source line numbers without a phantom line and labels a detached cache', async () => {
    const cache = { path: 'a', language: 'text', startLine: 4, lines: ['x', ''], source: 'x\r\n\n' }
    const node = { text: 'Name', data: { codeView: { codeId: 's' }, codeBlock: cache } }
    const html = await renderToString(createSSRApp(component, { node }))
    expect(html).toContain('缓存')
    expect(html).toContain('L4–5')
    expect(html).toContain('x\r\n\n')
    expect(html).not.toContain('L4–6')
})

it('renders a read-only code reference with its language and marks a detached cache', async () => {
    const linked = (await server.ssrLoadModule('/src/components/editor/LinkedTableView.vue')).default
    const source = '  <script>never()</script>\n\t<tag>'
    const node = { data: {
        tableView: {datasetId: 'd', rowIds: ['r'], columnIds: ['a'], cell: true},
        table: {header: ['A'], rows: [[source]], cellTypes: [[{kind: 'code', language: 'unknown'}]]},
    } }
    const html = await renderToString(createSSRApp(linked, { node }).use(createPinia()))
    expect(html).toContain('tn-cell-view')
    expect(html).toContain('缓存')
    expect(html).toContain('unknown')
    expect(html).toContain('  &lt;script&gt;never()&lt;/script&gt;\n\t&lt;tag&gt;')
    expect(html).not.toContain('<script>')
})

it('uses KaTeX in typed and inline cells while escaping plain text', async () => {
    const linked = (await server.ssrLoadModule('/src/components/editor/LinkedTableView.vue')).default
    const node = { data: {
        tableView: {datasetId: 'd', rowIds: ['r'], columnIds: ['a', 'b']},
        table: {header: ['A', 'B'], rows: [[String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`, '<img> $x^2$']],
            cellTypes: [[{kind: 'formula'}, null]]},
    } }
    const html = await renderToString(createSSRApp(linked, { node }).use(createPinia()))
    expect(html).toContain('tn-formula')
    expect(html).toContain('katex-display')
    expect(html).toContain('mtable')
    expect(html).toContain('&lt;img&gt;')
    expect(html).not.toContain('<img>')
    expect(html).not.toContain('katex-error')
})

it('keeps multi-line code out of single-line input controls in the dataset editor', async () => {
    const editor = (await server.ssrLoadModule('/src/components/editor/DatasetEditorPanel.vue')).default
    const { useDatasetStore } = await server.ssrLoadModule('/src/stores/datasetStore.ts')
    const pinia = createPinia()
    const source = 'if ok:\n    run()\n'
    useDatasetStore(pinia).datasets = [{
        id: 'd', name: 'D', columns: [{id: 'c', name: 'C'}],
        rows: [{id: 'r', cells: {c: source}, cellTypes: {c: {kind: 'code', language: 'python'}}}],
    }]
    const html = await renderToString(createSSRApp(editor, { datasetId: 'd' }).use(pinia))
    expect(html).toMatch(/<textarea[^>]*>if ok:\n    run\(\)\n<\/textarea>/)
})
