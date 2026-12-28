import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const servicesDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(servicesDir, '../../..')
const tsconfigPath = path.join(servicesDir, 'tsconfig.services.json')

const require = createRequire(path.join(repoRoot, 'package.json'))
const tscBin = require.resolve('typescript/bin/tsc')
const compile = spawnSync(process.execPath, [tscBin, '-p', tsconfigPath], {
  cwd: repoRoot,
  encoding: 'utf8',
})
if (compile.status !== 0) {
  throw new Error(`TypeScript compilation failed:\n${compile.stdout}\n${compile.stderr}`)
}

const servicesMod = await import(pathToFileURL(path.join(servicesDir, 'dist/frontendServices.js')).href)
const {
  FrontendServiceError,
  createFrontendServices,
  canonicalDocIdentity,
} = servicesMod

const sdkDistPath = path.join(repoRoot, 'packages/subplugin-sdk/dist/index.js')
const sdkMod = await import(pathToFileURL(sdkDistPath).href)
const { FRONTEND_SDK_API_VERSION, createFrontendHost } = sdkMod

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeType(id, name, valueType = 'number') {
  return {
    id,
    name,
    slots: [
      { role: 'measurement', label: '测量值', targetType: '*', valueType, multiplicity: 'one' },
      { role: 'note', label: '备注', targetType: '*', valueType: 'text', multiplicity: 'optional' },
    ],
  }
}

function localTypeServices(t) {
  const dir = makeTempDir('union-private-types-')
  const hosts = []
  t.after(async () => {
    await Promise.all(hosts.map(h => h.dispose()))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir,
    async open(workspaceId = 'ws', endpoint = 'local://test') {
      const host = createFrontendServices({
        draftStorageDir: dir,
        initialWorkspace: { workspaceId, workspaceRoot: path.join(dir, 'workspace') },
        endpoint,
      })
      hosts.push(host)
      await host.typeEditor.openOrRefresh({ typeId: 'torsion' })
      return host.typeEditor
    },
  }
}

async function saveLocalType(editor, name, version = 1, valueType = 'number') {
  const entry = makeType('torsion', name, valueType)
  editor.stageDraft({ typeId: entry.id, entry, version })
  return editor.saveType({ typeId: entry.id })
}

test('local types survive a host restart, including a new revision of an existing definition', async t => {
  const { open, dir } = localTypeServices(t)
  const editor = await open()
  const first = await saveLocalType(editor, '角度')
  const second = await saveLocalType(editor, '二面角', 2, 'integer')
  assert.equal(first.status, 'saved')
  assert.equal(second.status, 'saved')
  assert.notEqual(first.revision, second.revision)
  assert.equal(editor.getDraft('torsion'), undefined)
  const after = await open()
  assert.deepEqual(after.currentCatalog.types, [makeType('torsion', '二面角', 'integer')])
  assert.equal(after.currentCatalog.revisions.torsion, second.revision)
  assert.equal(after.currentCatalog.providerMode, 'local-fallback')
  const history = fs.readdirSync(dir, { recursive: true })
    .filter(f => f.endsWith('.json')).map(f => path.join(dir, f))
  assert.ok(history.some(f => fs.readFileSync(f, 'utf8').includes('角度')), 'retain the previous definition')
  for (const file of history) {
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o077, 0)
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0)
    }
  }
})

test('local type scopes isolate workspaces and endpoints even with delimiter collisions', async t => {
  const { open } = localTypeServices(t)
  await saveLocalType(await open('a::b', 'local://server'), 'A')
  for (const [workspaceId, endpoint] of [
    ['b', 'local://server::a'], ['b', 'local://server'], ['a::b', 'local://other'],
  ]) {
    const editor = await open(workspaceId, endpoint)
    assert.deepEqual(editor.currentCatalog.types, [])
    await saveLocalType(editor, 'B')
  }
  assert.equal((await open('a::b', 'local://server')).currentCatalog.types[0]?.name, 'A')
})

test('another host cannot overwrite a newer local type using its stale base revision', async t => {
  const { open } = localTypeServices(t)
  const a = await open()
  const b = await open()
  const saved = await saveLocalType(a, '已提交')
  const conflict = await saveLocalType(b, '需合并')
  assert.equal(conflict.status, 'conflict')
  assert.equal(conflict.revision, saved.revision)
  assert.equal(conflict.catalog.types[0].name, '已提交')
  assert.equal((await open()).currentCatalog.types[0].name, '已提交')
  assert.equal(b.getDraft('torsion').payload.entry.name, '需合并')
})

test('a failed local type write retains the recoverable draft and the prior committed revision', async t => {
  const { open, dir } = localTypeServices(t)
  const editor = await open()
  const saved = await saveLocalType(editor, '原类型')
  const target = path.join(dir, 'union-local-types-v1')
  const backup = path.join(dir, 'before')
  if (fs.existsSync(target)) fs.renameSync(target, backup)
  fs.writeFileSync(target, 'blocked')
  await assert.rejects(saveLocalType(editor, '失败后保留', 2))
  assert.equal(fs.readFileSync(target, 'utf8'), 'blocked')
  fs.unlinkSync(target)
  fs.renameSync(backup, target)
  const after = await open()
  assert.equal(after.currentCatalog.revisions.torsion, saved.revision)
  assert.equal(after.currentCatalog.types[0].name, '原类型')
  assert.equal(after.getDraft('torsion').payload.entry.name, '失败后保留')
  assert.ok(after.getDraft('torsion').lastSaveError)
})

test('local type storage rejects a symlink to a folder outside the host storage', async t => {
  const { open, dir } = localTypeServices(t)
  const editor = await open()
  const outside = path.join(dir, 'other')
  fs.mkdirSync(outside, { mode: 0o700 })
  fs.symlinkSync(outside, path.join(dir, 'union-local-types-v1'), 'junction')
  await assert.rejects(saveLocalType(editor, '新定义'))
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.equal(editor.getDraft('torsion').payload.entry.name, '新定义')
})

test('local type storage refuses to overwrite a damaged committed definition', async t => {
  const { open, dir } = localTypeServices(t)
  const editor = await open()
  await saveLocalType(editor, '已保存的定义')
  const file = fs.readdirSync(dir, { recursive: true }).find(f => f.endsWith('.json'))
  assert.ok(file, 'a committed type has a durable representation')
  const target = path.join(dir, file)
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('已保存的定义', '损坏'))
  await assert.rejects(editor.openOrRefresh())
  await assert.rejects(saveLocalType(editor, '未保存的定义', 2))
  assert.equal(editor.getDraft('torsion').payload.entry.name, '未保存的定义')
  assert.ok(fs.readFileSync(target, 'utf8').includes('损坏'))
})

test('local type retry cannot invent a revision for an absent definition', async t => {
  const { open } = localTypeServices(t)
  const editor = await open()
  await assert.rejects(editor.saveType({ typeId: 'torsion', retry: true }))
  assert.equal(editor.currentCatalog.revisions.torsion, undefined)
})

test('1. workspace/document/selection/version bus isolates same-filename files across directories and workspaces', () => {
  const dir = makeTempDir('union-bus-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-alpha', workspaceRoot: '/tmp/ws-alpha' },
      draftStorageDir: dir,
    })
    const { bus } = services

    const docA1 = bus.openDocument({ fsPath: '/tmp/ws-alpha/dir1/notes.um', content: 'dir1' })
    const docA2 = bus.openDocument({ fsPath: '/tmp/ws-alpha/dir2/notes.um', content: 'dir2' })
    assert.equal(docA1.fileName, 'notes.um')
    assert.equal(docA2.fileName, 'notes.um')
    assert.notEqual(docA1.docKey, docA2.docKey)

    const ds1 = bus.openDocument({ uri: 'unidataset:/tables/lab.unidataset?id=1', activate: false })
    const ds2 = bus.openDocument({ uri: 'unidataset:/tables/lab.unidataset?id=2', activate: false })
    assert.notEqual(ds1.docKey, ds2.docKey)

    const updated1 = bus.updateDocument(docA1.docKey, { content: 'dir1-v2' })
    assert.equal(updated1.version, 2)
    assert.equal(bus.getDocument(docA2.docKey).version, 1)

    // Switch workspace -> bumps epoch, clears active doc from previous workspace, blocks cross-ws selection
    const wsBeta = bus.switchWorkspace({ workspaceId: 'ws-beta', workspaceRoot: '/tmp/ws-beta' })
    assert.equal(wsBeta.epoch, 2)
    assert.equal(bus.activeDocument, undefined)
    assert.throws(
      () => bus.setSelection({ docKey: docA1.docKey, kind: 'node', itemIds: ['n1'] }),
      err => err instanceof FrontendServiceError && err.code === 'STALE_WORKSPACE',
    )

    const docB1 = bus.openDocument({ fsPath: '/tmp/ws-beta/dir1/notes.um', content: 'beta-dir1' })
    assert.notEqual(docB1.docKey, docA1.docKey)
    const sel = bus.setSelection({ kind: 'node', itemIds: ['n9'], primaryId: 'n9' })
    assert.equal(sel.workspaceId, 'ws-beta')
    assert.equal(sel.docKey, docB1.docKey)
    assert.equal(sel.docVersion, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('2. A -> B -> A rapid switching rejects slow async Webview response from first visit to A', async () => {
  const dir = makeTempDir('union-aba-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-1', workspaceRoot: '/tmp/ws-1' },
      draftStorageDir: dir,
    })
    services.modules.registerModule({
      id: 'union.unimap',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['view.render', 'workspace.fs'],
    })
    await services.modules.activateModule('union.unimap')

    const docA = services.bus.openDocument({ fsPath: '/tmp/ws-1/a.um', content: 'A-content' })
    const docB = services.bus.openDocument({ fsPath: '/tmp/ws-1/b.um', content: 'B-content', activate: false })
    const panel = services.bus.openPanel({
      panelId: 'map-panel-1',
      viewType: 'unimap.canvas',
      ownerModuleId: 'union.unimap',
      docKey: docA.docKey,
    })

    let resolveSlowA
    const slowPromise = services.documents.requestPreview({
      moduleId: 'union.unimap',
      docKey: docA.docKey,
      panelId: panel.panelId,
      render: () => new Promise(resolve => { resolveSlowA = resolve }),
    })

    // Rapid switch: A -> B -> A
    services.bus.setActiveDocument(docB.docKey)
    services.bus.setActiveDocument(docA.docKey)

    resolveSlowA({ html: '<p>STALE VISIT 1</p>' })
    const staleResult = await slowPromise
    assert.equal(staleResult.ok, false)
    assert.equal(staleResult.stale, true)
    assert.equal(staleResult.reason, 'STALE_EPOCH')
    assert.equal(services.documents.getPreview(docA.docKey), undefined)

    // Fresh request on second visit to A (activeEpoch = 3) succeeds
    const freshResult = await services.documents.requestPreview({
      moduleId: 'union.unimap',
      docKey: docA.docKey,
      panelId: panel.panelId,
      render: async () => ({ html: '<p>FRESH VISIT 2</p>' }),
    })
    assert.equal(freshResult.ok, true)
    assert.equal(services.documents.getPreview(docA.docKey)?.html, '<p>FRESH VISIT 2</p>')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('3. same-filename cross-directory async response and stale docVersion response are strictly fenced', async () => {
  const dir = makeTempDir('union-same-name-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-1', workspaceRoot: '/tmp/ws-1' },
      draftStorageDir: dir,
    })
    services.modules.registerModule({
      id: 'union.unichem',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['view.render'],
    })
    await services.modules.activateModule('union.unichem')

    const file1 = services.bus.openDocument({ fsPath: '/tmp/ws-1/alpha/sample.cif', content: 'CIF-1' })
    const file2 = services.bus.openDocument({ fsPath: '/tmp/ws-1/beta/sample.cif', content: 'CIF-2', activate: false })

    let resolveFile1
    const p1 = services.documents.requestPreview({
      moduleId: 'union.unichem',
      docKey: file1.docKey,
      render: () => new Promise(resolve => { resolveFile1 = resolve }),
    })

    // Switch to same-named file in beta/
    services.bus.setActiveDocument(file2.docKey)
    resolveFile1({ html: '<div>alpha cif</div>' })
    const r1 = await p1
    assert.equal(r1.ok, false)
    assert.equal(r1.reason, 'STALE_DOCUMENT')
    assert.equal(services.documents.getPreview(file1.docKey), undefined)
    assert.equal(services.documents.getPreview(file2.docKey), undefined)

    // Now test docVersion advancement while async render is in flight
    let resolveFile2v1
    const p2 = services.documents.requestPreview({
      moduleId: 'union.unichem',
      docKey: file2.docKey,
      render: () => new Promise(resolve => { resolveFile2v1 = resolve }),
    })

    services.bus.updateDocument(file2.docKey, { content: 'CIF-2-edited' })
    resolveFile2v1({ html: '<div>beta v1</div>' })
    const r2 = await p2
    assert.equal(r2.ok, false)
    assert.equal(r2.reason, 'STALE_VERSION')
    assert.equal(services.documents.getPreview(file2.docKey), undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('4. focus change, panel hide/restore with unsaved draft, and user cancel fences', async () => {
  const dir = makeTempDir('union-focus-restore-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-1', workspaceRoot: '/tmp/ws-1' },
      draftStorageDir: dir,
    })
    services.modules.registerModule({
      id: 'union.unimap',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['view.render', 'workspace.fs'],
    })
    await services.modules.activateModule('union.unimap')

    const doc = services.bus.openDocument({ fsPath: '/tmp/ws-1/map.um', content: 'v1' })
    const panel = services.bus.openPanel({
      panelId: 'p-1',
      viewType: 'unimap.canvas',
      ownerModuleId: 'union.unimap',
      docKey: doc.docKey,
    })
    services.bus.setFocus({ target: 'webview-canvas', panelId: panel.panelId, docKey: doc.docKey })

    // 4a. Focus change fence
    const focusToken = services.fence.issueToken({
      moduleId: 'union.unimap',
      docKey: doc.docKey,
      panelId: panel.panelId,
    })
    services.bus.setFocus({ target: 'sidebar' })
    const focusDecision = services.fence.validateToken(focusToken, { requireSameFocus: true })
    assert.equal(focusDecision.accepted, false)
    assert.equal(focusDecision.reason, 'STALE_FOCUS')
    services.fence.cancel(focusToken.requestId)

    // 4b. User cancel fence
    services.bus.setFocus({ target: 'webview-canvas', panelId: panel.panelId, docKey: doc.docKey })
    let resolveCancelled
    let observedAbort = false
    const cancelPromise = services.documents.requestPreview({
      moduleId: 'union.unimap',
      docKey: doc.docKey,
      panelId: panel.panelId,
      render: signal => new Promise(resolve => {
        signal.addEventListener('abort', () => { observedAbort = true })
        resolveCancelled = resolve
      }),
    })
    assert.equal(services.fence.inflightCount, 1)
    services.fence.cancelByPanel(panel.panelId, '用户点击取消')
    assert.equal(observedAbort, true)
    resolveCancelled({ html: '<p>LATE AFTER CANCEL</p>' })
    const cancelRes = await cancelPromise
    assert.equal(cancelRes.ok, false)
    assert.equal(cancelRes.reason, 'CANCELLED')
    assert.equal(services.documents.getPreview(doc.docKey), undefined)

    // 4c. Panel hide -> stage unsaved draft -> external doc edit -> restorePanel detects resync & preserves draft
    services.documents.stageDocumentDraft({
      moduleId: 'union.unimap',
      docKey: doc.docKey,
      content: 'unsaved-user-work',
    })
    const preHideToken = services.fence.issueToken({
      moduleId: 'union.unimap',
      docKey: doc.docKey,
      panelId: panel.panelId,
    })
    services.bus.hidePanel(panel.panelId)
    services.bus.updateDocument(doc.docKey, { content: 'external-update', revision: 'rev-2' })

    const restore = services.bus.restorePanel(panel.panelId, p =>
      Boolean(services.drafts.readDraft({
        workspaceId: p.workspaceId,
        docKey: p.docKey,
        moduleId: p.ownerModuleId,
        kind: 'document',
      })),
    )
    assert.equal(restore.needsResync, true)
    assert.ok(restore.reasons.includes('document-version-changed'))
    assert.equal(restore.hasUnsavedDraft, true)

    // Pre-hide token must be rejected as STALE_PANEL / STALE_VERSION
    const preHideDecision = services.fence.validateToken(preHideToken)
    assert.equal(preHideDecision.accepted, false)

    // Draft on disk is intact
    const draft = services.drafts.readDraft({
      workspaceId: 'ws-1',
      docKey: doc.docKey,
      moduleId: 'union.unimap',
      kind: 'document',
    })
    assert.equal(draft.payload.content, 'unsaved-user-work')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('5. save failure preserves draft, concurrent edit survives save confirmation, and recovery works after restart', async () => {
  const dir = makeTempDir('union-draft-recovery-')
  try {
    const services1 = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-rec', workspaceRoot: '/tmp/ws-rec' },
      draftStorageDir: dir,
    })
    services1.modules.registerModule({
      id: 'union.unimap',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['workspace.fs'],
    })
    await services1.modules.activateModule('union.unimap')

    const d1 = services1.bus.openDocument({ fsPath: '/tmp/ws-rec/a/doc.um', content: 'init' })
    const d2 = services1.bus.openDocument({ fsPath: '/tmp/ws-rec/b/doc.um', content: 'init-b', activate: false })

    services1.documents.stageDocumentDraft({ moduleId: 'union.unimap', docKey: d1.docKey, content: 'draft-v1' })
    services1.documents.stageDocumentDraft({ moduleId: 'union.unimap', docKey: d2.docKey, content: 'draft-b-v1' })

    // Failed save must preserve draft and dirty state
    const failedSave = await services1.documents.saveDocument({
      moduleId: 'union.unimap',
      docKey: d1.docKey,
      persist: async () => { throw new Error('EACCES: read-only destination') },
    })
    assert.equal(failedSave.ok, false)
    assert.equal(failedSave.draftPreserved, true)
    assert.equal(services1.bus.getDocument(d1.docKey).dirty, true)
    assert.match(services1.bus.getDocument(d1.docKey).lastSaveError, /EACCES/)

    const scope1 = { workspaceId: 'ws-rec', docKey: d1.docKey, moduleId: 'union.unimap', kind: 'document' }
    const savedOnDisk = services1.drafts.readDraft(scope1)
    assert.equal(savedOnDisk.payload.content, 'draft-v1')
    assert.match(savedOnDisk.lastSaveError, /EACCES/)

    // Concurrent edit during in-flight save: older save must NOT clear newer draftVersion
    let resolvePersist
    const saveInFlight = services1.documents.saveDocument({
      moduleId: 'union.unimap',
      docKey: d1.docKey,
      persist: () => new Promise(resolve => { resolvePersist = resolve }),
    })
    // User types a newer edit while save is in flight
    services1.documents.stageDocumentDraft({ moduleId: 'union.unimap', docKey: d1.docKey, content: 'draft-v2-concurrent' })
    resolvePersist({ revision: 'rev-2' })
    const resInFlight = await saveInFlight
    assert.equal(resInFlight.ok, true)
    assert.equal(resInFlight.draftPreserved, true)
    assert.equal(services1.bus.getDocument(d1.docKey).dirty, true)
    assert.equal(services1.drafts.readDraft(scope1).payload.content, 'draft-v2-concurrent')

    // Simulate restart with fresh services instance pointing at same draftStorageDir
    const services2 = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-rec', workspaceRoot: '/tmp/ws-rec' },
      draftStorageDir: dir,
    })
    const recoverable = services2.drafts.listRecoverableDrafts({ workspaceId: 'ws-rec' })
    assert.equal(recoverable.length, 2)
    const rec1 = services2.drafts.recoverDraft(scope1)
    const rec2 = services2.drafts.recoverDraft({
      workspaceId: 'ws-rec',
      docKey: d2.docKey,
      moduleId: 'union.unimap',
      kind: 'document',
    })
    assert.equal(rec1.payload.content, 'draft-v2-concurrent')
    assert.equal(rec2.payload.content, 'draft-b-v1')

    // Now save cleanly -> confirms and removes draft
    services2.modules.registerModule({
      id: 'union.unimap',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['workspace.fs'],
    })
    await services2.modules.activateModule('union.unimap')
    services2.bus.openDocument({ fsPath: '/tmp/ws-rec/a/doc.um', content: rec1.payload.content })
    const finalSave = await services2.documents.saveDocument({
      moduleId: 'union.unimap',
      docKey: d1.docKey,
      persist: async () => ({ revision: 'rev-3' }),
    })
    assert.equal(finalSave.ok, true)
    assert.equal(finalSave.draftPreserved, false)
    assert.equal(services2.drafts.readDraft(scope1), undefined)
    // Directory b's draft remains untouched
    assert.equal(services2.drafts.readDraft({
      workspaceId: 'ws-rec',
      docKey: d2.docKey,
      moduleId: 'union.unimap',
      kind: 'document',
    }).payload.content, 'draft-b-v1')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('6. keybinding priority protects inputs, table cells, IME, terminal, and cleans up on disable', async () => {
  const dir = makeTempDir('union-keys-')
  try {
    const services = createFrontendServices({ draftStorageDir: dir })
    services.modules.registerModule({
      id: 'union.unikeys',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['command.register', 'command.override'],
    })
    services.modules.registerModule({
      id: 'union.core',
      version: '2.1.0',
      boundary: 'builtin',
      capabilities: ['command.register'],
    })
    await services.modules.activateModule('union.unikeys')
    await services.modules.activateModule('union.core')

    const fired = []
    services.keybindings.registerKeybinding({
      id: 'unikeys.normal.j',
      ownerModuleId: 'union.unikeys',
      key: 'j',
      priority: 50,
      when: ctx => ctx.unikeysMode === 'normal',
      handler: () => { fired.push('unikeys.j'); return true },
    })
    services.keybindings.registerKeybinding({
      id: 'unikeys.normal.i',
      ownerModuleId: 'union.unikeys',
      key: 'i',
      priority: 50,
      when: ctx => ctx.unikeysMode === 'normal',
      handler: () => { fired.push('unikeys.i'); return true },
    })
    services.keybindings.registerKeybinding({
      id: 'unikeys.normal.enter',
      ownerModuleId: 'union.unikeys',
      key: 'enter',
      priority: 50,
      when: ctx => ctx.unikeysMode === 'normal',
      handler: () => { fired.push('unikeys.enter'); return true },
    })
    services.keybindings.registerKeybinding({
      id: 'union.save',
      ownerModuleId: 'union.core',
      key: 'meta+s',
      priority: 100,
      allowInInput: true,
      allowInTableEditing: true,
      commandId: 'workbench.action.files.save',
      handler: () => { fired.push('save'); return true },
    })

    // IME composing -> passthrough
    const imeRes = await services.keybindings.resolveKeyPress(
      { focusTarget: 'editor', isComposing: true, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(imeRes.handled, false)
    assert.equal(imeRes.layer, 'ime')

    // Terminal focus -> absolute isolation
    const termRes = await services.keybindings.resolveKeyPress(
      { focusTarget: 'terminal', isComposing: false, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(termRes.handled, false)
    assert.equal(termRes.layer, 'terminal')

    // Input focus -> printable / modal keys NOT hijacked; Cmd+S allowed
    const inputJ = await services.keybindings.resolveKeyPress(
      { focusTarget: 'input', isComposing: false, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(inputJ.handled, false)
    assert.equal(inputJ.layer, 'input')

    const inputSave = await services.keybindings.resolveKeyPress(
      { focusTarget: 'input', isComposing: false, unikeysMode: 'normal' },
      { key: 's', meta: true },
    )
    assert.equal(inputSave.handled, true)
    assert.equal(inputSave.layer, 'input')
    assert.equal(inputSave.bindingId, 'union.save')

    // Table cell editing -> typing 'i'/'j' preserved; Enter/Shift+Enter commits; Escape discards; Tab advances; Cmd+S saves
    const cellType = await services.keybindings.resolveKeyPress(
      { focusTarget: 'table-cell-editing', isComposing: false, unikeysMode: 'normal' },
      { key: 'i' },
    )
    assert.equal(cellType.handled, false)
    assert.equal(cellType.layer, 'table-cell-editing')

    const cellEnter = await services.keybindings.resolveKeyPress(
      { focusTarget: 'table-cell-editing', isComposing: false, unikeysMode: 'normal' },
      { key: 'Enter' },
    )
    assert.equal(cellEnter.handled, true)
    assert.equal(cellEnter.layer, 'table-cell-editing')
    assert.equal(cellEnter.action, 'table.commitCellAndExit')

    const cellEsc = await services.keybindings.resolveKeyPress(
      { focusTarget: 'table-cell-editing', isComposing: false, unikeysMode: 'normal' },
      { key: 'Escape' },
    )
    assert.equal(cellEsc.handled, true)
    assert.equal(cellEsc.action, 'table.discardCellAndExit')

    const cellTab = await services.keybindings.resolveKeyPress(
      { focusTarget: 'table-cell-editing', isComposing: false, unikeysMode: 'normal' },
      { key: 'Tab', shift: true },
    )
    assert.equal(cellTab.handled, true)
    assert.equal(cellTab.action, 'table.commitCellAndPrev')

    // Table cell navigation -> hjkl navigates table without leaking to editor
    const cellNav = await services.keybindings.resolveKeyPress(
      { focusTarget: 'table-cell-nav', isComposing: false, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(cellNav.handled, true)
    assert.equal(cellNav.layer, 'table-cell-nav')
    assert.equal(cellNav.action, 'table.moveDown')

    // Normal editor -> unikeys handles 'j'
    const editorJ = await services.keybindings.resolveKeyPress(
      { focusTarget: 'editor', isComposing: false, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(editorJ.handled, true)
    assert.equal(editorJ.layer, 'module')
    assert.equal(editorJ.ownerModuleId, 'union.unikeys')

    // Disable unikeys -> zero leftover hijack
    await services.modules.disableModule('union.unikeys')
    assert.equal(services.keybindings.listByModule('union.unikeys').length, 0)
    const afterDisableJ = await services.keybindings.resolveKeyPress(
      { focusTarget: 'editor', isComposing: false, unikeysMode: 'normal' },
      { key: 'j' },
    )
    assert.equal(afterDisableJ.handled, false)
    assert.equal(afterDisableJ.layer, 'passthrough')
    assert.deepEqual(fired, ['save', 'unikeys.j'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('7. module capability discovery, command forwarding, and full subscription cleanup on disable', async () => {
  const dir = makeTempDir('union-modules-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-m', workspaceRoot: '/tmp/ws-m' },
      draftStorageDir: dir,
    })

    let uniditActivatedCount = 0
    services.modules.registerModule(
      {
        id: 'union.unidit',
        displayName: 'UniDit',
        version: '2.1.0',
        boundary: 'builtin',
        capabilities: ['command.register', 'service.export', 'view.render'],
        optionalCapabilities: ['gateway.client'],
        grantedOptionalCapabilities: ['gateway.client'],
        activationTriggers: ['command:unidit.projectType'],
        staticLimitations: [
          {
            kind: 'command',
            id: 'unidit.projectType',
            note: '静态菜单项在窗口重载前保持可见，禁用后由宿主提示已停用或执行回退',
          },
        ],
      },
      {
        onActivate: () => {
          uniditActivatedCount++
          services.bus.subscribeDocument('union.unidit', () => {})
          services.bus.subscribeSelection('union.unidit', () => {})
          services.typeEditor.subscribe('union.unidit', () => {})
          services.modules.registerCommand({
            id: 'unidit.projectType',
            ownerModuleId: 'union.unidit',
            requiredCapability: 'command.register',
            handler: (typeId) => `projected:${typeId}`,
            fallbackHandler: (reason, typeId) => ({ degraded: true, reason, typeId }),
          })
        },
      },
    )

    services.modules.registerModule({
      id: 'union.unimap',
      version: '2.1.0',
      boundary: 'builtin',
      dependencies: { 'union.unidit': '^2.0.0' },
      capabilities: ['command.register', 'view.render', 'workspace.fs'],
    })
    services.modules.registerModule({
      id: 'ext.dynamicView',
      version: '1.0.0',
      boundary: 'dynamic',
      capabilities: ['view.render', 'selection.emit'],
    })

    await services.modules.activateModule('union.unimap')
    assert.equal(services.modules.isModuleActive('union.unidit'), true)
    assert.equal(uniditActivatedCount, 1)
    assert.equal(services.modules.hasCapability('union.unidit', 'gateway.client'), true)
    assert.equal(services.modules.findModulesWithCapability('service.export').length, 1)

    await services.modules.activateModule('ext.dynamicView')

    // Forward command succeeds
    const fwdOk = await services.modules.forwardCommand('union.unimap', 'unidit.projectType', ['Torsion'])
    assert.equal(fwdOk.ok, true)
    assert.equal(fwdOk.value, 'projected:Torsion')

    // Dynamic subplugin cannot call builtin command
    const fwdForbidden = await services.modules.forwardCommand('ext.dynamicView', 'unidit.projectType', ['Torsion'])
    assert.equal(fwdForbidden.ok, false)
    assert.equal(fwdForbidden.error.code, 'FORBIDDEN')

    // Duplicate command registration by another active module is rejected
    assert.throws(
      () => services.modules.registerCommand({
        id: 'unidit.projectType',
        ownerModuleId: 'union.unimap',
        handler: () => 'hijack',
      }),
      err => err instanceof FrontendServiceError && err.code === 'CONFLICT',
    )

    // Stage an unsaved draft owned by union.unidit
    const doc = services.bus.openDocument({ fsPath: '/tmp/ws-m/type.ud', ownerModuleId: 'union.unidit' })
    services.documents.stageDocumentDraft({ moduleId: 'union.unidit', docKey: doc.docKey, content: 'unsaved-ud' })

    // Non-cascaded disable blocked when active dependent exists
    const impact = services.modules.inspectDisableImpact('union.unidit')
    assert.deepEqual(impact.activeDependents, ['union.unimap'])
    assert.equal(impact.activeListeners, 2)
    assert.equal(impact.recoverableDrafts, 1)
    await assert.rejects(
      () => services.modules.disableModule('union.unidit'),
      err => err instanceof FrontendServiceError && err.code === 'CONFLICT',
    )

    // Cascaded disable cleans up all listeners, commands, fences, and preserves drafts
    const disabled = await services.modules.disableModule('union.unidit', { cascade: true })
    assert.deepEqual(disabled, ['union.unimap', 'union.unidit'])
    assert.equal(services.bus.getListenerCount('union.unidit'), 0)
    assert.equal(services.bus.getListenerCount('union.unimap'), 0)
    assert.equal(services.fence.inflightCountForModule('union.unidit'), 0)
    assert.equal(services.modules.hasCapability('union.unidit', 'command.register'), false)

    // Draft survives disable
    assert.equal(services.drafts.listRecoverableDrafts({ moduleId: 'union.unidit' }).length, 1)

    // Forwarding after disable invokes fallback cleanly (or fails cleanly when fallback disallowed)
    const afterDisableFallback = await services.modules.forwardCommand('host', 'unidit.projectType', ['Torsion'])
    assert.equal(afterDisableFallback.ok, true)
    assert.equal(afterDisableFallback.usedFallback, true)

    const afterDisableNoFallback = await services.modules.forwardCommand('host', 'unidit.projectType', ['Torsion'], {
      allowFallback: false,
    })
    assert.equal(afterDisableNoFallback.ok, false)
    assert.equal(afterDisableNoFallback.error.code, 'COMMAND_UNAVAILABLE')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('8. shared type-editor validates valueType roundtrip, preserves conflict/failure drafts, and falls back when UniDit disabled', async () => {
  const dir = makeTempDir('union-type-editor-')
  try {
    let headRev = 'rev-1'
    let dropValueType = false
    let triggerConflict = false
    let types = [makeType('torsion', '二面角', 'number')]

    const primaryBackend = {
      async getCatalog(workspaceId, endpoint) {
        return {
          workspaceId,
          endpoint,
          filePath: 'UniMap/node-types.umt',
          types,
          revisions: { torsion: headRev },
          pending: [],
          diagnostics: {},
          providerMode: 'shared-gateway',
        }
      },
      async saveType(params) {
        if (triggerConflict) {
          return {
            status: 'conflict',
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            typeId: params.typeId,
            requestId: params.requestId,
            generation: params.generation,
            revision: 'rev-remote-2',
            catalog: {
              workspaceId: params.workspaceId,
              endpoint: params.endpoint,
              filePath: 'UniMap/node-types.umt',
              types: [makeType('torsion', '远端改名', 'number')],
              revisions: { torsion: 'rev-remote-2' },
              pending: [],
              diagnostics: {},
              providerMode: 'shared-gateway',
            },
          }
        }
        const savedType = dropValueType
          ? { ...params.type, slots: params.type.slots.map(s => ({ role: s.role, targetType: s.targetType })) }
          : params.type
        headRev = `rev-${params.generation}`
        types = [savedType]
        return {
          status: 'saved',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: headRev,
          catalog: {
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            filePath: 'UniMap/node-types.umt',
            types,
            revisions: { torsion: headRev },
            pending: [],
            diagnostics: {},
            providerMode: 'shared-gateway',
          },
        }
      },
    }

    const fallbackBackend = {
      async getCatalog(workspaceId, endpoint) {
        return {
          workspaceId,
          endpoint,
          filePath: 'UniMap/node-types.umt',
          types,
          revisions: { torsion: headRev },
          pending: [],
          diagnostics: {},
          providerMode: 'local-fallback',
        }
      },
      async saveType(params) {
        headRev = `fallback-${params.generation}`
        types = [params.type]
        return {
          status: 'saved',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: headRev,
          catalog: {
            workspaceId: params.workspaceId,
            endpoint: params.endpoint,
            filePath: 'UniMap/node-types.umt',
            types,
            revisions: { torsion: headRev },
            pending: [],
            diagnostics: {},
            providerMode: 'local-fallback',
          },
        }
      },
    }

    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-t', workspaceRoot: '/tmp/ws-t' },
      draftStorageDir: dir,
      typeBackend: primaryBackend,
      typeFallbackBackend: fallbackBackend,
      endpoint: 'http://127.0.0.1:18800',
    })

    const cat = await services.typeEditor.openOrRefresh({ typeId: 'torsion', panelId: 'type-panel' })
    assert.equal(cat.providerMode, 'shared-gateway')

    // Stage edit
    services.typeEditor.stageDraft({
      typeId: 'torsion',
      version: 1,
      entry: makeType('torsion', '扭转角', 'number'),
    })

    // Focus mismatch (activeTypeId changed) rejects background save
    services.typeEditor.selectType('other-type')
    await assert.rejects(
      () => services.typeEditor.saveType({ typeId: 'torsion', panelId: 'type-panel' }),
      err => err instanceof FrontendServiceError && err.code === 'STALE_FOCUS',
    )
    services.typeEditor.selectType('torsion')

    // Buggy gateway dropping valueType is caught and draft preserved
    dropValueType = true
    await assert.rejects(
      () => services.typeEditor.saveType({ typeId: 'torsion', panelId: 'type-panel' }),
      err => err instanceof FrontendServiceError && err.code === 'SAVE_FAILED',
    )
    assert.equal(services.typeEditor.getDraft('torsion').payload.entry.name, '扭转角')
    dropValueType = false

    // Conflict preserves local draft and blocks stale-revision save until user rebases
    triggerConflict = true
    const conflictReceipt = await services.typeEditor.saveType({ typeId: 'torsion', panelId: 'type-panel' })
    assert.equal(conflictReceipt.status, 'conflict')
    assert.equal(services.typeEditor.getDraft('torsion').payload.entry.name, '扭转角')
    triggerConflict = false

    await assert.rejects(
      () => services.typeEditor.saveType({ typeId: 'torsion', panelId: 'type-panel', preferFallback: true }),
      err => err instanceof FrontendServiceError && err.code === 'CONFLICT',
    )

    // User resolves conflict by discarding stale-base draft and re-staging against new revision
    services.typeEditor.discardDraft('torsion')
    services.typeEditor.stageDraft({
      typeId: 'torsion',
      version: 2,
      entry: makeType('torsion', '扭转角-已合并', 'number'),
      revision: 'rev-remote-2',
    })

    // UniDit disabled -> fallback save succeeds and cleans draft
    const fallbackReceipt = await services.typeEditor.saveType({
      typeId: 'torsion',
      panelId: 'type-panel',
      preferFallback: true,
    })
    assert.equal(fallbackReceipt.status, 'saved')
    assert.equal(fallbackReceipt.catalog.providerMode, 'local-fallback')
    assert.equal(services.typeEditor.getDraft('torsion'), undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('9. integrates cleanly with @uni/subplugin-sdk createFrontendHost with capability isolation and zero forbidden objects', async () => {
  const dir = makeTempDir('union-sdk-int-')
  try {
    const services = createFrontendServices({
      initialWorkspace: { workspaceId: 'ws-sdk', workspaceRoot: dir },
      draftStorageDir: dir,
    })

    const host = createFrontendHost({
      apiVersion: FRONTEND_SDK_API_VERSION,
      resourceBaseDir: dir,
      dynamicResourceBaseDir: dir,
      hostServices: services.toSubpluginHostServices(),
    })

    let observedSelection
    let pilotApiRef

    host.register({
      manifest: {
        schemaVersion: 1,
        id: 'union.pilot',
        version: '1.0.0',
        apiVersion: FRONTEND_SDK_API_VERSION,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['view.render', 'command.register', 'workspace.fs', 'service.export'],
        optionalCapabilities: [],
        resourceRoot: 'builtin/pilot',
        activationTriggers: ['explicit'],
      },
      async load() {
        return {
          setup(api) {
            pilotApiRef = api
            services.modules.registerModule({
              id: 'union.pilot',
              version: '1.0.0',
              boundary: 'builtin',
              capabilities: ['view.render', 'command.register', 'workspace.fs', 'service.export'],
            })
            void services.modules.activateModule('union.pilot')

            const busSvc = api.hostService('union.contextBus')
            const cmdSvc = api.hostService('union.commands')
            const docSvc = api.hostService('union.documents')

            const sub = busSvc.subscribeSelection('union.pilot', sel => {
              observedSelection = sel
            })
            api.registerDisposable(sub)

            const doc = docSvc.openDocument({ fsPath: path.join(dir, 'pilot.um'), content: 'pilot' })
            const cmd = cmdSvc.registerCommand({
              id: 'pilot.ping',
              ownerModuleId: 'union.pilot',
              handler: () => doc.docKey,
            })
            api.registerDisposable(cmd)
          },
        }
      },
    })

    host.register({
      manifest: {
        schemaVersion: 1,
        id: 'ext.viewer',
        version: '1.0.0',
        apiVersion: FRONTEND_SDK_API_VERSION,
        boundary: 'dynamic',
        dependencies: {},
        capabilities: ['view.render', 'selection.emit'],
        optionalCapabilities: [],
        resourceRoot: 'dynamic/viewer',
        activationTriggers: ['view:ext.viewer.panel'],
        sha256: 'b'.repeat(64),
      },
      async load() {
        return {
          setup(api) {
            // Dynamic subplugin CAN emit selection
            const selSvc = api.hostService('union.selection')
            selSvc.emitSelection({ kind: 'node', itemIds: ['node-42'], primaryId: 'node-42' })
            // Dynamic subplugin CANNOT access builtin-only commands or typeEditor services
            assert.throws(
              () => api.hostService('union.commands'),
              err => err.code === 'FORBIDDEN',
            )
            assert.throws(
              () => api.hostService('union.typeEditor'),
              err => err.code === 'FORBIDDEN',
            )
          },
        }
      },
    })

    await host.activate('union.pilot')
    await host.trigger('view:ext.viewer.panel')

    assert.equal(observedSelection?.primaryId, 'node-42')
    const pingRes = await services.modules.forwardCommand('host', 'pilot.ping')
    assert.equal(pingRes.ok, true)
    assert.equal(
      pingRes.value,
      canonicalDocIdentity({ fsPath: path.join(dir, 'pilot.um') }, 'ws-sdk').docKey,
    )

    // Deactivate pilot in both Cordis host and frontend services -> zero leftover listeners & late calls blocked
    await host.deactivate('union.pilot')
    await services.modules.disableModule('union.pilot')
    assert.equal(services.bus.getListenerCount('union.pilot'), 0)
    assert.throws(() => pilotApiRef.hostService('union.contextBus'), err => err.code === 'FORBIDDEN')

    await host.dispose()
    await services.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('type draft generations on disk protect unsaved work even after restart', async t => {
  const { open } = localTypeServices(t)
  const first = await open()
  const typeId = 'custom-type'
  first.stageDraft({ typeId, version: 7, entry: makeType(typeId, '本地未保存') })
  const second = await open()
  assert.throws(() => second.stageDraft({
    typeId, version: 1, entry: makeType(typeId, '新类型'),
  }), { code: 'STALE_VERSION' })
  assert.equal(first.getDraft(typeId).payload.entry.name, '本地未保存')
})

test('new type drafts are discoverable only in their own workspace and endpoint', async t => {
  const { open } = localTypeServices(t)
  const typeId = 'custom-type'
  for (const [workspace, endpoint, name] of [
    ['a', 'local://test', 'visible'], ['a', 'local://other', 'other endpoint'],
    ['b', 'local://test', 'other workspace'],
  ]) {
    const host = await open(workspace, endpoint)
    host.stageDraft({ typeId, version: 7, entry: makeType(typeId, name) })
  }
  const editor = await open('a')
  assert.deepEqual(editor.listDrafts().map(d => d.entry.name), ['visible'])
  assert.equal(editor.generations()[typeId], 7)
  assert.equal(editor.currentCatalog.types.length, 0)
})

test('two type sessions cannot overwrite, submit or discard an unseen draft from another window', async t => {
  const { open } = localTypeServices(t)
  const first = await open()
  const typeId = 'torsion'
  first.stageDraft({ typeId, version: 1, entry: makeType(typeId, '共同草稿') })
  const other = await open()
  other.listDrafts()
  first.stageDraft({ typeId, version: 2, entry: makeType(typeId, '另一窗口刚刚输入') })
  assert.throws(() => other.stageDraft({ typeId, version: 3, entry: makeType(typeId, '没有看到新草稿') }), { code: 'CONFLICT' })
  await assert.rejects(other.saveType({ typeId }), { code: 'CONFLICT' })
  assert.throws(() => other.discardDraft(typeId), { code: 'CONFLICT' })
  assert.equal(first.getDraft(typeId).payload.entry.name, '另一窗口刚刚输入')
  assert.equal((await open()).currentCatalog.types.length, 0)
})

test('an older pending receipt preserves later edits and successful retry only clears the submitted generation', async t => {
  const { open } = localTypeServices(t)
  const editor = await open()
  const typeId = 'torsion'
  const base = editor.currentCatalog
  const entry = makeType(typeId, '等待投影')
  const newer = makeType(typeId, '保存期间用户输入')
  const catalog = { ...base, types: [entry], revisions: { [typeId]: 'r1' }, pending: [typeId] }
  editor.setBackend({
    async saveType(params) {
      return { ...params, status: params.retry ? 'saved' : 'pending', revision: 'r1',
        catalog: { ...catalog, pending: params.retry ? [] : [typeId] } }
    },
  })
  editor.stageDraft({ typeId, version: 1, entry })
  const pending = editor.saveType({ typeId })
  editor.stageDraft({ typeId, version: 2, entry: newer })
  await pending
  assert.deepEqual(editor.getDraft(typeId).payload.entry, newer)
  assert.equal(editor.getDraft(typeId).payload.pendingVersion, 1)
  await editor.saveType({ typeId, retry: true })
  assert.deepEqual(editor.getDraft(typeId).payload.entry, newer)
  assert.equal(editor.getDraft(typeId).payload.pendingVersion, undefined)
  assert.equal(editor.getDraft(typeId).payload.revision, 'r1')
})

test('receipt must confirm the submitted type, scope and revision before retiring the draft', async t => {
  const { open } = localTypeServices(t)
  const editor = await open()
  const typeId = 'torsion'
  const entry = makeType(typeId, '保留原文')
  editor.stageDraft({ typeId, version: 1, entry })
  const catalog = { ...editor.currentCatalog, types: [entry], revisions: { [typeId]: 'r1' } }
  for (const patch of [
    { types: [] }, { types: [{ ...entry, name: '旧名称' }] },
    { workspaceId: 'other' }, { endpoint: 'other' }, { revisions: { [typeId]: 'other' } },
  ]) {
    editor.setBackend({
      async saveType(params) {
        return { ...params, status: 'saved', revision: 'r1', catalog: { ...catalog, ...patch } }
      },
    })
    await assert.rejects(editor.saveType({ typeId }), { code: 'SAVE_FAILED' })
    assert.deepEqual(editor.getDraft(typeId).payload.entry, entry)
  }
})

test('reopening after another window saves can edit against the newly committed revision', async t => {
  const { open } = localTypeServices(t)
  const first = await open()
  const other = await open()
  first.stageDraft({ typeId: 'torsion', version: 1, entry: makeType('torsion', '初稿') })
  other.listDrafts()
  await other.saveType({ typeId: 'torsion' })
  await first.openOrRefresh()
  assert.deepEqual(first.listDrafts(), [])
  const receipt = await saveLocalType(first, '修订稿', 2)
  assert.equal(receipt.status, 'saved')
})

test('two hosts entering a type draft write together cannot both succeed', async t => {
  const { open, dir } = localTypeServices(t)
  const a = await open()
  const b = createFrontendServices({
    draftStorageDir: dir, initialWorkspace: { workspaceId: 'ws', workspaceRoot: '/workspace' }, endpoint: 'local://test',
  })
  t.after(() => b.dispose())
  const typeId = 'torsion'
  await b.typeEditor.openOrRefresh({ typeId })
  const save = b.drafts.saveDraft.bind(b.drafts)
  b.drafts.saveDraft = (...args) => {
    assert.throws(() => a.stageDraft({ typeId, version: 1, entry: makeType(typeId, '并发写入') }), { code: 'CONFLICT' })
    return save(...args)
  }
  b.typeEditor.stageDraft({ typeId, version: 1, entry: makeType(typeId, '已拿到写权限') })
  assert.equal(a.getDraft(typeId).payload.entry.name, '已拿到写权限')
})

test('a crashed host does not permanently lock its type draft', async t => {
  const { open, dir } = localTypeServices(t)
  const a = await open()
  const typeId = 'torsion'
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createFrontendServices } from ${JSON.stringify(pathToFileURL(path.join(servicesDir, 'dist/frontendServices.js')).href)}
    const b = createFrontendServices({
      draftStorageDir: ${JSON.stringify(dir)}, initialWorkspace: { workspaceId: 'ws', workspaceRoot: '/workspace' }, endpoint: 'local://test',
    })
    await b.typeEditor.openOrRefresh({ typeId: 'torsion' })
    b.drafts.saveDraft = () => process.exit(42)
    b.typeEditor.stageDraft({ typeId: 'torsion', version: 1, entry: { id: 'torsion', name: '测试', slots: [] } })
  `])
  assert.equal(child.status, 42, child.stderr.toString())
  a.stageDraft({ typeId, version: 1, entry: makeType(typeId, '重启后') })
  assert.equal(a.getDraft(typeId).payload.entry.name, '重启后')
})
