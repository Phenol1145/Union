import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const packageRoot = name => path.dirname(require.resolve(name + '/package.json'))

// Only WOFF2 is needed by VS Code's Chromium. Keep the editor completely offline.
function katexStyles() {
  const dist = path.join(packageRoot('katex'), 'dist')
  const css = readFileSync(path.join(dist, 'katex.min.css'), 'utf8')
  const embedded = css.replace(/src:url\(fonts\/(KaTeX_[\w-]+\.woff2)\)[^;}]+/g, (_, filename) => {
    const bytes = readFileSync(path.join(dist, 'fonts', filename), 'base64')
    return 'src:url(data:font/woff2;base64,' + bytes + ') format("woff2")'
  })
  if (!embedded.includes('data:font/woff2') || /url\((?!data:font\/woff2)|@import/i.test(embedded)) {
    throw new Error('KaTeX Webview assets must be self-contained')
  }
  return embedded
}

const codeStyles = `
.hljs-keyword, .hljs-selector-tag, .hljs-meta { color: var(--vscode-symbolIcon-keywordForeground, var(--vscode-textLink-foreground)); font-weight: 600; }
.hljs-string, .hljs-regexp, .hljs-addition { color: var(--vscode-debugTokenExpression-string, var(--vscode-charts-green)); }
.hljs-number, .hljs-literal { color: var(--vscode-debugTokenExpression-number, var(--vscode-charts-orange)); }
.hljs-title, .hljs-name, .hljs-built_in, .hljs-type { color: var(--vscode-symbolIcon-functionForeground, var(--vscode-charts-purple)); }
.hljs-attr, .hljs-attribute, .hljs-property { color: var(--vscode-symbolIcon-propertyForeground, var(--vscode-textLink-foreground)); }
.hljs-comment, .hljs-quote { color: var(--vscode-descriptionForeground); font-style: italic; }
.hljs-deletion { color: var(--vscode-errorForeground); }
`

export async function tableRendererAssets() {
  // Embed the notices in the distributed extension, next to the code they cover.
  const notices = ['katex', 'highlight.js'].map(name =>
    '/*! ' + name + '\n' + readFileSync(path.join(packageRoot(name), 'LICENSE'), 'utf8') + ' */',
  )
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../webview/entry.ts', import.meta.url))],
    platform: 'browser', format: 'iife', globalName: 'UniTableRenderer',
    target: 'es2022', charset: 'ascii', supported: { 'inline-script': false },
    banner: { js: notices.join('\n') },
    bundle: true, minify: true, write: false,
  })
  // esbuild's ASCII mode leaves KaTeX's Unicode character classes in regex literals.
  const script = outputFiles[0].text.replace(/[^\x00-\x7f]/g, ch =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  )
  return {
    js: script,
    css: katexStyles() + codeStyles,
  }
}

export async function tableRendererDefines() {
  const { js, css } = await tableRendererAssets()
  return {
    __TABLE_RENDERER_JS__: JSON.stringify(js),
    __TABLE_RENDERER_CSS__: JSON.stringify(css),
  }
}
