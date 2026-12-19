import { afterAll, beforeAll, expect, it } from 'vitest'
import { createServer, type ViteDevServer } from 'vite'
import { createSSRApp, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'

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
