import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidesign-verify-html-'))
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
      path.join(root, 'src', 'studioHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })

  const { buildSidebarHtml } = require(path.join(tempDir, 'sidebarHtml.js'))
  const { buildStudioHtml } = require(path.join(tempDir, 'studioHtml.js'))

  console.log('\n[1] Sidebar & Studio CSP, Nonce, Balanced Tags & Zero Inline Handlers')
  const sbHtml = buildSidebarHtml('nonce-sb-123', 'vscode-webview://sb')
  const stHtml = buildStudioHtml('nonce-st-456', 'vscode-webview://st')

  const expectedSbCsp = "default-src 'none'; img-src vscode-webview://sb data:; style-src vscode-webview://sb 'unsafe-inline'; script-src 'nonce-nonce-sb-123';"
  const expectedStCsp = "default-src 'none'; img-src vscode-webview://st data:; style-src vscode-webview://st 'unsafe-inline'; script-src 'nonce-nonce-st-456';"

  check('sidebar CSP meta tag matches strict policy', sbHtml.includes(expectedSbCsp))
  check('studio CSP meta tag matches strict policy', stHtml.includes(expectedStCsp))
  check('no unsafe-eval in either HTML', !sbHtml.includes('unsafe-eval') && !stHtml.includes('unsafe-eval'))

  const sbMarkupOnly = sbHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  const stMarkupOnly = stHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  check('sidebar zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(sbMarkupOnly))
  check('studio zero inline on* event attributes', !/\son[a-z]+\s*=/i.test(stMarkupOnly))

  const sbBalance = checkBalancedTags(sbHtml)
  const stBalance = checkBalancedTags(stHtml)
  check(`sidebar tags balanced (${sbBalance.reason || 'ok'})`, sbBalance.ok)
  check(`studio tags balanced (${stBalance.reason || 'ok'})`, stBalance.ok)

  const xssSt = buildStudioHtml('n"<script>alert(1)</script>', 'https://ok', '<img src=x onerror=alert(1)>')
  check('XSS payloads escaped in nonce and title',
    !xssSt.includes('<img src=x onerror=alert(1)>') &&
    xssSt.includes('&lt;img src=x onerror=alert(1)&gt;') &&
    xssSt.includes('nonce-n&quot;&lt;script&gt;alert(1)&lt;/script&gt;'))

  console.log('\n[2] Required Sidebar & Studio Canvas/Tokens/Components/Bake/Penpot Controls')
  const sbIds = [
    'sbPenpotStatus', 'sbConnStatus',
    'btnOpenCanvas', 'btnOpenTokens', 'btnOpenComponents',
    'btnNewFile', 'btnNewBoard', 'btnQuickBake', 'btnSidebarRefresh',
    'kvFiles', 'kvPages', 'kvBoards', 'kvTokenSets', 'kvComponents', 'kvMaterials',
    'sbTreeContainer',
  ]
  const missingSb = sbIds.filter((id) => !sbHtml.includes(`id="${id}"`))
  check(`sidebar contains all required controls (missing: ${missingSb.join(', ') || 'none'})`, missingSb.length === 0)

  const stIds = [
    'fileSelect', 'pageSelect', 'boardSelect', 'btnStudioNewFile', 'btnStudioNewBoard',
    'tabBtnCanvas', 'tabBtnTokens', 'tabBtnComponents',
    'paneCanvas', 'paneTokens', 'paneComponents',
    'layerTreeList', 'btnLayerUp', 'btnLayerDown', 'btnLayerDup', 'btnLayerDel',
    'btnLoadWhereUsed', 'whereUsedList',
    'btnAddFrame', 'btnAddRect', 'btnAddEllipse', 'btnAddText', 'btnAddPath', 'btnAddLine', 'btnAddImage', 'btnAddInstance',
    'toolModeBar', 'toolSelect', 'toolHand', 'toolRect', 'toolFrame', 'toolEllipse', 'toolText', 'toolLine',
    'canvasStarterOverlay', 'btnStarterBlankBoard', 'btnStarterWireframe', 'btnStarterImportSvg', 'inlineTextEditor',
    'btnImportSvg', 'importSvgDrawer', 'importSvgText', 'btnRunImportSvg',
    'toggleSnapGrid', 'toggleLayoutOverlay', 'btnZoomOut', 'zoomLabel', 'btnZoomIn', 'btnZoomReset',
    'btnCanvasUndo', 'btnCanvasDup', 'btnCanvasDel',
    'canvasStage', 'canvasTransform', 'svgRenderHost', 'svgOverlayHost',
    'boardNameInput', 'boardWidthInput', 'boardHeightInput', 'boardLayoutModeSelect', 'btnSaveBoardMeta',
    'propNodeName', 'propX', 'propY', 'propW', 'propH', 'propRot', 'propOpacity',
    'propFillHex', 'propStrokeHex', 'propText', 'propFontFamily', 'propMaterialPtrId', 'btnApplyNodeProps',
    'bindPropSelect', 'bindTokenSelect', 'btnBindToken', 'tokenBindingsList',
    'tokenSetSelect', 'tokenParentSetSelect', 'btnCreateTokenSet', 'btnUpsertToken', 'tokensTbody',
    'contrastFgInput', 'contrastBgInput', 'btnCheckContrast', 'contrastOutput',
    'btnCompileCss', 'btnCompileTailwind', 'btnCompileTs', 'btnCompileW3c', 'compiledTokenCode',
    'compNameInput', 'btnSnapshotSelectionToComp', 'btnSaveComponent', 'componentsList',
    'bakeTargetSvg', 'bakeTargetW3c', 'bakeTargetCss', 'bakeTargetTailwind', 'bakeTargetTs', 'bakeTargetHtml',
    'btnRunBake', 'bakeArtifactsTbody',
    'penpotStatusBadge', 'penpotBaseUrl', 'btnSavePenpotConfig', 'btnRefreshPenpotStatus', 'btnPenpotPull', 'btnPenpotPush',
  ]
  const missingSt = stIds.filter((id) => !stHtml.includes(`id="${id}"`))
  check(`studio contains all required controls (missing: ${missingSt.join(', ') || 'none'})`, missingSt.length === 0)

  console.log('\n[3] Embedded Script Syntax & Zero Colored Unicode Emoji Check')
  const sbScript = /<script nonce="nonce-sb-123">\s*([\s\S]*?)\s*<\/script>/.exec(sbHtml)
  const stScript = /<script nonce="nonce-st-456">\s*([\s\S]*?)\s*<\/script>/.exec(stHtml)
  check('sidebar and studio script blocks exist', Boolean(sbScript?.[1] && stScript?.[1]))

  let sbSyntaxOk = false
  let stSyntaxOk = false
  try {
    if (sbScript?.[1]) new vm.Script(sbScript[1], { filename: 'sidebar-inline.js' })
    sbSyntaxOk = true
  } catch (err) {
    console.error('Sidebar script parse error:', err)
  }
  try {
    if (stScript?.[1]) new vm.Script(stScript[1], { filename: 'studio-inline.js' })
    stSyntaxOk = true
  } catch (err) {
    console.error('Studio script parse error:', err)
  }
  check('sidebar inline script parses cleanly in V8 vm.Script', sbSyntaxOk)
  check('studio inline script parses cleanly in V8 vm.Script', stSyntaxOk)
  check('sidebar and studio use DOMContentLoaded guard & global error handler',
    Boolean(sbScript?.[1]?.includes('DOMContentLoaded')) &&
    Boolean(stScript?.[1]?.includes('DOMContentLoaded')) &&
    Boolean(sbScript?.[1]?.includes("addEventListener('error'")) &&
    Boolean(stScript?.[1]?.includes("addEventListener('error'")))
  check('studio includes live client-side SVG renderer & boardRevision guard',
    Boolean(stScript?.[1]?.includes('renderShapeToSvg')) &&
    Boolean(stScript?.[1]?.includes('boardRevision')))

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

  console.log('\n[4] Package Manifest & Icon Consistency Check')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  check('package name=unidesign, displayName=UniDesign, publisher=union, version=2.0.0',
    pkg.name === 'unidesign' &&
    pkg.displayName === 'UniDesign' &&
    pkg.publisher === 'union' &&
    pkg.version === '2.0.0' &&
    pkg.main === './dist/extension.js')
  const cmdIds = new Set((pkg.contributes?.commands || []).map((c) => c.command))
  const requiredCmds = [
    'unidesign.openStudio',
    'unidesign.refresh',
    'unidesign.createFile',
    'unidesign.createBoard',
    'unidesign.bakeProduct',
    'unidesign.setServerUrl',
    'unidesign.checkServer',
  ]
  check('all 7 required commands declared in package.json', requiredCmds.every((id) => cmdIds.has(id)))
  check('activitybar & webview unidesign.sidebar declared',
    pkg.contributes?.viewsContainers?.activitybar?.[0]?.id === 'unidesign' &&
    pkg.contributes?.views?.unidesign?.[0]?.id === 'unidesign.sidebar' &&
    pkg.contributes?.views?.unidesign?.[0]?.type === 'webview')
  const iconSvg = fs.readFileSync(path.join(root, 'media', 'unidesign.svg'), 'utf8')
  check('media/unidesign.svg is monochrome currentColor SVG', iconSvg.includes('<svg') && iconSvg.includes('currentColor'))
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

assert.equal(failures, 0, `${failures} HTML verification checks failed`)
console.log('\nALL HTML VERIFICATION CHECKS PASSED')
