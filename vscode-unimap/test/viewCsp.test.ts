import { describe, expect, it } from 'vitest'
import { buildSidebarHtml, buildWebviewHtml } from '../src/html'

const fixture = {
    source: '<html><head></head><body><script type="module" src="./assets/main.js"></script></body></html>',
    cspSource: 'https://*.vscode-cdn.net',
    toUri: (rel: string) => 'https://local.vscode-cdn.net/' + rel,
}

describe('Union view Webview CSP', () => {
    it('permits the sandbox bootstrap with a fresh nonce and no external frame URLs', () => {
        const html = buildWebviewHtml(fixture)
        const nonce = html.match(/<meta name="union-view-nonce" content="([a-f0-9]{32})">/)?.[1]
        expect(nonce).toBeTruthy()
        expect(html.match(/script-src [^;"]+/)?.[0]).toBe(`script-src ${fixture.cspSource} 'nonce-${nonce}'`)
        expect(html).toContain("default-src 'none'")
        expect(html).not.toMatch(/frame-src (?!'none')/)
        expect(html).toContain('src="https://local.vscode-cdn.net/assets/main.js"')
        expect(buildWebviewHtml(fixture)).not.toContain(String(nonce))
    })

    it('leaves the sidebar on its original resource-only policy', () => {
        const html = buildSidebarHtml({ ...fixture, view: 'toolbar' })
        expect(html).not.toContain('union-view-nonce')
        expect(html.match(/script-src [^;"]+/)?.[0]).toBe('script-src ' + fixture.cspSource)
    })
})
