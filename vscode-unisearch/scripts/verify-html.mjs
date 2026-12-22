import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unisearch-verify-html-'))
const require = createRequire(import.meta.url)

let failures = 0
function check(name, cond) {
  if (cond) {
    console.log(`  PASS  ${name}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${name}`)
  }
}

function checkBalancedTags(html) {
  const withoutComments = html
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>')

  const voidTags = new Set([
    'meta', 'link', 'img', 'input', 'br', 'hr', 'source', 'track', 'wbr', 'area', 'base', 'col', 'embed', 'param',
  ])
  const stack = []
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g
  let m
  while ((m = tagRe.exec(withoutComments)) !== null) {
    const full = m[0]
    const tag = m[1].toLowerCase()
    const selfClosing = m[2] === '/'
    const isClosing = full.startsWith('</')
    if (isClosing) {
      const top = stack.pop()
      if (top !== tag) {
        return { ok: false, reason: `Mismatched closing </${tag}> (expected </${top || 'EOF'}>)` }
      }
    } else if (!selfClosing && !voidTags.has(tag)) {
      stack.push(tag)
    }
  }
  if (stack.length > 0) {
    return { ok: false, reason: `Unclosed tags: ${stack.join(', ')}` }
  }
  return { ok: true }
}

try {
  await build({
    entryPoints: [
      path.join(root, 'src', 'sidebarHtml.ts'),
      path.join(root, 'src', 'browserHtml.ts'),
      path.join(root, 'src', 'bottomTabsHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })

  const { buildSidebarHtml } = require(path.join(tempDir, 'sidebarHtml.js'))
  const { buildBrowserHtml } = require(path.join(tempDir, 'browserHtml.js'))
  const { buildBottomTabsHtml } = require(path.join(tempDir, 'bottomTabsHtml.js'))

  console.log('\n[1] Sidebar, Browser & BottomTabs CSP, Nonce, Balanced Tags & Zero Inline Handlers')
  const sbHtml = buildSidebarHtml('nonce-sb-123', 'vscode-webview://sb')
  const brHtml = buildBrowserHtml('nonce-br-456', 'vscode-webview://br')
  const btHtml = buildBottomTabsHtml('nonce-bt-789', 'vscode-webview://bt')

  const expectedSbCsp = "default-src 'none'; img-src vscode-webview://sb data:; style-src vscode-webview://sb 'unsafe-inline'; script-src 'nonce-nonce-sb-123';"
  const expectedBrCsp = "default-src 'none'; img-src vscode-webview://br data:; style-src vscode-webview://br 'unsafe-inline'; script-src 'nonce-nonce-br-456';"
  const expectedBtCsp = "default-src 'none'; img-src vscode-webview://bt data:; style-src vscode-webview://bt 'unsafe-inline'; script-src 'nonce-nonce-bt-789';"

  check('sidebar CSP meta tag matches strict policy', sbHtml.includes(expectedSbCsp))
  check('browser CSP meta tag matches strict policy', brHtml.includes(expectedBrCsp))
  check('bottomTabs CSP meta tag matches strict policy', btHtml.includes(expectedBtCsp))
  check('no unsafe-eval in any HTML', !sbHtml.includes('unsafe-eval') && !brHtml.includes('unsafe-eval') && !btHtml.includes('unsafe-eval'))

  const sbMarkupOnly = sbHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  const brMarkupOnly = brHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  const btMarkupOnly = btHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  check('sidebar zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(sbMarkupOnly))
  check('browser zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(brMarkupOnly))
  check('bottomTabs zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(btMarkupOnly))

  const sbBalance = checkBalancedTags(sbHtml)
  const brBalance = checkBalancedTags(brHtml)
  const btBalance = checkBalancedTags(btHtml)
  check(`sidebar tags balanced (${sbBalance.reason || 'ok'})`, sbBalance.ok)
  check(`browser tags balanced (${brBalance.reason || 'ok'})`, brBalance.ok)
  check(`bottomTabs tags balanced (${btBalance.reason || 'ok'})`, btBalance.ok)

  const xssBr = buildBrowserHtml('n"<script>alert(1)</script>', 'https://ok', '<img src=x onerror=alert(1)>')
  check('XSS payloads escaped in nonce and title',
    !xssBr.includes('<img src=x onerror=alert(1)>') &&
    xssBr.includes('&lt;img src=x onerror=alert(1)&gt;') &&
    xssBr.includes('nonce-n&quot;&lt;script&gt;alert(1)&lt;/script&gt;'))

  console.log('\n[2] Required Sidebar, Browser & BottomTabs Controls + V3 Features')
  const sbIds = [
    'btnOpenBrowser', 'quickSearchInput', 'offlineBanner', 'btnReconnect',
    'uswlCount', 'btnCreateUswl', 'uswlList',
    'snapshotsCount', 'snapshotsList',
    'extractsCount', 'extractsList',
    'btnOpenObserver', 'agentFeedList',
  ]
  const missingSb = sbIds.filter((id) => !sbHtml.includes(`id="${id}"`))
  check(`sidebar contains all required resource explorer controls (missing: ${missingSb.join(', ') || 'none'})`, missingSb.length === 0)
  check('sidebar removed tabsList section (moved to BottomPanel)',
    !sbHtml.includes('id="tabsList"') && !sbHtml.includes('id="tabsCount"') && !sbHtml.includes('id="btnNewTab"'))

  const brIds = [
    'tabBtnBrowser', 'tabBtnObserver', 'paneBrowser', 'paneObserver',
    'btnBack', 'btnForward', 'btnReload',
    'omniboxInput', 'btnGo', 'modeBtnReader', 'modeBtnCdp',
    'cdpStatusIndicator', 'btnCdpStop',
    'btnAddToUswl', 'btnSaveSnapshot', 'btnBookmark', 'btnClip', 'btnOpenExternal',
    'startPage', 'startSearchInput', 'btnStartSearch', 'startUswlList', 'startAgentList',
    'browserContent', 'cdpViewportStage', 'cdpCanvas', 'cdpImeInput',
    'cdpOverlay', 'btnCdpRetry', 'btnCdpOverlayExternal',
    'filterActorAgent', 'filterActorAll', 'filterActorUser',
    'btnObserverRefresh', 'observerEventsList', 'observerInspector',
  ]
  const missingBr = brIds.filter((id) => !brHtml.includes(`id="${id}"`))
  check(`browser contains all required controls (missing: ${missingBr.join(', ') || 'none'})`, missingBr.length === 0)
  check('browser renders Start Page #startPage and 阅读器 / 实时浏览器 mode toggle',
    brHtml.includes('id="startPage"') && brHtml.includes('阅读器') && brHtml.includes('实时浏览器') && brHtml.includes("type: 'cdpInput'"))
  check('browser implements Retina DPR, rAF coalescing, createImageBitmap, and wheel batching',
    brHtml.includes('devicePixelRatio') &&
    brHtml.includes('deviceScaleFactor') &&
    brHtml.includes('requestAnimationFrame') &&
    brHtml.includes('createImageBitmap') &&
    brHtml.includes('cdpWheelBatch'))
  check('browser no longer renders horizontal .tab-strip bar',
    !brHtml.includes('tab-strip') && !brHtml.includes('id="tabStrip"') && !brHtml.includes('id="btnNewTab"'))

  const btIds = [
    'btnBottomNewTab', 'bottomModeToggle', 'bottomModeReader', 'bottomModeCdp', 'bottomTabsStrip',
  ]
  const missingBt = btIds.filter((id) => !btHtml.includes(`id="${id}"`))
  check(`bottomTabs contains all required controls (missing: ${missingBt.join(', ') || 'none'})`, missingBt.length === 0)
  check('bottomTabs highlights active tab with --vscode-focusBorder', btHtml.includes('--vscode-focusBorder'))

  check('sidebar script uses DOMContentLoaded boot guard', sbHtml.includes('DOMContentLoaded'))
  check('browser script uses DOMContentLoaded boot guard', brHtml.includes('DOMContentLoaded'))
  check('bottomTabs script uses DOMContentLoaded boot guard', btHtml.includes('DOMContentLoaded'))

  console.log('\n[3] onDidReceiveMessage Ordering & Embedded Script Syntax')
  const sidebarProviderSrc = fs.readFileSync(path.join(root, 'src', 'sidebarProvider.ts'), 'utf8')
  const browserPanelSrc = fs.readFileSync(path.join(root, 'src', 'browserPanel.ts'), 'utf8')
  const bottomTabsViewSrc = fs.readFileSync(path.join(root, 'src', 'bottomTabsView.ts'), 'utf8')
  const sbMsgIdx = sidebarProviderSrc.indexOf('onDidReceiveMessage')
  const sbHtmlIdx = sidebarProviderSrc.indexOf('.webview.html =')
  const brMsgIdx = browserPanelSrc.indexOf('onDidReceiveMessage')
  const brHtmlIdx = browserPanelSrc.indexOf('.webview.html =')
  const btMsgIdx = bottomTabsViewSrc.indexOf('onDidReceiveMessage')
  const btHtmlIdx = bottomTabsViewSrc.indexOf('.webview.html =')

  check('sidebarProvider attaches onDidReceiveMessage before webview.html', sbMsgIdx > 0 && sbHtmlIdx > sbMsgIdx)
  check('browserPanel attaches onDidReceiveMessage before webview.html', brMsgIdx > 0 && brHtmlIdx > brMsgIdx)
  check('bottomTabsView attaches onDidReceiveMessage before webview.html', btMsgIdx > 0 && btHtmlIdx > btMsgIdx)

  const sbScript = /<script nonce="nonce-sb-123">\s*([\s\S]*?)\s*<\/script>/.exec(sbHtml)
  const brScript = /<script nonce="nonce-br-456">\s*([\s\S]*?)\s*<\/script>/.exec(brHtml)
  const btScript = /<script nonce="nonce-bt-789">\s*([\s\S]*?)\s*<\/script>/.exec(btHtml)
  check('sidebar, browser, and bottomTabs script blocks exist', Boolean(sbScript?.[1] && brScript?.[1] && btScript?.[1]))

  let sbSyntaxOk = false
  let brSyntaxOk = false
  let btSyntaxOk = false
  try {
    if (sbScript?.[1]) new vm.Script(sbScript[1], { filename: 'sidebar-inline.js' })
    sbSyntaxOk = true
  } catch (err) {
    console.error('Sidebar script parse error:', err)
  }
  try {
    if (brScript?.[1]) new vm.Script(brScript[1], { filename: 'browser-inline.js' })
    brSyntaxOk = true
  } catch (err) {
    console.error('Browser script parse error:', err)
  }
  try {
    if (btScript?.[1]) new vm.Script(btScript[1], { filename: 'bottomTabs-inline.js' })
    btSyntaxOk = true
  } catch (err) {
    console.error('BottomTabs script parse error:', err)
  }
  check('sidebar inline script parses cleanly in V8 vm.Script', sbSyntaxOk)
  check('browser inline script parses cleanly in V8 vm.Script', brSyntaxOk)
  check('bottomTabs inline script parses cleanly in V8 vm.Script', btSyntaxOk)

  console.log('\n[4] Zero Colored Unicode Emoji & Package Manifest Check')
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
  const filesToScan = []
  function walkFiles(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'out' || ent.name === '.git') continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walkFiles(full)
      else if (/\.(ts|tsx|js|mjs|cjs|json|md|svg|html)$/i.test(ent.name)) filesToScan.push(full)
    }
  }
  walkFiles(root)
  const offending = []
  for (const f of filesToScan) {
    const content = fs.readFileSync(f, 'utf8')
    if (emojiRe.test(content)) offending.push(path.relative(root, f))
  }
  check(`zero colored Unicode emojis across ${filesToScan.length} project files (offending: ${offending.join(', ') || 'none'})`, offending.length === 0)

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  check('package name=unisearch, publisher=union, version=2.0.0',
    pkg.name === 'unisearch' && pkg.publisher === 'union' && pkg.version === '2.0.0')
  const cmdIds = new Set((pkg.contributes?.commands || []).map((c) => c.command))
  check('required commands declared in package.json',
    cmdIds.has('unisearch.openBrowser') &&
    cmdIds.has('unisearch.openObserver') &&
    cmdIds.has('unisearch.refresh'))
  check('activitybar & webview unisearch.sidebar declared',
    pkg.contributes?.viewsContainers?.activitybar?.[0]?.id === 'unisearch' &&
    pkg.contributes?.views?.unisearch?.[0]?.id === 'unisearch.sidebar' &&
    pkg.contributes?.views?.unisearch?.[0]?.type === 'webview')
  check('panel container unisearch-panel & webview unisearch.bottomTabs declared',
    pkg.contributes?.viewsContainers?.panel?.[0]?.id === 'unisearch-panel' &&
    pkg.contributes?.views?.['unisearch-panel']?.[0]?.id === 'unisearch.bottomTabs' &&
    pkg.contributes?.views?.['unisearch-panel']?.[0]?.type === 'webview')
  const langs = pkg.contributes?.languages || []
  const uswlLang = langs.find((l) => l.id === 'unisearch-weblinks')
  check('.uswl language unisearch-weblinks declared in package.json',
    Boolean(uswlLang && Array.isArray(uswlLang.extensions) && uswlLang.extensions.includes('.uswl')))
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

assert.equal(failures, 0, `${failures} HTML verification checks failed`)
console.log('\nALL HTML VERIFICATION CHECKS PASSED')
