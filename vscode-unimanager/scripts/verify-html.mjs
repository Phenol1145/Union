import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimanager-verify-html-'))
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

  console.log('\n[2] Required Sidebar & Workbench Tab / Chart / Sync / Bake Controls')
  const sbIds = [
    'sbProjectSelect', 'btnSbToggleNewProject', 'sbNewProjectForm',
    'sbProfileRow', 'btnSbOpenProfile', 'sbProfileName', 'btnSbSyncProfile',
    'sbFoldersSection', 'kvSbFolders', 'btnSbLinkFolder', 'sbFolderList',
    'sbCycleName', 'sbCycleProgressBar', 'sbCyclePointsText',
    'kvSbIssues', 'kvSbModules', 'kvSbMilestones', 'kvSbProjects',
    'btnOpenKanban', 'btnOpenList', 'btnOpenCycles', 'btnOpenRoadmap',
    'btnSbToggleNewIssue', 'sbNewIssueType', 'btnSbBakeReport', 'btnSbRefresh', 'sbPlaneBadge',
  ]
  const missingSb = sbIds.filter((id) => !sbHtml.includes(`id="${id}"`))
  check(`sidebar contains all required controls (missing: ${missingSb.join(', ') || 'none'})`, missingSb.length === 0)

  const wbIds = [
    'tabBtnKanban', 'tabBtnList', 'tabBtnCycles', 'tabBtnRoadmap',
    'paneKanban', 'paneList', 'paneCycles', 'paneRoadmap',
    'wbProfileBar', 'btnWbOpenProfile', 'btnWbSyncProfile', 'wbFolderChips', 'btnWbLinkFolder',
    'wbClosureBar', 'wbClosureChips', 'btnWbInitClosure', 'wbClosureDetails',
    'kanbanBoard', 'kanbanTypeFilter', 'kanbanNewType', 'kanbanModuleStrip', 'kanbanModulePills', 'btnKanbanAddModule', 'kanbanQuickModuleForm', 'kanbanQuickModuleName', 'btnKanbanNewIssue',
    'listFilterType', 'listFilterStateGroup', 'listFilterPriority', 'listFilterAssignee', 'listFilterCycle', 'listFilterModule', 'listFilterSearch',
    'bulkToolbar', 'bulkTypeSelect', 'btnApplyBulkUpdate', 'listIssuesTbody',
    'btnCreateCycle', 'cyclesListPane', 'burndownSvg', 'blockingIssueSelect', 'btnLoadBlockingChain', 'blockingChainPane',
    'roadmapGanttSvg', 'btnBakeProduct', 'bakeKindSelect',
    'modulesGrid', 'milestonesList', 'btnCreateModule', 'btnCreateMilestone',
    'planeBaseUrlInput', 'planeWorkspaceInput', 'btnPlaneConfigure', 'btnPlaneSync',
    'issueDetailDrawer', 'detailTypeSelect', 'detailParentSelect', 'btnDispatchAgent', 'btnAddLink', 'btnAddComment',
  ]
  check('Plane credentials stay outside the Webview', !wbHtml.includes('planeTokenInput') && wbHtml.includes('UniFlowEngine'))
  const missingWb = wbIds.filter((id) => !wbHtml.includes(`id="${id}"`))
  check(`workbench contains all required controls (missing: ${missingWb.join(', ') || 'none'})`, missingWb.length === 0)
  check('workbench contains inline <svg> burndown & roadmap containers', (wbHtml.match(/<svg\b/g) || []).length >= 2)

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

  const sbCode = sbScript?.[1] || ''
  const wbCode = wbScript?.[1] || ''
  check('workbench #kanbanNewTitle supports Enter submit with !e.isComposing guard and Escape close',
    wbCode.includes("getElementById('kanbanNewTitle').addEventListener('keydown'") &&
    wbCode.includes("e.key === 'Enter' && !e.isComposing") &&
    wbCode.includes("e.key === 'Escape'") &&
    wbCode.includes("getElementById('kanbanNewTitle').focus()"))
  check('workbench Kanban quick-add guards Enter with !e.isComposing, preserves draft/focus across re-renders, and checks activeProjectKey',
    (wbCode.match(/e\.key === 'Enter' && !e\.isComposing/g) || []).length >= 2 &&
    wbCode.includes('data-quick-add-state') &&
    wbCode.includes('savedQuickDrafts') &&
    wbCode.includes("setBanner('请先创建或选择一个项目', true)"))
  check('workbench #kanbanNewState defaults to Todo/unstarted state when no prior selection',
    wbCode.includes("st.group === 'unstarted'") &&
    wbCode.includes("toLowerCase() === 'todo'") &&
    wbCode.includes("id: 'kanbanNewState', empty: null, defaultVal: defaultTodoVal"))
  check('sidebar #sbNewIssueTitle supports focus, Enter submit with !e.isComposing guard, Escape close, and Todo default state',
    sbCode.includes("getElementById('sbNewIssueTitle').focus()") &&
    sbCode.includes("getElementById('sbNewIssueTitle').addEventListener('keydown'") &&
    sbCode.includes("e.key === 'Enter' && !e.isComposing") &&
    sbCode.includes("e.key === 'Escape'") &&
    sbCode.includes("stateGroup: 'unstarted'") &&
    sbCode.includes("stateName: 'Todo'"))
  check('workbench supports Kanban Module quick-filter pills, quick-add module, and issueType tagging',
    wbCode.includes('renderKanbanModuleStrip') &&
    wbCode.includes('data-module-pill') &&
    wbCode.includes('activeModuleFilter') &&
    wbCode.includes('makeTypeTag') &&
    wbCode.includes("getElementById('kanbanTypeFilter')") &&
    wbCode.includes("getElementById('detailTypeSelect')") &&
    wbCode.includes("getElementById('detailParentSelect')"))
  check('workbench supports project closure resources (.union/*.usv) strip, openClosureFile, and initProjectClosure',
    wbCode.includes('renderClosureBar') &&
    wbCode.includes('state.projectClosures') &&
    wbCode.includes("post('openClosureFile'") &&
    wbCode.includes("post('initProjectClosure'"))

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
  check('package name=unimanager, displayName=UniManager, publisher=union, version=0.4.0',
    pkg.name === 'unimanager' && pkg.displayName === 'UniManager' && pkg.publisher === 'union' && pkg.version === '0.4.0')
  const cmdIds = new Set((pkg.contributes?.commands || []).map((c) => c.command))
  check('required commands declared in package.json',
    cmdIds.has('unimanager.openWorkbench') &&
    cmdIds.has('unimanager.refresh') &&
    cmdIds.has('unimanager.createProject') &&
    cmdIds.has('unimanager.createIssue') &&
    cmdIds.has('unimanager.bakeProduct') &&
    cmdIds.has('unimanager.openProfileFile') &&
    cmdIds.has('unimanager.linkWorkspaceFolder') &&
    cmdIds.has('unimanager.setServerUrl') &&
    cmdIds.has('unimanager.checkServer'))
  check('activitybar & webview unimanager.sidebar declared',
    pkg.contributes?.viewsContainers?.activitybar?.[0]?.id === 'unimanager' &&
    pkg.contributes?.views?.unimanager?.[0]?.id === 'unimanager.sidebar' &&
    pkg.contributes?.views?.unimanager?.[0]?.type === 'webview')

  const umppLang = (pkg.contributes?.languages || []).find((l) => l.id === 'unimanager-profile')
  const umppGrammar = (pkg.contributes?.grammars || []).find((g) => g.language === 'unimanager-profile')
  check('.umpp language and JSON grammar declared in package.json',
    Boolean(umppLang) &&
    Array.isArray(umppLang.extensions) && umppLang.extensions.includes('.umpp') &&
    Array.isArray(umppLang.aliases) && umppLang.aliases.includes('UniManager Project Profile') &&
    Boolean(umppGrammar) &&
    umppGrammar.scopeName === 'source.json.unimanager-profile' &&
    fs.existsSync(path.join(root, umppLang.configuration)) &&
    fs.existsSync(path.join(root, umppGrammar.path)))
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

assert.equal(failures, 0, `${failures} HTML verification checks failed`)
console.log('\nALL HTML VERIFICATION CHECKS PASSED')
