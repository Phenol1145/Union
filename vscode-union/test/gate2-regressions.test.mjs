import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix, inspectSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-gate2-reg-'))
const compileDir = path.join(workRoot, 'compile')
await buildSingleHostVsix({ repoRoot, compileOnly: true, outDir: compileDir })

const req = createRequire(path.join(repoRoot, 'package.json'))
const esbuild = req('esbuild')
const kernelBundlePath = path.join(compileDir, 'dist', 'kernel.cjs')
await esbuild.build({
  entryPoints: [path.join(unionDir, 'src', 'host', 'kernel.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode', 'node:sqlite'],
  alias: {
    '@uni/subplugin-sdk': path.join(repoRoot, 'packages', 'subplugin-sdk', 'dist', 'index.js'),
    '@uni/gateway-client': path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js'),
    '@uni/platform-contracts': path.join(repoRoot, 'packages', 'platform-contracts', 'dist', 'index.js'),
  },
  outfile: kernelBundlePath,
  logLevel: 'silent',
})

const { SingleHostKernel } = await import(pathToFileURL(kernelBundlePath).href)
const manifestReport = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'dist', 'manifest-report.json'), 'utf8'),
)
const packageManifest = JSON.parse(
  fs.readFileSync(path.join(compileDir, 'package.single-host.json'), 'utf8'),
)

function createMockMemento(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    get(key, defaultValue) {
      return store.has(key) ? store.get(key) : defaultValue
    },
    async update(key, value) {
      if (value === undefined) store.delete(key)
      else store.set(key, value)
    },
  }
}

function createMockAdapter(options = {}) {
  const commands = new Map(Object.entries(options.builtinCommands ?? {}))
  const contexts = new Map()
  const warnings = []
  return {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDir,
    globalStoragePath: options.globalStoragePath ?? path.join(workRoot, `gs-${Math.random().toString(16).slice(2)}`),
    workspaceState: options.workspaceState ?? createMockMemento(),
    globalState: options.globalState ?? createMockMemento(),
    workspaceFolders: options.workspaceFolders ?? [
      { name: 'ws-gate2', uri: { fsPath: '/tmp/ws-gate2', toString: () => 'file:///tmp/ws-gate2' } },
    ],
    textDocuments: [],
    activeTextEditor: undefined,
    extensionsAll: [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
    commands,
    contexts,
    warnings,
    registerCommand(id, handler) {
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      if (id === 'setContext') {
        contexts.set(String(args[0]), args[1])
        return undefined
      }
      const fn = commands.get(id)
      if (!fn) throw new Error(`Command not found: ${id}`)
      return fn(...args)
    },
    registerWebviewViewProvider: () => ({ dispose: () => {} }),
    registerTreeDataProvider: () => ({ dispose: () => {} }),
    createTreeView: () => ({
      visible: false,
      onDidChangeVisibility: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    registerCustomEditorProvider: () => ({ dispose: () => {} }),
    createWebviewPanel: (viewType, title) => ({
      viewType,
      title,
      webview: { html: '', options: {} },
      onDidDispose: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    onDidOpenTextDocument: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async (msg) => {
      warnings.push(msg)
      return undefined
    },
    showErrorMessage: async () => undefined,
  }
}

test('Finding 1: built-in VS Code `type` command is never hijacked or swallowed in manifest or kernel', async () => {
  assert.equal(packageManifest.activationEvents.includes('onCommand:type'), false)
  assert.equal(
    packageManifest.activationEvents.some((e) => e.startsWith('onCommand:default:') || e.startsWith('onCommand:vscode.')),
    false,
  )
  assert.equal(Object.hasOwn(manifestReport.commandOwnership, 'type'), false)

  const typed = []
  const adapter = createMockAdapter({
    builtinCommands: {
      type: (args) => {
        typed.push(args?.text ?? '')
        return 'native-typed'
      },
    },
  })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()

  // Native `type` handler must remain intact before, during, and after unikeys enable/disable
  assert.equal(await adapter.executeCommand('type', { text: 'abc' }), 'native-typed')
  assert.equal(kernel.isModuleActive('unikeys'), false)

  const uk = await adapter.executeCommand('unikeys.openStudio')
  assert.equal(uk.ok, true)
  assert.equal(await adapter.executeCommand('type', { text: 'def' }), 'native-typed')

  await kernel.setModuleEnabled('unikeys', false)
  assert.equal(await adapter.executeCommand('type', { text: 'ghi' }), 'native-typed')
  assert.equal(adapter.warnings.length, 0, 'Disabling unikeys must never warn on `type`')
  assert.deepEqual(typed, ['abc', 'def', 'ghi'])

  // Attempting to register a subplugin claiming `command:type` must be rejected
  assert.throws(
    () =>
      kernel.registerSubplugin({
        manifest: {
          schemaVersion: 1,
          id: 'probe.hijackType',
          version: '1.0.0',
          apiVersion: 1,
          boundary: 'builtin',
          dependencies: {},
          capabilities: ['command.register'],
          resourceRoot: 'modules/unikeys',
          activationTriggers: ['command:type'],
        },
        load: async () => ({ setup() {} }),
      }),
    (err) => err?.code === 'FORBIDDEN',
  )

  await kernel.dispose()
})

test('Finding 2: disabling `unidata` routes shared `unidataset.*` commands cleanly to `unistorage`', async () => {
  const openMeta = manifestReport.commandOwnership['unidataset.openDataset']
  assert.equal(openMeta.moduleId, 'unidata')
  assert.ok(
    Array.isArray(openMeta.fallbackOwners) &&
      openMeta.fallbackOwners.some((fb) => fb.moduleId === 'unistorage' && fb.targetCommand === 'unistorage.openDataset'),
  )

  // Case A: Cold start with unidata disabled
  const adapterCold = createMockAdapter({
    workspaceState: createMockMemento({ 'union.host.disabledModules': ['unidata'] }),
  })
  const kernelCold = new SingleHostKernel({
    adapter: adapterCold,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernelCold.start()

  const resCold = await adapterCold.executeCommand('unidataset.openDataset')
  assert.equal(resCold.ok, true)
  assert.equal(resCold.moduleId, 'unistorage')
  assert.equal(kernelCold.getLoadStats('unidata').loadCount, 0)
  assert.equal(kernelCold.getLoadStats('unistorage').loadCount, 1)

  // UniData-exclusive command must still be blocked when unidata is disabled
  const resExcl = await adapterCold.executeCommand('unidataset.rebuildVaultIndex')
  assert.equal(resExcl.ok, false)
  assert.equal(resExcl.intercepted, true)
  assert.equal(resExcl.reason, 'MODULE_DISABLED')

  // Disabling BOTH unidata and unistorage intercepts shared command
  await kernelCold.setModuleEnabled('unistorage', false)
  const resBothDisabled = await adapterCold.executeCommand('unidataset.openDataset')
  assert.equal(resBothDisabled.ok, false)
  assert.equal(resBothDisabled.intercepted, true)
  assert.equal(resBothDisabled.reason, 'MODULE_DISABLED')
  await kernelCold.dispose()
})

test('Finding 3: SingleHostKernel wires DynamicViewHostManager without repo disk lookups', async () => {
  const prevCwd = process.cwd()
  const outsideCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'union-gate2-outside-'))
  try {
    process.chdir(outsideCwd)

    // 1. Fresh kernel with no pre-existing dynamic-views dir skips creation on startup
    const dynamicDir = path.join(outsideCwd, 'nonexistent-dynamic-views')
    const adapter1 = createMockAdapter({ globalStoragePath: path.join(outsideCwd, 'gs1') })
    const kernel1 = new SingleHostKernel({
      adapter: adapter1,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
    })
    await kernel1.start()
    assert.equal(fs.existsSync(path.join(outsideCwd, 'gs1', 'dynamic-views')), false)
    assert.deepEqual(await adapter1.executeCommand('union.dynamicViews.list'), [])
    await kernel1.dispose()

    // 2. Install + mount offline signed dynamic view via kernel host commands outside repo tree
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const entrySource =
      'export function render(ctx){ return { html: "<div>" + ctx.selectionTitle + "</div>" }; }\n'
    const entryBytes = Buffer.from(entrySource, 'utf8')
    const entrySha = createHash('sha256').update(entryBytes).digest('hex')
    const pkgManifest = {
      schemaVersion: 1,
      id: 'org.union.gate2-hello',
      issuer: 'trusted.gate2.publisher',
      version: '1.0.0',
      hostApiRange: '^1.0.0',
      entry: 'view.js',
      sha256: entrySha,
      requiredPermissions: ['view.render', 'selection.emit'],
      visibleSelection: {
        kind: 'catalog.v1',
        fields: ['id', 'label'],
        maxItems: 50,
        maxLabelLength: 256,
      },
      outputTypes: ['render.v1'],
      activationTriggers: ['view:org.union.gate2-hello', 'explicit'],
    }
    const payload = JSON.stringify({
      version: 1,
      packages: [
        {
          manifest: pkgManifest,
          files: [{ path: 'view.js', sha256: entrySha, size: entryBytes.byteLength }],
        },
      ],
    })
    const sig = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64')
    const offlineBundle = {
      catalog: {
        publisher: pkgManifest.issuer,
        payload,
        signature: sig,
      },
      files: {
        [entrySha]: entryBytes.toString('base64'),
      },
    }

    const adapter2 = createMockAdapter()
    const kernel2 = new SingleHostKernel({
      adapter: adapter2,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      dynamicViewsRoot: dynamicDir,
    })
    await kernel2.start()

    const installed = await adapter2.executeCommand('union.dynamicViews.installOffline', {
      catalog: {
        kind: 'offline',
        bundle: offlineBundle,
        trustedIssuers: { [pkgManifest.issuer]: pubPem },
      },
      install: {
        packageId: pkgManifest.id,
        approval: {
          id: pkgManifest.id,
          issuer: pkgManifest.issuer,
          version: pkgManifest.version,
          sha256: pkgManifest.sha256,
          allow: ['view.render', 'selection.emit'],
          allowOutputTypes: ['render.v1'],
        },
      },
    })
    assert.equal(installed.ok, true)
    const listAfterInstall = await adapter2.executeCommand('union.dynamicViews.list')
    assert.equal(listAfterInstall.length, 1)
    assert.equal(listAfterInstall[0].id, pkgManifest.id)

    const mounted = await adapter2.executeCommand('union.dynamicViews.mount', {
      packageId: pkgManifest.id,
      selectionTitle: 'Gate2',
      selectionItems: [{ id: 'a', label: 'Alpha' }],
    })
    assert.equal(mounted.viewId, pkgManifest.id)
    assert.equal(await adapter2.executeCommand('union.dynamicViews.unmount', pkgManifest.id), true)
    await kernel2.dispose()

    // 3. Restart kernel pointing at existing dynamicViewsRoot -> auto-recovers and lists installed view
    const adapter3 = createMockAdapter()
    const kernel3 = new SingleHostKernel({
      adapter: adapter3,
      manifestReport,
      packageManifest,
      builtinBaseDir: path.join(compileDir, 'dist'),
      dynamicViewsRoot: dynamicDir,
    })
    await kernel3.start()
    const listAfterRestart = await adapter3.executeCommand('union.dynamicViews.list')
    assert.equal(listAfterRestart.length, 1)
    assert.equal(listAfterRestart[0].id, pkgManifest.id)
    await kernel3.dispose()
  } finally {
    process.chdir(prevCwd)
    fs.rmSync(outsideCwd, { recursive: true, force: true })
  }
})

test('Finding 4: highlight.js license attribution exists and ships inside VSIX', async () => {
  const pkgLic = fs.readFileSync(path.join(repoRoot, 'node_modules', 'highlight.js', 'LICENSE'), 'utf8')
  const unionLic = fs.readFileSync(path.join(unionDir, 'notices', 'highlightjs-LICENSE.txt'), 'utf8')
  assert.equal(unionLic, pkgLic)

  const noticesMd = fs.readFileSync(path.join(unionDir, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  assert.match(noticesMd, /highlight\.js/)
  assert.match(noticesMd, /notices\/highlightjs-LICENSE\.txt/)

  const vsixPath = path.join(workRoot, 'gate2-check.vsix')
  const res = await buildSingleHostVsix({ repoRoot, outVsix: vsixPath })
  assert.equal(res.inspection.noticesCount, 10)
  assert.ok(res.notices.includes('notices/highlightjs-LICENSE.txt'))
  const inspected = inspectSingleHostVsix(vsixPath, '2.1.0')
  assert.equal(inspected.noticesCount, 10)
})

test('Challenger 2.1: registerSubplugin rejects host/existing command collisions BEFORE mutating frontendHost', async () => {
  const adapter = createMockAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()
  const countBefore = api.frontendHost.listRegistered().length

  for (const [id, triggerCmd] of [
    ['probe.collideHost', 'union.host.getDiagnostics'],
    ['probe.collideManager', 'union.manager.getStatus'],
    ['probe.collideModule', 'unimap.open'],
  ]) {
    assert.throws(
      () =>
        kernel.registerSubplugin({
          manifest: {
            schemaVersion: 1,
            id,
            version: '1.0.0',
            apiVersion: 1,
            boundary: 'builtin',
            dependencies: {},
            capabilities: ['command.register'],
            resourceRoot: 'modules/unimap',
            activationTriggers: [`command:${triggerCmd}`],
          },
          load: async () => ({ setup() {} }),
        }),
      (err) => err?.code === 'DUPLICATE_REGISTRATION',
      `Expected DUPLICATE_REGISTRATION for ${triggerCmd}`,
    )
    assert.equal(
      api.frontendHost.listRegistered().some((m) => m.id === id),
      false,
      `${id} must NOT mutate frontendHost when command registration is rejected`,
    )
    assert.equal(api.frontendServices.modules.getModule(id), undefined)
  }

  assert.equal(api.frontendHost.listRegistered().length, countBefore)
  await kernel.dispose()
})

test('Challenger 2.2: managerService traverses transitive dependencies & dependents with cycle guard', async () => {
  const adapter = createMockAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const mgr = kernel.getManagerService()

  const regChain = (id, deps) =>
    kernel.registerSubplugin({
      manifest: {
        schemaVersion: 1,
        id,
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: deps,
        capabilities: ['command.register'],
        resourceRoot: 'modules/unimap',
        activationTriggers: [`command:${id}.ping`],
      },
      load: async () => ({
        setup(api) {
          api.registerContribution('command', `${id}.ping`, () => id)
        },
      }),
    })

  regChain('probe.a', {})
  regChain('probe.b', { 'probe.a': '^1.0.0' })
  regChain('probe.c', { 'probe.b': '^1.0.0' })
  // Also register a cyclic pair to verify cycle guard
  regChain('probe.x', { 'probe.y': '^1.0.0' })
  regChain('probe.y', { 'probe.x': '^1.0.0' })

  await kernel.activateModule('probe.c')
  assert.equal(kernel.isModuleActive('probe.a'), true)
  assert.equal(kernel.isModuleActive('probe.b'), true)
  assert.equal(kernel.isModuleActive('probe.c'), true)

  // Disabling probe.a must detect transitive dependents probe.c and probe.b
  const disableImpact = mgr.inspectDisableImpact('probe.a')
  assert.deepEqual(disableImpact.activeDependents, ['probe.c', 'probe.b'])
  assert.deepEqual(disableImpact.enabledDependents, ['probe.c', 'probe.b'])

  const cascadeDisableRes = await mgr.setModuleEnabled('probe.a', false, { confirm: true, cascade: true })
  assert.equal(cascadeDisableRes.ok, true)
  assert.equal(kernel.isModuleEnabled('probe.a'), false)
  assert.equal(kernel.isModuleEnabled('probe.b'), false)
  assert.equal(kernel.isModuleEnabled('probe.c'), false)
  assert.equal(kernel.isModuleActive('probe.c'), false)

  // Enabling probe.c must report transitive disabled dependencies in dependency-first order
  const enableImpact = mgr.inspectEnableImpact('probe.c')
  assert.equal(enableImpact.requiresDependencyConfirmation, true)
  assert.deepEqual(enableImpact.disabledDependencies, ['probe.a', 'probe.b'])

  const enableRes = await mgr.setModuleEnabled('probe.c', true, { enableDependencies: true })
  assert.equal(enableRes.ok, true)
  assert.equal(kernel.isModuleEnabled('probe.a'), true)
  assert.equal(kernel.isModuleEnabled('probe.b'), true)
  assert.equal(kernel.isModuleEnabled('probe.c'), true)

  // Cycle-guarded inspection on probe.x <-> probe.y must terminate cleanly
  const cycEnable = mgr.inspectEnableImpact('probe.x')
  assert.equal(cycEnable.moduleId, 'probe.x')
  const cycDisable = mgr.inspectDisableImpact('probe.x')
  assert.deepEqual(cycDisable.enabledDependents, ['probe.y'])

  await kernel.dispose()
})

test('Challenger 2.3: dependent setup() failure keeps already-activated dependency synced in frontendServices.modules', async () => {
  const adapter = createMockAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'probe.dep',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: {},
      capabilities: ['service.export'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['explicit'],
    },
    load: async () => ({
      setup(subApi) {
        subApi.provide({ healthy: true })
      },
    }),
  })

  kernel.registerSubplugin({
    manifest: {
      schemaVersion: 1,
      id: 'probe.throwsetup',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'probe.dep': '^1.0.0' },
      capabilities: ['command.register'],
      resourceRoot: 'modules/unimap',
      activationTriggers: ['command:probe.throwsetup.run'],
    },
    load: async () => ({
      setup() {
        throw new Error('Synthetic setup failure in dependent')
      },
    }),
  })

  await assert.rejects(() => kernel.activateModule('probe.throwsetup'), /Synthetic setup failure/)
  assert.equal(api.frontendHost.isActive('probe.dep'), true)
  assert.equal(api.frontendHost.getLoadStats('probe.throwsetup').state, 'failed')

  // Crucial invariant: probe.dep must NOT be left `'registered'` in frontendServices.modules!
  const depSvc = api.frontendServices.modules.getModule('probe.dep')
  assert.equal(depSvc?.state, 'active')
  assert.equal(depSvc?.enabled, true)
  assert.equal(kernel.getManagerService().getModule('probe.dep')?.loadState, 'active')

  // Clean deactivation of probe.dep must succeed cleanly
  await kernel.deactivateModule('probe.dep')
  assert.equal(api.frontendHost.isActive('probe.dep'), false)

  await kernel.dispose()
})

test.after(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})
