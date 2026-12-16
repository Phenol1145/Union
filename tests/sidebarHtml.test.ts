import { describe, expect, it } from 'vitest'
import { buildSidebarHtml, buildWebviewHtml } from '../vscode-unimap/src/html'

describe('buildWebviewHtml and buildSidebarHtml', () => {
    const sampleIndexHtml = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8">
    <title>Unimap</title>
    <link rel="stylesheet" href="./assets/index.css">
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./assets/index.js"></script>
  </body>
</html>`

    const sampleSidebarHtml = `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Unimap Sidebar</title>
  </head>
  <body>
    <div id="sidebar-root"></div>
    <script type="module" src="./assets/sidebar.js"></script>
  </body>
</html>`

    const mockCspSource = 'vscode-webview-resource:'
    const mockToUri = (rel: string) => `https://webview-mock/${rel}`

    it('buildWebviewHtml adds CSP meta and rewrites relative assets', () => {
        const result = buildWebviewHtml({
            source: sampleIndexHtml,
            cspSource: mockCspSource,
            toUri: mockToUri,
        })

        expect(result).toContain('<meta http-equiv="Content-Security-Policy"')
        expect(result).toContain(`script-src ${mockCspSource}`)
        expect(result).toContain('href="https://webview-mock/assets/index.css"')
        expect(result).toContain('src="https://webview-mock/assets/index.js"')
    })

    it('buildSidebarHtml correctly injects data-view="shelf" into root and body without inline scripts', () => {
        const result = buildSidebarHtml({
            source: sampleSidebarHtml,
            cspSource: mockCspSource,
            toUri: mockToUri,
            view: 'shelf',
        })

        // 验证 data-view 属性注入，规避 CSP 拦截
        expect(result).toContain('id="sidebar-root" data-view="shelf"')
        expect(result).toContain('<body data-view="shelf">')
        // 验证没有生成被 CSP 阻断的内联脚本
        expect(result).not.toContain('<script>globalThis.__UNIMAP_VIEW__')
        // 验证 CSP 及资源 URI 正常改写
        expect(result).toContain(`script-src ${mockCspSource}`)
        expect(result).toContain('src="https://webview-mock/assets/sidebar.js"')
    })

    it('buildSidebarHtml correctly injects data-view="toolbar"', () => {
        const result = buildSidebarHtml({
            source: sampleSidebarHtml,
            cspSource: mockCspSource,
            toUri: mockToUri,
            view: 'toolbar',
        })

        expect(result).toContain('id="sidebar-root" data-view="toolbar"')
        expect(result).toContain('<body data-view="toolbar">')
    })

    it('buildSidebarHtml works with actual built sidebar.html', () => {
        const fs = require('fs')
        const path = require('path')
        const builtPath = path.resolve(__dirname, '../vscode-unimap/media/webview/sidebar.html')
        if (fs.existsSync(builtPath)) {
            const content = fs.readFileSync(builtPath, 'utf8')
            const shelfHtml = buildSidebarHtml({
                source: content,
                cspSource: mockCspSource,
                toUri: mockToUri,
                view: 'shelf',
            })
            expect(shelfHtml).toContain('data-view="shelf"')
            expect(shelfHtml).not.toContain('<script>globalThis.__UNIMAP_VIEW__')

            const toolbarHtml = buildSidebarHtml({
                source: content,
                cspSource: mockCspSource,
                toUri: mockToUri,
                view: 'toolbar',
            })
            expect(toolbarHtml).toContain('data-view="toolbar"')
        }
    })
})
