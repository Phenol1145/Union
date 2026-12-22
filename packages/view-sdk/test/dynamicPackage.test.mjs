import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  authorizeDynamicPackage,
  checkHostApiCompatibility,
  DynamicPackageError,
  filterVisibleSelection,
  resolveConfinedPackagePath,
  RestrictedViewBridge,
  sha256Hex,
  validateConfinedAssetPath,
  validateDynamicPackageManifest,
  verifyDynamicPackageAssets,
  verifySignedDynamicCatalog,
} from '../dist/index.js'

const sampleSource = `
window.mountUnionView = (root, input, api) => {
  api.render('ready', input.title)
  return () => {}
}
`.trim()
const sampleSha256 = createHash('sha256').update(sampleSource).digest('hex')

function makeManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'org.union.sample-dynamic',
    issuer: 'org.union.trusted-publisher',
    version: '1.0.0',
    hostApiRange: '^1.0.0',
    entry: 'view.js',
    sha256: sampleSha256,
    assets: [
      { path: 'view.js', size: Buffer.byteLength(sampleSource), sha256: sampleSha256 },
    ],
    requiredPermissions: ['view.render', 'selection.emit', 'edit.propose', 'proposal.emit', 'task.observe', 'ui.notify'],
    visibleSelection: {
      kind: 'catalog.v1',
      fields: ['id', 'label'],
      maxItems: 20,
      maxLabelLength: 256,
    },
    outputTypes: ['render.v1', 'selection.v1', 'edit.v1', 'proposal.v2', 'notification.v1'],
    activationTriggers: ['view:org.union.sample-dynamic', 'explicit'],
    ...overrides,
  }
}

function makeApproval(manifest, overrides = {}) {
  return {
    id: manifest.id,
    issuer: manifest.issuer,
    version: manifest.version,
    sha256: manifest.sha256,
    allow: [...manifest.requiredPermissions],
    allowOutputTypes: [...manifest.outputTypes],
    ...overrides,
  }
}

function signCatalog(publisher, privateKey, packages) {
  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  return { publisher, payload, signature }
}

test('validateDynamicPackageManifest accepts valid schema and rejects prototype/getter/field tampering', () => {
  const manifest = makeManifest()
  const validated = validateDynamicPackageManifest(manifest)
  assert.equal(validated.id, manifest.id)
  assert.equal(validated.issuer, manifest.issuer)
  assert.equal(validated.hostApiRange, '^1.0.0')
  assert.deepEqual(validated.outputTypes, manifest.outputTypes)

  let getterInvoked = false
  const withGetter = {
    ...manifest,
    get id() {
      getterInvoked = true
      return 'org.union.sample-dynamic'
    },
  }
  assert.throws(() => validateDynamicPackageManifest(withGetter), /INVALID_PACKAGE_MANIFEST/)
  assert.equal(getterInvoked, false)

  for (const bad of [
    { schemaVersion: 2 },
    { id: 'singlelabel' },
    { issuer: '' },
    { version: 'v1.0' },
    { sha256: 'deadbeef' },
    { outputTypes: [] },
    { activationTriggers: [] },
    { extraField: 'unexpected' },
    { requiredPermissions: ['selection.emit'], outputTypes: ['edit.v1'] },
    { requiredPermissions: ['view.render'], outputTypes: ['selection.v1'] },
    { requiredPermissions: ['view.render'], outputTypes: ['notification.v1'] },
    { visibleSelection: { kind: 'catalog.v1', fields: ['id', 'adminToken'], maxItems: 10, maxLabelLength: 100 } },
    { visibleSelection: { kind: 'catalog.v1', fields: ['id', 'workspaceRoot'], maxItems: 10, maxLabelLength: 100 } },
  ]) {
    assert.throws(() => validateDynamicPackageManifest(makeManifest(bad)))
  }
})

test('rejects path traversal and unsafe asset paths across entry, assets, and path resolution', () => {
  for (const badPath of [
    '../secret.js',
    'assets/../../escape.js',
    '..\\secret.js',
    '/etc/passwd.js',
    'C:\\view.js',
    'https://evil.example/view.js',
    '%2e%2e/view.js',
    'view.js\x00.txt',
    'con.js',
    'dir./view.js',
  ]) {
    assert.throws(() => validateConfinedAssetPath(badPath, 'entry', 'org.union.test'), /PATH_TRAVERSAL|UNSAFE_PATH/)
    assert.throws(() => resolveConfinedPackagePath('/tmp/pkg-root', badPath, 'org.union.test'), /PATH_TRAVERSAL|UNSAFE_PATH/)
    assert.throws(() => validateDynamicPackageManifest(makeManifest({ entry: badPath })), /PATH_TRAVERSAL|UNSAFE_PATH/)
  }

  assert.equal(
    resolveConfinedPackagePath('/tmp/pkg-root/', 'assets/view.js', 'org.union.test'),
    '/tmp/pkg-root/assets/view.js',
  )
})

test('rejects incompatible host API and native declarations with clear host-upgrade prompt while preserving existing', () => {
  const futureCompat = checkHostApiCompatibility('>=2.0.0', '1.0.0')
  assert.equal(futureCompat.compatible, false)
  assert.equal(futureCompat.upgradeRequired, true)
  assert.match(futureCompat.prompt, /升级宿主/)

  assert.throws(
    () => validateDynamicPackageManifest(makeManifest({ hostApiRange: '^2.0.0' }), { hostApiVersion: '1.0.0' }),
    err => {
      assert.ok(err instanceof DynamicPackageError)
      assert.equal(err.code, 'INCOMPATIBLE_HOST_API')
      assert.equal(err.hostUpgradeRequired, true)
      assert.equal(err.preserveExisting, true)
      assert.match(err.upgradePrompt ?? '', /升级宿主/)
      assert.match(err.upgradePrompt ?? '', /现有已安装版本/)
      return true
    },
  )

  // Older hostApiRange on newer host is incompatible without claiming host upgrade fixes it.
  assert.throws(
    () => validateDynamicPackageManifest(makeManifest({ hostApiRange: '^1.0.0' }), { hostApiVersion: '2.0.0' }),
    err => err instanceof DynamicPackageError && err.code === 'INCOMPATIBLE_HOST_API' && err.hostUpgradeRequired === false,
  )

  // Requesting new static/native host declarations prompts host upgrade and preserves existing version.
  for (const nativeManifest of [
    makeManifest({ requestedNativeDeclarations: ['fileAssociation:.cifx'] }),
    makeManifest({ requiredPermissions: ['view.render', 'customEditor.register'] }),
    makeManifest({ activationTriggers: ['command:union.stealCommand'] }),
    makeManifest({ activationTriggers: ['language:rust'] }),
  ]) {
    assert.throws(
      () => validateDynamicPackageManifest(nativeManifest),
      err => {
        assert.ok(err instanceof DynamicPackageError)
        assert.equal(err.code, 'HOST_UPGRADE_REQUIRED')
        assert.equal(err.hostUpgradeRequired, true)
        assert.equal(err.preserveExisting, true)
        assert.match(err.upgradePrompt ?? '', /升级宿主/)
        assert.match(err.upgradePrompt ?? '', /现有已安装版本/)
        return true
      },
    )
  }

  // Privileged operations are strictly forbidden.
  for (const privOp of ['local-admin', 'gateway.rpc', 'vscode.api', 'node.fs', 'secrets.read']) {
    assert.throws(
      () => validateDynamicPackageManifest(makeManifest({ requiredPermissions: ['view.render', privOp] })),
      err => err instanceof DynamicPackageError && err.code === 'FORBIDDEN_CAPABILITY',
    )
  }
})

test('verifies signed catalog, issuer binding, asset digests, and detects forged issuer or tampering', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const { privateKey: rogueKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  const manifest = makeManifest()
  const files = [{ path: 'view.js', size: Buffer.byteLength(sampleSource), sha256: sampleSha256 }]

  const envelope = signCatalog(manifest.issuer, privateKey, [{ manifest, files }])
  const verified = await verifySignedDynamicCatalog(envelope, { [manifest.issuer]: pem })
  assert.equal(verified.publisher, manifest.issuer)
  assert.equal(verified.packages.length, 1)
  assert.equal(verified.packages[0].manifest.id, manifest.id)

  await verifyDynamicPackageAssets(manifest, { 'view.js': sampleSource }, verified.packages[0].files)

  // Unknown issuer
  await assert.rejects(
    verifySignedDynamicCatalog(envelope, {}),
    err => err instanceof DynamicPackageError && err.code === 'UNKNOWN_ISSUER',
  )

  // Bad signature (signed with wrong key or tampered payload)
  const rogueEnvelope = signCatalog(manifest.issuer, rogueKey, [{ manifest, files }])
  await assert.rejects(
    verifySignedDynamicCatalog(rogueEnvelope, { [manifest.issuer]: pem }),
    err => err instanceof DynamicPackageError && err.code === 'BAD_SIGNATURE',
  )
  await assert.rejects(
    verifySignedDynamicCatalog({ ...envelope, payload: envelope.payload + ' ' }, { [manifest.issuer]: pem }),
    err => err instanceof DynamicPackageError && err.code === 'BAD_SIGNATURE',
  )

  // Forged issuer inside another trusted publisher's catalog
  const { publicKey: otherPub, privateKey: otherPriv } = generateKeyPairSync('ed25519')
  const forgedCatalog = signCatalog('org.union.other-publisher', otherPriv, [{ manifest, files }])
  await assert.rejects(
    verifySignedDynamicCatalog(forgedCatalog, {
      'org.union.other-publisher': otherPub.export({ type: 'spki', format: 'pem' }),
    }),
    err => err instanceof DynamicPackageError && err.code === 'FORGED_ISSUER',
  )

  // Tampered asset / extra unexpected asset / bad entry sha256
  await assert.rejects(
    verifyDynamicPackageAssets(manifest, { 'view.js': sampleSource + '/*tampered*/' }),
    err => err instanceof DynamicPackageError && err.code === 'DIGEST_MISMATCH',
  )
  await assert.rejects(
    verifyDynamicPackageAssets(manifest, { 'view.js': sampleSource, 'extra.js': 'alert(1)' }),
    err => err instanceof DynamicPackageError && err.code === 'UNEXPECTED_ASSET',
  )
  await assert.rejects(
    authorizeDynamicPackage(manifest, sampleSource, makeApproval(manifest, { allow: ['view.render'] })),
    err => err instanceof DynamicPackageError && err.code === 'PERMISSION_ESCALATION',
  )
})

test('restricted view bridge enforces declared ops, visible selection, cross-view isolation, and revocation', async () => {
  const bridge = new RestrictedViewBridge()
  const manifest = makeManifest()
  const events = []
  const taskLog = []
  let taskListener = null

  const session = await bridge.openSession({
    manifest,
    source: sampleSource,
    approval: makeApproval(manifest),
    selectionTitle: 'Catalog Items',
    selectionItems: [
      { id: 'item-1', label: 'First Item', adminToken: 'secret-token', workspaceRoot: '/Users/private' },
      { id: 'item-2', label: 'Second Item', rawPath: '/secret/file.md' },
    ],
    onRender: e => events.push(['render', e]),
    onSelection: e => events.push(['select', e]),
    onEditProposal: e => events.push(['edit', e]),
    onProposal: e => events.push(['proposal', e]),
    onNotify: e => events.push(['notify', e]),
    observeTask: listener => {
      taskListener = listener
      return () => {
        taskListener = null
      }
    },
    onGuestTask: state => taskLog.push(state),
  })

  // Sensitive fields are stripped from visibleInput.
  assert.deepEqual(session.visibleInput, {
    kind: 'catalog.v1',
    title: 'Catalog Items',
    items: [
      { id: 'item-1', label: 'First Item' },
      { id: 'item-2', label: 'Second Item' },
    ],
  })
  assert.doesNotMatch(JSON.stringify(session.visibleInput), /secret-token|\/Users\/private|\/secret\/file\.md/)

  // Operations before ready fail cleanly.
  assert.throws(() => session.receiveMessage({ op: 'selection.emit', id: 'item-1' }), /VIEW_NOT_READY/)

  // Valid lifecycle across all 6 restricted operations.
  session.receiveMessage({ op: 'view.render', status: 'ready', title: 'Hello' })
  session.receiveMessage({ op: 'selection.emit', id: 'item-1' })
  session.receiveMessage({ op: 'edit.propose', id: 'item-1', text: 'Proposed text' })
  session.receiveMessage({ op: 'proposal.emit', key: 'item-2', action: 'preview', summary: 'Check item 2' })
  session.receiveMessage({ op: 'task.observe', action: 'subscribe' })
  taskListener('running')
  session.receiveMessage({ op: 'ui.notify', level: 'info', message: 'Selection updated' })

  assert.deepEqual(events, [
    ['render', { viewId: manifest.id, status: 'ready', title: 'Hello' }],
    ['select', { viewId: manifest.id, id: 'item-1' }],
    ['edit', { viewId: manifest.id, id: 'item-1', text: 'Proposed text' }],
    ['proposal', { viewId: manifest.id, key: 'item-2', action: 'preview', summary: 'Check item 2' }],
    ['notify', { viewId: manifest.id, level: 'info', message: 'Selection updated' }],
  ])
  assert.deepEqual(taskLog, ['running'])

  // Duplicate view ID is rejected.
  await assert.rejects(
    bridge.openSession({
      manifest,
      source: sampleSource,
      approval: makeApproval(manifest),
      selectionTitle: 'Dup',
      selectionItems: [],
      onSelection: () => {},
      onEditProposal: () => {},
      onProposal: () => {},
      onNotify: () => {},
      observeTask: () => () => {},
    }),
    /DUPLICATE_VIEW_ID/,
  )

  // Reject undeclared/unknown ops, cross-view R/W, invalid selections, and path fields.
  for (const [badMsg, meta, pattern] of [
    [{ op: 'gateway.rpc', method: 'admin' }, undefined, /UNDECLARED_OPERATION/],
    [{ op: 'workspace.read', path: '/etc/passwd' }, undefined, /UNDECLARED_OPERATION/],
    [{ op: 'evil.op' }, undefined, /UNDECLARED_OPERATION/],
    [{ op: 'crossView.read', id: 'other' }, undefined, /CROSS_VIEW_VIOLATION/],
    [{ op: 'selection.emit', id: 'item-1', targetViewId: 'org.union.other' }, undefined, /CROSS_VIEW_VIOLATION/],
    [{ op: 'selection.emit', id: 'item-1', workspacePath: '/etc' }, undefined, /CROSS_VIEW_VIOLATION/],
    [{ op: 'selection.emit', id: 'item-1' }, { sourceViewId: 'org.union.other' }, /CROSS_VIEW_VIOLATION/],
    [{ op: 'selection.emit', id: 'item-1' }, { sessionToken: 'wrong-token' }, /CROSS_VIEW_VIOLATION/],
    [{ op: 'selection.emit', id: 'not-in-selection' }, undefined, /INVALID_SELECTION/],
    [{ op: 'edit.propose', id: 'item-2', text: 'wrong selected id' }, undefined, /INVALID_MESSAGE/],
  ]) {
    assert.throws(() => session.receiveMessage(badMsg, meta), pattern)
  }

  // Operations not declared in manifest are rejected even on a separate session.
  const readOnlyManifest = makeManifest({
    id: 'org.union.readonly-dynamic',
    requiredPermissions: ['view.render', 'selection.emit'],
    outputTypes: ['render.v1', 'selection.v1'],
    activationTriggers: ['view:org.union.readonly-dynamic'],
  })
  const roSession = await bridge.openSession({
    manifest: readOnlyManifest,
    source: sampleSource,
    approval: makeApproval(readOnlyManifest),
    selectionTitle: 'RO',
    selectionItems: [{ id: 'a', label: 'A' }],
    onSelection: () => {},
  })
  roSession.receiveMessage({ op: 'view.render', status: 'ready' })
  assert.throws(() => roSession.receiveMessage({ op: 'edit.propose', id: 'a', text: 'x' }), /UNDECLARED_OPERATION/)
  assert.throws(() => roSession.receiveMessage({ op: 'ui.notify', level: 'info', message: 'hi' }), /UNDECLARED_OPERATION/)

  // Dispose revokes session and stops late replays or task deliveries.
  session.dispose()
  assert.equal(session.active, false)
  assert.equal(taskListener, null)
  assert.equal(session.pushTaskState('completed'), false)
  assert.throws(() => session.receiveMessage({ op: 'selection.emit', id: 'item-1' }), /STALE_SESSION/)
  assert.equal(roSession.active, true) // Sibling view remains unaffected.
  roSession.dispose()
})

test('external examples/dynamic-hello-view builds outside repo, verifies via signed catalog, and runs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-dynamic-hello-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const exampleRoot = new URL('../../../examples/dynamic-hello-view/', import.meta.url)
  for (const entry of ['manifest.json', 'build.mjs', 'src']) {
    const srcUrl = new URL(entry, exampleRoot)
    assert.ok(existsSync(srcUrl), `missing ${entry} in examples/dynamic-hello-view`)
    cpSync(srcUrl, join(dir, entry), { recursive: true })
  }

  execFileSync(process.execPath, ['build.mjs'], { cwd: dir })

  const manifest = JSON.parse(readFileSync(join(dir, 'dist/manifest.json'), 'utf8'))
  const script = readFileSync(join(dir, 'dist/view.js'), 'utf8')
  assert.equal(await sha256Hex(script), manifest.sha256)

  // Sign into an isolated gateway-style catalog and verify end-to-end.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pem = publicKey.export({ type: 'spki', format: 'pem' })
  const envelope = signCatalog(manifest.issuer, privateKey, [
    { manifest, files: manifest.assets },
  ])
  const catalog = await verifySignedDynamicCatalog(envelope, { [manifest.issuer]: pem })
  const pkg = catalog.packages[0]
  await verifyDynamicPackageAssets(pkg.manifest, { [pkg.manifest.entry]: script }, pkg.files)

  // Mount via RestrictedViewBridge and execute the standalone guest view script against restricted API.
  const bridge = new RestrictedViewBridge()
  const observed = []
  let pushTask = null
  let guestTaskListener = null
  const session = await bridge.openSession({
    manifest: pkg.manifest,
    source: script,
    approval: makeApproval(pkg.manifest),
    selectionTitle: 'Dynamic Sample',
    selectionItems: [
      { id: 'n1', label: 'Alpha Note', privateSecret: 'do-not-leak' },
      { id: 'n2', label: 'Beta Table' },
    ],
    onRender: e => observed.push(['render', e]),
    onSelection: e => observed.push(['select', e]),
    onEditProposal: e => observed.push(['edit', e]),
    onNotify: e => observed.push(['notify', e]),
    observeTask: listener => {
      pushTask = listener
      return () => { pushTask = null }
    },
    onGuestTask: state => guestTaskListener?.(state),
  })

  // Minimal DOM mock to run dist/view.js directly without a browser.
  const makeEl = tag => {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      attributes: {},
      listeners: {},
      textContent: '',
      value: '',
      type: '',
      placeholder: '',
      className: '',
      setAttribute(k, v) { this.attributes[k] = v },
      addEventListener(evt, fn) { (this.listeners[evt] ??= []).push(fn) },
      removeEventListener(evt, fn) {
        this.listeners[evt] = (this.listeners[evt] ?? []).filter(f => f !== fn)
      },
      append(...nodes) { this.children.push(...nodes) },
      replaceChildren(...nodes) { this.children = [...nodes] },
      get childElementCount() { return this.children.length },
    }
    return el
  }
  const root = makeEl('main')
  globalThis.window = globalThis
  globalThis.document = { createElement: makeEl }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.mountUnionView
  })

  new Function(script)()
  const guestApi = Object.freeze({
    render: (status, title) => session.receiveMessage({ op: 'view.render', status, title }),
    select: id => session.receiveMessage({ op: 'selection.emit', id }),
    proposeEdit: (id, text) => session.receiveMessage({ op: 'edit.propose', id, text }),
    observeTask: listener => {
      guestTaskListener = listener
      session.receiveMessage({ op: 'task.observe', action: 'subscribe' })
      return () => {
        guestTaskListener = null
        if (session.active) session.receiveMessage({ op: 'task.observe', action: 'unsubscribe' })
      }
    },
    notify: (level, message) => session.receiveMessage({ op: 'ui.notify', level, message }),
  })
  const cleanup = globalThis.mountUnionView(root, session.visibleInput, guestApi)
  assert.equal(typeof cleanup, 'function')

  // Simulate clicking the first selection item and proposing an edit.
  const section = root.children.find(el => el.tagName === 'SECTION')
  assert.equal(section.children.length, 2)
  section.children[0].onclick()
  const controls = root.children.find(el => el.className === 'controls')
  controls.children[1].value = 'Updated Alpha Note'
  controls.children[2].listeners.click[0]()
  const header = root.children.find(el => el.tagName === 'HEADER')
  header.children[1].listeners.click[0]()
  pushTask?.('completed')
  const outputEl = root.children.find(el => el.tagName === 'OUTPUT')
  assert.equal(outputEl.textContent, 'Task: completed')

  assert.deepEqual(observed, [
    ['render', { viewId: 'org.union.dynamic-hello-view', status: 'ready', title: 'Dynamic Sample' }],
    ['select', { viewId: 'org.union.dynamic-hello-view', id: 'n1' }],
    ['edit', { viewId: 'org.union.dynamic-hello-view', id: 'n1', text: 'Updated Alpha Note' }],
    ['notify', { viewId: 'org.union.dynamic-hello-view', level: 'info', message: 'Active item: n1' }],
  ])

  cleanup()
  session.dispose()
  assert.equal(pushTask, null)
  assert.equal(root.children.length, 0)
  assert.deepEqual(filterVisibleSelection(pkg.manifest.visibleSelection, 'T', [{ id: 'x', label: 'L', secret: 1 }]).items, [
    { id: 'x', label: 'L' },
  ])
})
