import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { tableRendererDefines } from '../scripts/tableRenderer.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-verify-html-'))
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

try {
  await build({
    define: await tableRendererDefines(),
    entryPoints: [
      path.join(root, 'src', 'workbenchHtml.ts'),
      path.join(root, 'src', 'inspectorHtml.ts'),
      path.join(root, 'src', 'datasets', 'editorHtml.ts'),
      path.join(root, 'src', 'datasets', 'dynamicsHtml.ts'),
      path.join(root, 'src', 'datasets', 'queryConsoleHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })

  const { buildWorkbenchHtml, escapeHtml } = require(path.join(tempDir, 'workbenchHtml.js'))
  const { buildInspectorHtml, escapeInspectorHtml } = require(path.join(tempDir, 'inspectorHtml.js'))
  const { buildEditorHtml } = require(path.join(tempDir, 'datasets', 'editorHtml.js'))
  const { buildDynamicsHtml } = require(path.join(tempDir, 'datasets', 'dynamicsHtml.js'))
  const { buildQueryConsoleHtml } = require(path.join(tempDir, 'datasets', 'queryConsoleHtml.js'))

  console.log('\n[1] Webview HTML CSP, Nonce, XSS Escaping & 3-Space Structure')
  const html = buildWorkbenchHtml('nonce-test-123')
  const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')

  check('contains strict CSP with script-src nonce', html.includes("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-nonce-test-123';"))
  check('no unsafe-eval in CSP', !html.includes('unsafe-eval'))
  check('zero inline event handlers in markup (onclick/onchange/oninput/etc.)', !/\son[a-z]+\s*=/i.test(markupOnly))

  check('contains 3-Space switcher controls (#tabMaterials, #tabWorkspace, #tabProduct)',
    html.includes('id="tabMaterials"') &&
    html.includes('id="tabWorkspace"') &&
    html.includes('id="tabProduct"') &&
    html.includes('id="tripleStrip"') &&
    html.includes('id="serverStatusBadge"'))

  check('contains 3-pane Materials layout (#leftPane, #centerPane, #rightPane)',
    html.includes('id="spaceMaterials"') &&
    html.includes('id="leftPane"') &&
    html.includes('id="centerPane"') &&
    html.includes('id="rightPane"'))

  check('contains all 4 Materials view mode buttons (Grid/Masonry/List/Citation Table)',
    html.includes('data-view="grid"') &&
    html.includes('data-view="masonry"') &&
    html.includes('data-view="list"') &&
    html.includes('data-view="citation"') &&
    html.includes('Citation Table'))

  check('contains Materials faceted filters & import action bar',
    html.includes('id="searchInput"') &&
    html.includes('id="assetTypeFilter"') &&
    html.includes('id="tagFilter"') &&
    html.includes('id="includeSubtagsCheck"') &&
    html.includes('id="triageFilter"') &&
    html.includes('id="ratingFilter"') &&
    html.includes('id="btnImportDoi"') &&
    html.includes('id="btnImportFile"') &&
    html.includes('id="btnImportBibtex"') &&
    html.includes('id="btnSyncZotero"') &&
    html.includes('id="btnImportFolder"') &&
    html.includes('id="btnMigrateLegacy"'))

  check('contains Workspace controls (#spaceWorkspace, breadcrumbs, filter, table, inspector)',
    html.includes('id="spaceWorkspace"') &&
    html.includes('id="wsBreadcrumbs"') &&
    html.includes('id="wsUpBtn"') &&
    html.includes('id="wsSearchInput"') &&
    html.includes('id="wsExtFilter"') &&
    html.includes('id="wsNewFolderBtn"') &&
    html.includes('id="wsTableBody"') &&
    html.includes('id="wsInspector"'))

  check('contains Product controls (#spaceProduct, breadcrumbs, filter, table, live preview pane)',
    html.includes('id="spaceProduct"') &&
    html.includes('id="prodBreadcrumbs"') &&
    html.includes('id="prodUpBtn"') &&
    html.includes('id="prodSearchInput"') &&
    html.includes('id="prodTypeFilter"') &&
    html.includes('id="prodTableBody"') &&
    html.includes('id="prodPreviewPane"'))

  check('contains partition zone strips (#matZonesStrip, #wsZonesStrip, #prodZonesStrip) & ensure button (#btnEnsureZones)',
    html.includes('id="matZonesStrip"') &&
    html.includes('id="wsZonesStrip"') &&
    html.includes('id="prodZonesStrip"') &&
    html.includes('id="btnEnsureZones"'))

  check('places Zotero 文献合集 inside #viewsSection with Workspace/UniPapers physical location cue',
    html.includes('id="viewsSection"') &&
    html.includes('id="zoteroCollectionsGroup"') &&
    html.includes('Zotero 文献合集') &&
    html.includes('Workspace/UniPapers') &&
    html.includes('id="btnJumpUniPapers"'))

  check('contains Physical/Views two-domain switcher (#domainPhysical, #domainViews, #domainViewsPane)',
    html.includes('id="domainSwitcher"') &&
    html.includes('id="domainPhysical"') &&
    html.includes('id="domainViews"') &&
    html.includes('id="domainViewsPane"') &&
    html.includes('物理位置') &&
    html.includes('逻辑视图'))

  check('contains all 4 Bases forms (table, cards, list, board), groupBy, sortBy, save button, and BottomPanel trigger',
    html.includes('data-base-layout="table"') &&
    html.includes('data-base-layout="cards"') &&
    html.includes('data-base-layout="list"') &&
    html.includes('data-base-layout="board"') &&
    html.includes('id="baseGroupBySelect"') &&
    html.includes('id="baseSortBySelect"') &&
    html.includes('id="btnSaveBaseView"') &&
    html.includes('id="btnOpenBottomInspector"'))

  check('uses full-width Bases canvas (no internal left view rail #basesLeftPane or right #basesInspector)',
    !html.includes('id="basesLeftPane"') &&
    !html.includes('id="basesInspector"'))

  check('contains Unified Filter Rule Builder (#baseFilterBuilder) with regex matches/notMatches and metadata/prop fields',
    html.includes('id="baseFilterBuilder"') &&
    html.includes('id="baseFilterCombinator"') &&
    html.includes('id="baseFilterField"') &&
    html.includes('id="baseFilterOp"') &&
    html.includes('id="baseFilterValue"') &&
    html.includes('id="btnAddBaseFilterRule"') &&
    html.includes('value="file.name"') &&
    html.includes('value="prop.__custom__"') &&
    html.includes('value="matches"') &&
    html.includes('value="notMatches"'))

  check('contains physicalId Unique ID copy support and 定位物理位置 action',
    html.includes('data-physical-id') &&
    html.includes('copyPhysicalId') &&
    html.includes('定位物理位置') &&
    html.includes('selectEntryForInspector'))

  check('contains physical mount declaration bar (#mountsBar, #mountsChips, #btnDeclareMount)',
    html.includes('id="mountsBar"') &&
    html.includes('id="mountsChips"') &&
    html.includes('id="btnDeclareMount"') &&
    html.includes('+ 声明物理目录') &&
    html.includes('mountsDeclare') &&
    html.includes('mountsRemove'))

  check('Table Form distinguishes readonly vs appendable columns, inline editing, and + 追加字段 popover',
    html.includes('ub-th-readonly') &&
    html.includes('ub-th-appendable') &&
    html.includes('只读字段 · 来自物理文件') &&
    html.includes('追加字段 · 点击单元格即可编辑') &&
    html.includes('ub-cell-editable') &&
    html.includes('metaPatchField') &&
    html.includes('btnAddAppendableField') &&
    html.includes('+ 追加字段') &&
    html.includes('id="addFieldPopover"') &&
    html.includes('schemaUpsertField') &&
    html.includes('schemaDeleteField'))

  check('contains System Tables viewer domain (#domainSystemTables, #domainSystemTablesPane, vault_files & vault_plugin_mounts, patchRow & sync)',
    html.includes('id="domainSystemTables"') &&
    html.includes('id="domainSystemTablesPane"') &&
    html.includes('id="sysTableBtnFiles"') &&
    html.includes('id="sysTableBtnMounts"') &&
    html.includes('vault_files.ustd') &&
    html.includes('vault_plugin_mounts.ustd') &&
    html.includes('id="btnSysTableOpenUstd"') &&
    html.includes('id="btnSysTableSyncFiles"') &&
    html.includes('systemTablePatchRow'))

  const xssHtml = buildWorkbenchHtml('n"<script>alert(1)</script>', '<img src=x onerror=alert(1)>')
  check('XSS payloads escaped in nonce and title',
    !xssHtml.includes('<img src=x onerror=alert(1)>') &&
    xssHtml.includes('&lt;img src=x onerror=alert(1)&gt;') &&
    escapeHtml('a&b"c\'<d>') === 'a&amp;b&quot;c&#39;&lt;d&gt;')

  console.log('\n[1b] BottomPanel Inspector HTML (inspectorHtml) CSP, Structure & Script')
  const insHtml = buildInspectorHtml('ins-nonce-456')
  const insMarkupOnly = insHtml.replace(/<script[\s\S]*?<\/script>/g, '')
  check('inspectorHtml contains strict CSP with script-src nonce', insHtml.includes("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-ins-nonce-456';"))
  check('inspectorHtml has no unsafe-eval and zero inline event handlers', !insHtml.includes('unsafe-eval') && !/\son[a-z]+\s*=/i.test(insMarkupOnly))
  check('inspectorHtml contains snapshot, physicalId copy, Obsidian properties & note editor',
    insHtml.includes('id="insEmpty"') &&
    insHtml.includes('id="insContent"') &&
    insHtml.includes('id="insPhysicalId"') &&
    insHtml.includes('id="btnInsCopyId"') &&
    insHtml.includes('id="btnInsOpen"') &&
    insHtml.includes('id="btnInsLocate"') &&
    insHtml.includes('id="btnInsReveal"') &&
    insHtml.includes('id="insStatus"') &&
    insHtml.includes('id="insRating"') &&
    insHtml.includes('id="insTags"') &&
    insHtml.includes('id="insPropsList"') &&
    insHtml.includes('id="btnInsAddProp"') &&
    insHtml.includes('id="insNote"') &&
    insHtml.includes('id="insSaveStatus"') &&
    insHtml.includes('id="insMetaKeysList"'))
  const insXss = buildInspectorHtml('x"<script>1</script>', '<svg onload=alert(1)>')
  check('inspectorHtml escapes XSS in nonce and title',
    !insXss.includes('<svg onload=alert(1)>') &&
    escapeInspectorHtml('<a&"b">') === '&lt;a&amp;&quot;b&quot;&gt;')
  const insScriptMatch = /<script nonce="ins-nonce-456">\s*([\s\S]*?)\s*<\/script>/.exec(insHtml)
  check('inspectorHtml embedded script exists and parses cleanly in V8 vm.Script', Boolean(insScriptMatch && insScriptMatch[1]) && (() => {
    try {
      new vm.Script(insScriptMatch[1], { filename: 'inspector-inline.js' })
      return true
    } catch (err) {
      console.error('Inspector script parse error:', err)
      return false
    }
  })())

  console.log('\n[1c] Consolidated UniData HTML Generators (editorHtml, dynamicsHtml, queryConsoleHtml)')
  for (const [label, genHtml, testNonce] of [
    ['editorHtml (table)', buildEditorHtml('table', 'tables', 'TableDB', 'ds-ed-nonce-1'), 'ds-ed-nonce-1'],
    ['editorHtml (graph)', buildEditorHtml('graph', 'graphs', 'GraphDB', 'ds-ed-nonce-2'), 'ds-ed-nonce-2'],
    ['dynamicsHtml', buildDynamicsHtml('ds-dyn-nonce-3'), 'ds-dyn-nonce-3'],
    ['queryConsoleHtml', buildQueryConsoleHtml('ds-qc-nonce-4'), 'ds-qc-nonce-4'],
  ]) {
    const genMarkupOnly = genHtml.replace(/<script[\s\S]*?<\/script>/g, '')
    const genScriptMatch = new RegExp(`<script nonce="${testNonce}">\\s*([\\s\\S]*?)\\s*<\\/script>`).exec(genHtml)
    let genSyntaxOk = Boolean(genScriptMatch && genScriptMatch[1])
    if (genSyntaxOk) {
      try {
        new vm.Script(genScriptMatch[1], { filename: `${label}.js` })
      } catch (err) {
        genSyntaxOk = false
        console.error(`${label} script parse error:`, err)
      }
    }
    check(`${label}: strict nonce CSP, zero inline on*, and valid V8 script`,
      genHtml.includes(`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${testNonce}'`) &&
      !genHtml.includes('unsafe-eval') &&
      !/\son[a-z]+\s*=/i.test(genMarkupOnly) &&
      genSyntaxOk)
  }

  console.log('\n[2] Webview Inline Script Syntax, Lifecycle & Zero Emoji Check')
  const scriptMatch = /<script nonce="nonce-test-123">\s*([\s\S]*?)\s*<\/script>/.exec(html)
  check('embedded script block exists', Boolean(scriptMatch && scriptMatch[1]))
  if (scriptMatch && scriptMatch[1]) {
    let syntaxOk = true
    try {
      new vm.Script(scriptMatch[1], { filename: 'workbench-inline.js' })
    } catch (err) {
      syntaxOk = false
      console.error('Script parse error:', err)
    }
    check('embedded script parses cleanly in V8 vm.Script', syntaxOk)
    check('script wraps init with DOMContentLoaded & global error listener',
      scriptMatch[1].includes("addEventListener('DOMContentLoaded'") &&
      scriptMatch[1].includes("addEventListener('error'"))
  }

  // Zero colored Unicode emojis across source, docs, scripts, tests, manifest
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

  console.log('\n[3] Package Manifest Consistency Check')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  check('package name=unistorage, displayName=UniStorage, publisher=union, version=2.0.0',
    pkg.name === 'unistorage' &&
    pkg.displayName === 'UniStorage' &&
    pkg.publisher === 'union' &&
    pkg.version === '2.0.0')

  const usvLang = (pkg.contributes?.languages || []).find((l) => l.id === 'unistorage-view')
  const usvGrammar = (pkg.contributes?.grammars || []).find((g) => g.language === 'unistorage-view')
  const usvGrammarPath = usvGrammar?.path ? path.resolve(root, usvGrammar.path) : ''
  const usvLangCfgPath = usvLang?.configuration ? path.resolve(root, usvLang.configuration) : ''
  let usvFilesValid = false
  try {
    if (usvGrammarPath && fs.existsSync(usvGrammarPath) && usvLangCfgPath && fs.existsSync(usvLangCfgPath)) {
      const grammarJson = JSON.parse(fs.readFileSync(usvGrammarPath, 'utf8'))
      const cfgJson = JSON.parse(fs.readFileSync(usvLangCfgPath, 'utf8'))
      usvFilesValid =
        grammarJson.scopeName === 'source.json.unistorage-view' &&
        Array.isArray(grammarJson.patterns) &&
        grammarJson.patterns.some((p) => p && p.include === 'source.json') &&
        Array.isArray(cfgJson.brackets)
    }
  } catch {
    usvFilesValid = false
  }
  check('.usv language (unistorage-view), JSON grammar & language configuration declared and valid',
    Boolean(usvLang) &&
    Array.isArray(usvLang.extensions) && usvLang.extensions.includes('.usv') &&
    Array.isArray(usvLang.aliases) && usvLang.aliases.includes('UniStorage View') && usvLang.aliases.includes('USV') &&
    Array.isArray(usvLang.mimetypes) && usvLang.mimetypes.includes('application/json') &&
    Boolean(usvGrammar) &&
    usvGrammar.scopeName === 'source.json.unistorage-view' &&
    usvFilesValid)

  for (const [langId, ext, alias, scopeName] of [
    ['unistorage-table-db', '.ustd', 'UniStorage Table Database (.ustd)', 'source.json.unistorage-table-db'],
    ['unistorage-graph-db', '.usgd', 'UniStorage Graph Database (.usgd)', 'source.json.unistorage-graph-db'],
  ]) {
    const langEntry = (pkg.contributes?.languages || []).find((l) => l.id === langId)
    const gramEntry = (pkg.contributes?.grammars || []).find((g) => g.language === langId)
    const gramPath = gramEntry?.path ? path.resolve(root, gramEntry.path) : ''
    let gramValid = false
    try {
      if (gramPath && fs.existsSync(gramPath)) {
        const gJson = JSON.parse(fs.readFileSync(gramPath, 'utf8'))
        gramValid =
          gJson.scopeName === scopeName &&
          Array.isArray(gJson.patterns) &&
          gJson.patterns.some((p) => p && p.include === 'source.json')
      }
    } catch {
      gramValid = false
    }
    check(`${ext} language (${langId}) & JSON grammar declared and valid`,
      Boolean(langEntry) &&
      Array.isArray(langEntry.extensions) && langEntry.extensions.includes(ext) &&
      Array.isArray(langEntry.aliases) && langEntry.aliases.includes(alias) &&
      Array.isArray(langEntry.mimetypes) && langEntry.mimetypes.includes('application/json') &&
      Boolean(gramEntry) &&
      gramEntry.scopeName === scopeName &&
      gramValid)
  }

  check('activitybar=unistorage & views unistorage.nav + unistorage.datasets declared',
    pkg.contributes?.viewsContainers?.activitybar?.[0]?.id === 'unistorage' &&
    pkg.contributes?.views?.unistorage?.some((v) => v.id === 'unistorage.nav') &&
    pkg.contributes?.views?.unistorage?.some((v) => v.id === 'unistorage.datasets' && v.name === '数据表与图谱'))
  check('customEditor unistorage.dataset-editor declared for *.unistorage-dataset',
    Array.isArray(pkg.contributes?.customEditors) &&
    pkg.contributes.customEditors.some((e) => e.viewType === 'unistorage.dataset-editor' &&
      e.selector.some(item => item.filenamePattern === '*.unistorage-dataset')))
  check('panel=unistorage-panel & webview view=unistorage.bottomInspector declared',
    pkg.contributes?.viewsContainers?.panel?.[0]?.id === 'unistorage-panel' &&
    pkg.contributes?.views?.['unistorage-panel']?.[0]?.id === 'unistorage.bottomInspector' &&
    pkg.contributes?.views?.['unistorage-panel']?.[0]?.type === 'webview')

  const cmdIds = new Set((pkg.contributes?.commands || []).map((c) => c.command))
  const requiredUnistorageCmds = [
    'unistorage.openWorkbench',
    'unistorage.openSpace',
    'unistorage.views.create',
    'unistorage.views.openSourceFile',
    'unistorage.views.delete',
    'unistorage.mounts.declare',
    'unistorage.mounts.remove',
    'unistorage.focusBottomInspector',
    'unistorage.refresh',
    'unistorage.ensurePluginZones',
    'unistorage.createWorkspaceFolder',
    'unistorage.bakeWorkspaceFile',
    'unistorage.promoteProductToMaterial',
    'unistorage.revealInOs',
    'unistorage.setServerUrl',
    'unistorage.checkServer',
    'unistorage.openQueryConsole',
    'unistorage.newDataset',
    'unistorage.openSystemTable',
    'unistorage.syncDbFiles',
    'unistorage.openDbSourceFile',
    'unistorage.openDataset',
    'unistorage.refreshDatasets',
    'unistorage.openDynamics',
  ]
  const requiredUnidataCompatCmds = [
    'unidataset.openDataset',
    'unidataset.openQueryConsole',
    'unidataset.newDataset',
    'unidataset.refresh',
    'unidataset.openDynamics',
  ]
  const itemContextMenus = pkg.contributes?.menus?.['view/item/context'] || []
  const openSourceMenu = itemContextMenus.find(
    (m) => m.command === 'unistorage.views.openSourceFile' && String(m.when || '').includes('unistorage.baseView.custom'),
  )
  check('unistorage.views.openSourceFile wired to custom baseView context menu', Boolean(openSourceMenu))
  const requiredCompatCmds = [
    'unimaterials.openWorkbench',
    'unimaterials.refresh',
    'unimaterials.ingestByIdentifier',
    'unimaterials.importFile',
    'unimaterials.importBibtex',
    'unimaterials.importFolder',
    'unimaterials.syncZotero',
    'unimaterials.exportBibliography',
    'unimaterials.openInUniPapers',
    'unimaterials.migrateLegacyDatasets',
    'unimaterials.setServerUrl',
    'unimaterials.checkServer',
  ]
  check('UniStorage and UniMaterials commands declared, legacy dataset commands activate the extension',
    requiredUnistorageCmds.every((c) => cmdIds.has(c)) &&
    requiredCompatCmds.every((c) => cmdIds.has(c)) &&
    requiredUnidataCompatCmds.every((c) => pkg.activationEvents.includes("onCommand:" + c)))
  check('unistorage.serverUrl and unimaterials.serverUrl settings declared',
    Boolean(pkg.contributes?.configuration?.properties?.['unistorage.serverUrl']) &&
    Boolean(pkg.contributes?.configuration?.properties?.['unimaterials.serverUrl']))
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

assert.equal(failures, 0, `${failures} HTML verification checks failed`)
console.log('\nALL HTML VERIFICATION CHECKS PASSED')
