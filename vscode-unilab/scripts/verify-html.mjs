import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unilab-verify-html-'))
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
      path.join(root, 'src', 'workbenchHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })

  const { buildSidebarHtml } = require(path.join(tempDir, 'sidebarHtml.js'))
  const { buildWorkbenchHtml } = require(path.join(tempDir, 'workbenchHtml.js'))

  console.log('\n[1] Sidebar & Workbench CSP, Nonce, Balanced Tags & Zero Inline Handlers')
  const sbHtml = buildSidebarHtml('nonce-sb-123', 'vscode-webview://sb')
  const wbHtml = buildWorkbenchHtml('nonce-wb-456', 'vscode-webview://wb')

  const expectedSbCsp = "default-src 'none'; img-src vscode-webview://sb data:; style-src vscode-webview://sb 'unsafe-inline'; script-src 'nonce-nonce-sb-123';"
  const expectedWbCsp = "default-src 'none'; img-src vscode-webview://wb data:; style-src vscode-webview://wb 'unsafe-inline'; script-src 'nonce-nonce-wb-456';"

  check('sidebar CSP meta tag matches strict policy', sbHtml.includes(expectedSbCsp))
  check('workbench CSP meta tag matches strict policy', wbHtml.includes(expectedWbCsp))
  check('no unsafe-eval in either HTML', !sbHtml.includes('unsafe-eval') && !wbHtml.includes('unsafe-eval'))

  const sbMarkupOnly = sbHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  const wbMarkupOnly = wbHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  check('sidebar zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(sbMarkupOnly))
  check('workbench zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(wbMarkupOnly))

  const sbBalance = checkBalancedTags(sbHtml)
  const wbBalance = checkBalancedTags(wbHtml)
  check(`sidebar tags balanced (${sbBalance.reason || 'ok'})`, sbBalance.ok)
  check(`workbench tags balanced (${wbBalance.reason || 'ok'})`, wbBalance.ok)

  const xssWb = buildWorkbenchHtml('n"<script>alert(1)</script>', 'https://ok', '<img src=x onerror=alert(1)>')
  check('XSS payloads escaped in nonce and title',
    !xssWb.includes('<img src=x onerror=alert(1)>') &&
    xssWb.includes('&lt;img src=x onerror=alert(1)&gt;') &&
    xssWb.includes('nonce-n&quot;&lt;script&gt;alert(1)&lt;/script&gt;'))

  console.log('\n[2] Required Sidebar & Workbench Tab / Chart / Inspector Controls')
  const sbIds = [
    'kvIpython', 'kvNbformat', 'kvBackendMode', 'kvSessions', 'kvTraces', 'kvNotebooks',
    'btnOpenTraces', 'btnOpenAnalytics', 'btnOpenNotebook',
    'btnSidebarRefresh', 'btnSidebarExport', 'btnSidebarReset',
    'sbKernelsList', 'sbNotebooksList', 'sbSessionsList',
  ]
  const missingSb = sbIds.filter((id) => !sbHtml.includes(`id="${id}"`))
  check(`sidebar contains all required controls (missing: ${missingSb.join(', ') || 'none'})`, missingSb.length === 0)

  const wbIds = [
    'tabBtnTraces', 'tabBtnAnalytics', 'tabBtnNotebook',
    'paneTraces', 'paneAnalytics', 'paneNotebook',
    'filterSource', 'filterOk', 'filterAgent', 'filterSearch',
    'btnTracesResetFilter', 'btnTracesClear', 'btnTracesExport', 'autoRefreshToggle',
    'tracesTable', 'traceInspectorBody',
    'kpiTotalCalls', 'kpiSuccessRate', 'kpiAvgDuration', 'kpiP50Duration', 'kpiP95Duration',
    'analyticsDivergingChart', 'divergingDaysSelect', 'divergingTotals',
    'chartTimeSeries', 'chartByTool', 'chartByAgent', 'chartBySource',
    'slowestCallsTbody', 'recentErrorsTbody',
    'notebookSelect', 'btnNewNotebook', 'btnSaveNotebook',
    'nbKernelSelect', 'nbKernelBadges', 'btnManageKernels', 'kernelManagerDrawer', 'kernelList', 'kernelForm',
    'kfId', 'kfName', 'kfLang', 'kfCommand', 'kfArgs', 'kfCwd', 'kfEnabled', 'kfPersistent', 'kfAllowBash', 'kfAllowNetwork', 'kfAllowFileWrite', 'btnKernelSave',
    'nbLanguageSelect', 'nbSessionSelect',
    'btnAddCodeCell', 'btnAddMdCell', 'notebookCellsPane',
    'varInspectorPane', 'varSessionSelect', 'btnInspectVars', 'btnResetSession', 'btnCloseSession', 'varsTbody',
  ]
  const missingWb = wbIds.filter((id) => !wbHtml.includes(`id="${id}"`))
  check(`workbench contains all tab/chart/inspector/kernel controls (missing: ${missingWb.join(', ') || 'none'})`, missingWb.length === 0)
  check('workbench contains inline <svg> chart containers', (wbHtml.match(/<svg\b/g) || []).length >= 5)
  check('workbench kernel selector lists bash-default & node-default fallbacks',
    wbHtml.includes('value="bash-default"') &&
    wbHtml.includes('value="node-default"') &&
    wbHtml.includes("id: 'bash-default'") &&
    wbHtml.includes("id: 'node-default'") &&
    wbHtml.includes('data-kernel-toggle'))
  check('workbench notebook cells use compact zero-gap layout with focus accent bar',
    /\.nb-cells\s*\{[^}]*gap:\s*0/.test(wbHtml) &&
    /\.ul-cell,\s*\.nb-cell\s*\{[^}]*margin:\s*0;[^}]*padding:\s*6px\s+10px;/.test(wbHtml) &&
    wbHtml.includes('border-left: 2px solid var(--vscode-focusBorder)'))

  console.log('\n[3] Embedded Script Syntax & Zero Colored Unicode Emoji Check')
  const sbScript = /<script nonce="nonce-sb-123">\s*([\s\S]*?)\s*<\/script>/.exec(sbHtml)
  const wbScript = /<script nonce="nonce-wb-456">\s*([\s\S]*?)\s*<\/script>/.exec(wbHtml)
  check('sidebar and workbench script blocks exist', Boolean(sbScript?.[1] && wbScript?.[1]))

  let sbSyntaxOk = false
  let wbSyntaxOk = false
  try {
    if (sbScript?.[1]) new vm.Script(sbScript[1], { filename: 'sidebar-inline.js' })
    sbSyntaxOk = true
  } catch (err) {
    console.error('Sidebar script parse error:', err)
  }
  try {
    if (wbScript?.[1]) new vm.Script(wbScript[1], { filename: 'workbench-inline.js' })
    wbSyntaxOk = true
  } catch (err) {
    console.error('Workbench script parse error:', err)
  }
  check('sidebar inline script parses cleanly in V8 vm.Script', sbSyntaxOk)
  check('workbench inline script parses cleanly in V8 vm.Script', wbSyntaxOk)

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

  console.log('\n[4] Package Manifest Consistency Check')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  check('package name=unilab, publisher=union, version=2.0.0',
    pkg.name === 'unilab' && pkg.publisher === 'union' && pkg.version === '2.0.0')
  const cmdIds = new Set((pkg.contributes?.commands || []).map((c) => c.command))
  check('required commands declared in package.json',
    cmdIds.has('unilab.openWorkbench') &&
    cmdIds.has('unilab.refresh') &&
    cmdIds.has('unilab.exportTracesNotebook') &&
    cmdIds.has('unilab.resetSession'))
  check('activitybar & webview unilab.sidebar declared',
    pkg.contributes?.viewsContainers?.activitybar?.[0]?.id === 'unilab' &&
    pkg.contributes?.views?.unilab?.[0]?.id === 'unilab.sidebar' &&
    pkg.contributes?.views?.unilab?.[0]?.type === 'webview')
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

assert.equal(failures, 0, `${failures} HTML verification checks failed`)
console.log('\nALL HTML VERIFICATION CHECKS PASSED')
