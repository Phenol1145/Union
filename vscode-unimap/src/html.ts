/**
 * webview HTML 生成（不依赖 vscode 模块，便于无头测试）
 *
 * 读取 Vite 以 `--base=./` 产出的 index.html，把相对资源引用改写为
 * webview 资源 URI，并注入 CSP。
 */
import { randomBytes } from 'node:crypto'

export interface HtmlOptions {
    /** index.html 原文 */
    source: string
    /** webview.cspSource */
    cspSource: string
    /** 相对路径（如 assets/index-xxx.js）→ webview URI */
    toUri: (rel: string) => string
}

export function buildWebviewHtml(options: HtmlOptions): string {
    // srcdoc inherits the parent CSP. Authorize the SDK bootstrap without
    // allowing network frames, script evaluation or arbitrary inline scripts.
    return renderHtml(options, randomBytes(16).toString('hex'))
}

function renderHtml({ source, cspSource, toUri }: HtmlOptions, nonce?: string): string {
    const csp = [
        "default-src 'none'",
        `img-src ${cspSource} https: data: blob:`,
        `style-src ${cspSource} 'unsafe-inline' https://fonts.googleapis.com`,
        `font-src ${cspSource} https://fonts.gstatic.com data:`,
        nonce ? `script-src ${cspSource} 'nonce-${nonce}'` : `script-src ${cspSource}`,
        `connect-src ${cspSource}`,
    ].join('; ')

    const viewMeta = nonce ? `\n  <meta name="union-view-nonce" content="${nonce}">` : ''
    let html = source.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${csp}">${viewMeta}`)

    // 只改写 ./ 开头的相对引用；https://fonts.google.com 等绝对 URL 保持原样
    html = html.replace(/(src|href)="\.\/([^"]+)"/g, (_m, attr: string, rel: string) => `${attr}="${toUri(rel)}"`)

    return html
}

export interface SidebarHtmlOptions {
    /** sidebar.html 原文 */
    source: string
    cspSource: string
    toUri: (rel: string) => string
    /** 'toolbar' | 'shelf'：注入 window.__UNIMAP_VIEW__ */
    view: string
}

/** 侧边栏 webview view HTML：与主 webview 同一套 CSP/URI 改写，通过 DOM 属性注入视图类型（彻底规避内联脚本被 CSP 拦截） */
export function buildSidebarHtml({ source, cspSource, toUri, view }: SidebarHtmlOptions): string {
    let html = renderHtml({ source, cspSource, toUri })
    // 为根容器注入 data-view 属性（直接通过 DOM 传递，完全符合 CSP 无需内联脚本）
    if (html.includes('id="sidebar-root"')) {
        html = html.replace(/id="sidebar-root"/, `id="sidebar-root" data-view="${view}"`)
    }
    // 同时在 body 上打标以备兜底
    html = html.replace(/<body(\s|>)/, `<body data-view="${view}"$1`)
    return html
}
