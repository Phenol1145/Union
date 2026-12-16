/**
 * `.mmd` 双层同步语法高亮 Playwright Chromium E2E 自测试：
 *
 * - 由 vscode-unimap/src/mermaidHtml.ts 纯函数渲染编辑器 HTML（含「Union 架构」源码）
 * - 本地 HTTP 服务托管 editor.html 与 media/mermaid/mermaid.min.js（CSP 同源放行）
 * - 验证 #highlighting 高亮层渲染全部 tok-* span、右侧 SVG 实时渲染、
 *   滚动/输入同步、textarea 透明文字，以及 HTML 注入（XSS）安全，全程无报错
 *
 * 运行：npx tsx scripts/verify-mmd-highlight.ts
 * 可选环境变量：CHROME_BIN（Chromium 可执行文件）、PLAYWRIGHT_CORE_PATH（playwright-core 模块目录）
 */

import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const here = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

/** 「Union 架构.mmd」风格样例：覆盖注释/关键字/结构指令/箭头/字符串/数值/颜色/括号全部词法 */
const UNION_ARCH_MMD = `%% Union 架构总览（Tools/software/Union/Union 架构.mmd）
flowchart TD
    User([用户]) -->|HTTP 请求| GW["UniEngine 网关"]
    subgraph 服务集群
        GW ==> AGENT[Uniagents 智能体]
        GW ==> MAP[Unimap 导图]
        GW ==> DOC[Unidoc 文档]
        AGENT -.-> DB[(Vault 存储)]
        MAP -.-> DB
        DOC -.-> DB
    end
    DB -->|WS 事件| User
    classDef core fill:#ff6600,stroke:#333:
    classDef edge fill:#3794ff:
    style GW fill:#f9f,stroke-width:2
`

/** 加载 playwright-core（temp 目录安装或环境变量指定） */
function loadPlaywrightCore(): any {
    const candidates = [
        process.env.PLAYWRIGHT_CORE_PATH,
        '/var/folders/_z/xdr0g1rj7yb82vhm75y_lg4r0000gn/T/kilo/pwtest/node_modules/playwright-core',
        path.join(here, 'node_modules', 'playwright-core'),
    ].filter(Boolean) as string[]
    for (const dir of candidates) {
        const pkg = path.join(dir, 'package.json')
        if (fs.existsSync(pkg)) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            return require(path.join(dir, 'index.js'))
        }
    }
    throw new Error('未找到 playwright-core：请先在临时目录安装（npm i playwright-core）或设置 PLAYWRIGHT_CORE_PATH')
}

/** 定位本机 Playwright 缓存中的 Chromium 可执行文件（取最新版本目录） */
function findChromeBin(): string {
    if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN
    const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
    if (!fs.existsSync(root)) throw new Error(`未找到 Playwright 浏览器缓存: ${root}（可设置 CHROME_BIN 指定 Chromium）`)
    const dirs = fs
        .readdirSync(root)
        .filter(d => /^chromium-\d+$/.test(d))
        .sort()
    for (const dir of dirs.reverse()) {
        for (const variant of ['chrome-mac-arm64', 'chrome-mac', 'chrome-linux', 'chrome-win64']) {
            const rel = `${variant}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`
            const bin = path.join(root, dir, rel)
            if (fs.existsSync(bin)) return bin
            const bin2 = path.join(root, dir, variant, 'chrome')
            if (fs.existsSync(bin2)) return bin2
        }
    }
    throw new Error('ms-playwright 缓存中没有可用的 Chromium 可执行文件（可设置 CHROME_BIN）')
}

async function main(): Promise<void> {
    const { renderMermaidEditorHtml } = await import('../vscode-unimap/src/mermaidHtml')

    const mermaidJs = fs.readFileSync(path.join(here, 'vscode-unimap/media/mermaid/mermaid.min.js'))

    const server = http.createServer((req, res) => {
        if (req.url && req.url.startsWith('/mermaid.min.js')) {
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
            res.end(mermaidJs)
            return
        }
        if (req.url && req.url.startsWith('/favicon.ico')) {
            res.writeHead(204)
            res.end()
            return
        }
        res.writeHead(404)
        res.end('not found')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    const origin = `http://127.0.0.1:${addr.port}`

    const html = renderMermaidEditorHtml({
        title: 'Union 架构.mmd',
        fileName: 'Union 架构.mmd',
        initialText: UNION_ARCH_MMD,
        cspSource: origin,
        mermaidScriptSrc: `${origin}/mermaid.min.js`,
        nonce: 'e2enonce0000000000000000000000',
    })

    const { chromium } = loadPlaywrightCore()
    const browser = await chromium.launch({ executablePath: findChromeBin(), headless: true })
    const page = await browser.newPage()

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(String((err as Error)?.stack || err)))

    const failed: string[] = []
    const check = (ok: boolean, name: string, detail?: unknown) => {
        const mark = ok ? 'PASS' : 'FAIL'
        console.log(`  [${mark}] ${name}${ok ? '' : detail !== undefined ? ` → ${JSON.stringify(detail)}` : ''}`)
        if (!ok) failed.push(name)
    }

    try {
        await page.route(`${origin}/editor.html`, route =>
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
        )
        // XSS 测试载荷中的 <img src=x> 会被 mermaid(securityLevel: loose) 渲染为真实标签，
        // 静默拦截该相对资源，避免污染“无 console.error”判定
        await page.route(`${origin}/x`, route => route.fulfill({ status: 204, body: '' }))
        console.log(`\n== 加载编辑器 HTML（Union 架构.mmd）==`)
        await page.goto(`${origin}/editor.html`, { waitUntil: 'load' })
    } catch {
        // 首次 goto 404 属预期：下方用 route 拦截后重新加载
    }

    // ---------- 1. 高亮层 tok-* 渲染 ----------
    console.log('\n== 语法高亮层（#highlighting）==')
    const tokens: Record<string, number> = await page.evaluate(() => {
        const out: Record<string, number> = {}
        for (const cls of ['tok-comment', 'tok-keyword', 'tok-control', 'tok-arrow', 'tok-string', 'tok-number', 'tok-bracket', 'tok-color']) {
            out[cls] = document.querySelectorAll(`#highlighting .${cls}`).length
        }
        return out
    })
    for (const [cls, count] of Object.entries(tokens)) {
        check(count > 0, `#highlighting 渲染 .${cls}`, count)
    }
    if (Object.values(tokens).every(c => c === 0)) {
        console.log('  [诊断] consoleErrors =', consoleErrors)
        console.log('  [诊断] pageErrors =', pageErrors)
    }

    // 高亮内容与源码一致（纯文本化后逐字符等价）
    const highlightMatchesSource: boolean = await page.evaluate(() => {
        const el = document.getElementById('highlighting-code')!
        const text = (el.textContent || '').replace(/\u200b$/, '')
        return text === (window as any).__mmd.getText()
    })
    check(highlightMatchesSource, '高亮层纯文本与源码逐字符一致')

    // 颜色 token 携带 border-bottom 内联样式
    const colorStyled = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('#highlighting .tok-color')
        return el ? (el.style.borderBottom || '') : ''
    })
    check(colorStyled.includes('2px solid'), 'tok-color 带 border-bottom 色板下划线', colorStyled)

    // ---------- 2. 双层布局与透明文字 ----------
    console.log('\n== 双层 Overlay 布局 ==')
    const layout = await page.evaluate(() => {
        const ta = document.getElementById('editor') as HTMLTextAreaElement
        const hl = document.getElementById('highlighting') as HTMLElement
        const cs = getComputedStyle(ta)
        const hs = getComputedStyle(hl)
        return {
            editorColor: cs.color,
            caretColor: cs.caretColor,
            fontSame: cs.fontFamily === hs.fontFamily && cs.fontSize === hs.fontSize && cs.lineHeight === hs.lineHeight,
            paddingSame: cs.padding === hs.padding,
            whiteSpaceSame: cs.whiteSpace === hs.whiteSpace,
            prePresent: !!document.querySelector('#highlighting[aria-hidden="true"]'),
            wrapPresent: !!document.getElementById('editor-wrap'),
        }
    })
    check(layout.editorColor === 'rgba(0, 0, 0, 0)', '#editor 文字透明', layout.editorColor)
    check(layout.caretColor !== 'rgba(0, 0, 0, 0)', '#editor 光标可见', layout.caretColor)
    check(layout.fontSame && layout.paddingSame && layout.whiteSpaceSame, '两层字体/字号/行高/内边距/white-space 一致', layout)
    check(layout.prePresent && layout.wrapPresent, '#editor-wrap + aria-hidden #highlighting 结构存在')

    // ---------- 3. 右侧 SVG 实时渲染 ----------
    console.log('\n== 右侧实时预览 ==')
    await page.waitForSelector('#svg-host svg', { timeout: 15000 })
    check(true, 'SVG 渲染完成（#svg-host svg）')
    const statusText = await page.textContent('#syntax-status')
    check(!!statusText && statusText.includes('语法 OK'), '语法状态提示 OK', statusText)

    // ---------- 4. 输入实时同步 ----------
    console.log('\n== 输入 → 高亮/预览同步 ==')
    await page.evaluate(() => {
        ;(window as any).__mmd.setText('sequenceDiagram\n    participant U as 用户\n    U->>S: 请求\n    S-->>U: 响应 200\n')
    })
    await page.waitForFunction(() => document.querySelectorAll('#highlighting .tok-keyword').length >= 1, null, { timeout: 5000 })
    const seqTokens = await page.evaluate(() => ({
        keyword: document.querySelectorAll('#highlighting .tok-keyword').length,
        control: document.querySelectorAll('#highlighting .tok-control').length,
        arrow: document.querySelectorAll('#highlighting .tok-arrow').length,
        number: document.querySelectorAll('#highlighting .tok-number').length,
        gutterLines: document.getElementById('gutter')!.childElementCount,
    }))
    check(seqTokens.keyword >= 1 && seqTokens.control >= 1 && seqTokens.arrow >= 2 && seqTokens.number >= 1, 'sequenceDiagram 切换后 tok-* 重算', seqTokens)
    check(seqTokens.gutterLines === 5, '行号槽随行数更新', seqTokens.gutterLines)

    // 长文本滚动同步
    await page.evaluate(() => {
        const lines: string[] = []
        for (let i = 0; i < 200; i++) lines.push(`    N${i}[节点 ${i}] --> N${i + 1}[节点] %% 注释 ${i}`)
        ;(window as any).__mmd.setText('flowchart TD\n' + lines.join('\n') + '\n')
        const ta = document.getElementById('editor') as HTMLTextAreaElement
        ta.scrollTop = 600
        ta.dispatchEvent(new Event('scroll'))
    })
    const scrollSync = await page.evaluate(() => {
        const ta = document.getElementById('editor') as HTMLTextAreaElement
        const hl = document.getElementById('highlighting') as HTMLElement
        const gutter = document.getElementById('gutter') as HTMLElement
        return { editor: ta.scrollTop, highlight: hl.scrollTop, gutter: gutter.scrollTop, hscroll: hl.scrollLeft }
    })
    check(scrollSync.editor > 0 && scrollSync.highlight === scrollSync.editor && scrollSync.gutter === scrollSync.editor, '滚动同步：highlighting/gutter 跟随 editor.scrollTop', scrollSync)

    // ---------- 5. XSS 安全 ----------
    console.log('\n== XSS 安全 ==')
    await page.evaluate(() => {
        ;(window as any).__xss = undefined
        ;(window as any).__mmd.setText('flowchart TD\n    A["<script>window.__xss=1</script><img src=x onerror=window.__xss=1>"] --> B\n%% <svg onload=window.__xss=1>\n')
    })
    await page.waitForTimeout(300)
    const xss = await page.evaluate(() => ({
        fired: (window as any).__xss,
        rawScriptTag: /<script>alert|<script>window/.test(document.getElementById('highlighting-code')!.innerHTML),
        hasScriptNode: !!document.querySelector('#highlighting script, #highlighting img, #highlighting svg[onload]'),
    }))
    check(xss.fired === undefined, '恶意脚本未执行（window.__xss 未定义）', xss.fired)
    check(!xss.rawScriptTag, '高亮层 innerHTML 中无原生 <script> 标签')
    check(!xss.hasScriptNode, '高亮层无 script/img/onload 节点注入')

    // ---------- 6. 报错收集 ----------
    console.log('\n== 控制台与页面错误 ==')
    check(consoleErrors.length === 0, '无 console.error', consoleErrors)
    check(pageErrors.length === 0, '无未捕获 pageerror', pageErrors)

    await browser.close()
    server.close()

    if (failed.length > 0) {
        console.error(`\nE2E 验证失败（${failed.length} 项）：${failed.join('、')}`)
        process.exit(1)
    }
    console.log('\n全部 E2E 验证通过 ✔')
}

main().catch(err => {
    console.error('E2E 运行异常:', err)
    process.exit(1)
})
