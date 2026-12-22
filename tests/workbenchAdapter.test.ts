import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileScript, compileTemplate, parse as parseSfc } from 'vue/compiler-sfc'
import {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  createFrontendHost,
  planSubpluginGraph,
  validateSubpluginManifest,
} from '../packages/subplugin-sdk/dist/index.js'
import {
  WORKBENCH_BUSINESS_ENTRIES,
  WORKBENCH_HOST_DIFFERENCES,
  WorkbenchAdapterError,
  assertNoForbiddenHostInjection,
  createPortableHostBridge,
  createStandaloneWorkbenchHost,
  createWorkbenchAdapterRuntime,
  createWorkbenchHostServices,
  getBusinessEntry,
} from '../apps/unimap-desktop/desktop/adapters/index.js'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge.js'
import { inspectViewFiles, prepareViewInput } from '@/services/viewCatalog'
import type { HostServiceRegistration, SubpluginApi, SubpluginManifestInput, SubpluginModule } from '../packages/subplugin-sdk/dist/index.js'

const REPO_ROOT = resolve(__dirname, '..')
const INVENTORY_PATH = resolve(REPO_ROOT, 'scripts/platform/single-host/v2-inventory.json')
const ALPHA_DIST_URL = pathToFileURL(resolve(REPO_ROOT, 'packages/subplugin-sdk/examples/alpha/dist/index.js')).href
const BETA_DIST_URL = pathToFileURL(resolve(REPO_ROOT, 'packages/subplugin-sdk/examples/beta/dist/index.js')).href

describe('Standalone Workbench Adapter Layer (#127)', () => {
  it('registers all 18 business entries from v2-inventory.json with optional capabilities, host differences, and fallbacks', () => {
    const rawInventory = JSON.parse(readFileSync(INVENTORY_PATH, 'utf8')) as {
      mappingTable: Array<{
        moduleId: string
        directory: string
        legacyExtensionId: string
        membership: 'member' | 'standalone' | 'aggregator'
      }>
    }
    const functional = rawInventory.mappingTable.filter(item => item.membership !== 'aggregator')
    expect(functional).toHaveLength(18)
    expect(WORKBENCH_BUSINESS_ENTRIES).toHaveLength(18)
    expect(WORKBENCH_HOST_DIFFERENCES.length).toBeGreaterThanOrEqual(5)

    for (const inv of functional) {
      const entry = getBusinessEntry(inv.moduleId)
      expect(entry, `Missing business entry for ${inv.moduleId}`).toBeDefined()
      expect(entry!.extensionId).toBe(inv.legacyExtensionId)
      expect(entry!.legacyDirectory).toBe(inv.directory)
      expect(entry!.membership).toBe(inv.membership)
      expect(entry!.hostDifferences.length).toBeGreaterThan(0)
      expect(entry!.optionalCapabilitySpecs.length).toBeGreaterThan(0)
      expect(entry!.fallbackPath.actionLabel.length).toBeGreaterThan(0)
      expect(entry!.fallbackPath.targetNavId.length).toBeGreaterThan(0)

      // Legacy directory lookup also resolves cleanly (e.g. vscode-unicards -> unianki)
      expect(getBusinessEntry(inv.directory)?.moduleId).toBe(inv.moduleId)

      // Every manifest passes @uni/subplugin-sdk strict validation
      const validated = validateSubpluginManifest(entry!.manifest, { hostApiVersion: FRONTEND_SDK_API_VERSION })
      expect(validated.id).toBe(inv.legacyExtensionId)
    }

    // All 18 manifests form a valid acyclic dependency graph in @uni/subplugin-sdk
    const planned = planSubpluginGraph(
      WORKBENCH_BUSINESS_ENTRIES.map(e => e.manifest),
      { hostApiVersion: FRONTEND_SDK_API_VERSION },
    )
    expect(planned).toHaveLength(18)
    const storageIdx = planned.findIndex(m => m.id === 'union.unistorage')
    const uniditIdx = planned.findIndex(m => m.id === 'union.unidit')
    expect(storageIdx).toBeGreaterThanOrEqual(0)
    expect(uniditIdx).toBeGreaterThan(storageIdx)
  })

  it('supports lazy loading, concurrent deduplication, dependency order, disable, remount, and retired API cleanup', async () => {
    const loadCounts = new Map<string, number>()
    const lifecycleLog: string[] = []
    const capturedApis = new Map<string, SubpluginApi[]>()

    const { host, runtime } = createSdkBackedWorkbenchHost()
    const registered = runtime.registerAllEntries(entry => async () => {
      loadCounts.set(entry.moduleId, (loadCounts.get(entry.moduleId) ?? 0) + 1)
      return {
        setup(api) {
          const list = capturedApis.get(entry.moduleId) ?? []
          list.push(api)
          capturedApis.set(entry.moduleId, list)

          api.registerContribution('command', `${entry.moduleId}.open`, () => `opened:${entry.moduleId}`)
          api.onDispose(() => {
            lifecycleLog.push(`dispose:${entry.moduleId}:${list.length}`)
          })
          if (entry.manifest.capabilities.includes('service.export')) {
            api.provide({ moduleId: entry.moduleId })
          }
        },
      }
    })

    expect(registered).toHaveLength(18)
    expect(host.listRegistered()).toHaveLength(18)
    // Zero eager loading at registration time
    expect(host.listActive()).toHaveLength(0)
    expect(loadCounts.size).toBe(0)

    // Concurrent triggers for unidit load unistorage + unidit strictly once in dependency order
    const [r1, r2] = await Promise.all([
      runtime.trigger('command:unidit.open'),
      runtime.activateModule('unidit').then(() => ['union.unidit']),
    ])
    expect(r1).toEqual(['union.unidit'])
    expect(r2).toEqual(['union.unidit'])
    expect(loadCounts.get('unistorage')).toBe(1)
    expect(loadCounts.get('unidit')).toBe(1)
    expect(host.isActive('union.unistorage')).toBe(true)
    expect(host.isActive('union.unidit')).toBe(true)
    expect(await host.invokeContribution('command', 'unidit.open')).toBe('opened:unidit')

    const apiV1 = capturedApis.get('unidit')![0]
    expect(apiV1.signal.aborted).toBe(false)

    // Deactivating dependency unistorage without cascade is rejected with CONFLICT
    await expect(runtime.disableModule('unistorage')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(host.isActive('union.unistorage')).toBe(true)

    // Cascade disable tears down unidit before unistorage
    const deactivated = await runtime.disableModule('unistorage', { cascade: true })
    expect(deactivated).toEqual(['union.unidit', 'union.unistorage'])
    expect(host.isActive('union.unidit')).toBe(false)
    expect(host.isActive('union.unistorage')).toBe(false)
    expect(apiV1.signal.aborted).toBe(true)
    expect(lifecycleLog).toEqual(['dispose:unidit:1', 'dispose:unistorage:1'])

    // Retired API handle rejects late calls with FORBIDDEN
    expect(() => apiV1.hostService('union.workbench.window')).toThrowError(SubpluginError)
    try {
      apiV1.hostService('union.workbench.window')
    } catch (err) {
      expect((err as SubpluginError).code).toBe('FORBIDDEN')
    }

    // Disabled module cannot be activated until re-enabled
    await expect(runtime.activateModule('unistorage')).rejects.toMatchObject({ code: 'FORBIDDEN' })

    await runtime.enableModule('unistorage')
    await runtime.remountModule('unistorage')
    const stats = runtime.getModuleStats('unistorage')
    expect(stats.setupCount).toBe(3)
    expect(stats.disposeCount).toBe(2)
    expect(host.isActive('union.unistorage')).toBe(true)

    await runtime.dispose()
  })

  it('degrades optional capabilities cleanly when offline or restricted by host policy', async () => {
    const runtime = createWorkbenchAdapterRuntime({
      capabilityPolicy: ['view.render', 'command.register', 'storage.state'],
    })
    runtime.registerAllEntries()
    await runtime.activateModule('unichem')

    const stats = runtime.getModuleStats('unichem')
    expect(stats.state).toBe('active')
    expect(stats.grantedOptionalCapabilities).toEqual([])
    expect(stats.degradedOptionalCapabilities).toEqual([
      'customEditor.register',
      'selection.emit',
      'workspace.fs',
      'ui.notify',
    ])

    await runtime.dispose()
  })

  it('isolates mid-init failure, rolls back disposables, sanitizes secrets, preserves siblings, and retries cleanly', async () => {
    const runtime = createWorkbenchAdapterRuntime()
    const cleanupLog: string[] = []

    runtime.host.register({
      manifest: {
        schemaVersion: 1,
        id: 'union.sibling',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['command.register'],
        optionalCapabilities: [],
        resourceRoot: 'subplugins/sibling',
        activationTriggers: ['command:sibling.ping'],
      },
      async load() {
        return {
          setup(api) {
            api.registerContribution('command', 'sibling.ping', () => 'pong')
            api.onDispose(() => { cleanupLog.push('sibling') })
          },
        }
      },
    })
    await runtime.host.activate('union.sibling')

    let attempt = 0
    runtime.host.register({
      manifest: {
        schemaVersion: 1,
        id: 'union.flaky',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['command.register'],
        optionalCapabilities: [],
        resourceRoot: 'subplugins/flaky',
        activationTriggers: ['command:flaky.run'],
      },
      async load() {
        return {
          setup(api) {
            attempt++
            api.registerContribution('command', 'flaky.run', () => `ok:${attempt}`)
            api.onDispose(() => { cleanupLog.push(`flaky-1:${attempt}`) })
            api.onDispose(() => { cleanupLog.push(`flaky-2:${attempt}`) })
            if (attempt === 1) {
              throw new Error('init crashed bearer sk-supersecret99999 password=topsecret')
            }
          },
        }
      },
    })

    let caught: unknown
    try {
      await runtime.host.activate('union.flaky')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(WorkbenchAdapterError)
    const err = caught as WorkbenchAdapterError
    expect(err.code).toBe('ACTIVATION_FAILED')
    expect(err.message).not.toContain('sk-supersecret99999')
    expect(err.message).not.toContain('topsecret')

    // Reverse-order rollback and sibling isolation
    expect(cleanupLog).toEqual(['flaky-2:1', 'flaky-1:1'])
    expect(runtime.host.isActive('union.sibling')).toBe(true)
    expect(await runtime.host.invokeContribution('command', 'sibling.ping')).toBe('pong')
    await expect(runtime.host.invokeContribution('command', 'flaky.run')).rejects.toMatchObject({ code: 'NOT_FOUND' })

    // Clean retry succeeds
    await runtime.host.activate('union.flaky')
    expect(await runtime.host.invokeContribution('command', 'flaky.run')).toBe('ok:2')

    await runtime.dispose()
  })

  it('runs independently compiled sample modules identically across VS Code frontend host and Standalone Workbench adapters', async () => {
    const alphaMod = (await import(ALPHA_DIST_URL)) as {
      manifest: SubpluginManifestInput
      setup: SubpluginModule['setup']
      resetLifecycleEvents: () => void
    }
    const betaMod = (await import(BETA_DIST_URL)) as {
      manifest: SubpluginManifestInput
      setup: SubpluginModule['setup']
      resetLifecycleEvents: () => void
    }

    // Portable business sample module consuming shared host capabilities ('union.contextBus', 'union.selection')
    const portableSampleManifest: SubpluginManifestInput = {
      schemaVersion: 1,
      id: 'sample.portable',
      version: '1.0.0',
      apiVersion: 1,
      boundary: 'builtin',
      dependencies: { 'example.beta': '^1.0.0' },
      capabilities: ['view.render', 'selection.emit', 'command.register'],
      optionalCapabilities: ['ui.notify'],
      resourceRoot: 'subplugins/portable-sample',
      activationTriggers: ['command:sample.portable.inspect', 'explicit'],
    }
    const portableSampleModule: SubpluginModule = {
      setup(api) {
        const bus = api.hostService<{
          getActiveSelection(): unknown
          subscribeSelection(moduleId: string, fn: (sel: unknown) => void): () => void
        }>('union.contextBus')
        const selSvc = api.hostService<{
          emitSelection(sel: {
            moduleId: string
            kind: string
            itemIds: readonly string[]
            primaryId?: string
          }): void
        }>('union.selection')

        let lastObserved: unknown = null
        const unsub = bus.subscribeSelection('sample.portable', sel => {
          lastObserved = sel
        })
        api.registerDisposable(unsub)

        api.registerContribution('command', 'sample.portable.inspect', (name: unknown) => {
          selSvc.emitSelection({
            moduleId: 'sample.portable',
            kind: 'node',
            itemIds: ['n-1'],
            primaryId: 'n-1',
          })
          return {
            hasOptionalNotify: api.grantedOptionalCapabilities.includes('ui.notify'),
            observedSelection: lastObserved ?? bus.getActiveSelection(),
            resource: api.resolveResource('templates/view.json').replaceAll('\\', '/') ===
              `${api.resourceRoot.replaceAll('\\', '/')}/templates/view.json`,
            greeting: name,
          }
        })
      },
    }

    // 1) Host A: VS Code Frontend Host (createFrontendHost + vscode-union frontendServices)
    const tmpDraftDir = mkdtempSync(resolve(tmpdir(), 'union-127-vscode-'))
    try {
      const req = createRequire(resolve(REPO_ROOT, 'package.json'))
      const tscBin = req.resolve('typescript/bin/tsc')
      const compiledServicesDir = resolve(tmpDraftDir, 'vscode-services-dist')
      const servicesTsconfig = resolve(REPO_ROOT, 'vscode-union/src/services/tsconfig.services.json')
      const compile = spawnSync(
        process.execPath,
        [tscBin, '-p', servicesTsconfig, '--outDir', compiledServicesDir],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      expect(compile.status, compile.stderr || compile.stdout).toBe(0)
      writeFileSync(resolve(compiledServicesDir, 'package.json'), JSON.stringify({ type: 'commonjs' }))
      const { createFrontendServices } = (await import(
        pathToFileURL(resolve(compiledServicesDir, 'frontendServices.js')).href
      )) as {
        createFrontendServices: (opts: {
          initialWorkspace: { workspaceId: string; workspaceRoot: string }
          draftStorageDir: string
        }) => {
          toSubpluginHostServices(): Readonly<Record<string, HostServiceRegistration>>
          dispose(): Promise<void>
        }
      }

      alphaMod.resetLifecycleEvents()
      betaMod.resetLifecycleEvents()
      const vscodeServices = createFrontendServices({
        initialWorkspace: { workspaceId: 'ws-dual', workspaceRoot: tmpDraftDir },
        draftStorageDir: tmpDraftDir,
      })
      const vscodeHost = createFrontendHost({
        apiVersion: FRONTEND_SDK_API_VERSION,
        resourceBaseDir: REPO_ROOT,
        hostServices: vscodeServices.toSubpluginHostServices(),
      })

      vscodeHost.register({ manifest: alphaMod.manifest, load: async () => alphaMod })
      vscodeHost.register({ manifest: betaMod.manifest, load: async () => betaMod })
      vscodeHost.register({ manifest: portableSampleManifest, load: async () => portableSampleModule })

      await vscodeHost.trigger('command:sample.portable.inspect')
      const vsBetaOut = await vscodeHost.invokeContribution('command', 'beta.run', 'Union')
      const vsPortableOut = await vscodeHost.invokeContribution<{
        hasOptionalNotify: boolean
        observedSelection: { primaryId?: string }
        resource: boolean
        greeting: unknown
      }>('command', 'sample.portable.inspect', vsBetaOut)

      // 2) Host B1: Standalone Workbench SDK-backed Host (@uni/subplugin-sdk createFrontendHost)
      alphaMod.resetLifecycleEvents()
      betaMod.resetLifecycleEvents()
      const { host: wbSdkHost } = createSdkBackedWorkbenchHost({ resourceBaseDir: REPO_ROOT })
      wbSdkHost.register({ manifest: alphaMod.manifest, load: async () => alphaMod })
      wbSdkHost.register({ manifest: betaMod.manifest, load: async () => betaMod })
      wbSdkHost.register({ manifest: portableSampleManifest, load: async () => portableSampleModule })

      await wbSdkHost.trigger('command:sample.portable.inspect')
      const wbSdkBetaOut = await wbSdkHost.invokeContribution('command', 'beta.run', 'Union')
      const wbSdkPortableOut = await wbSdkHost.invokeContribution<typeof vsPortableOut>(
        'command',
        'sample.portable.inspect',
        wbSdkBetaOut,
      )

      // 3) Host B2: Standalone Workbench Browser-Safe Host (zero node:* imports)
      alphaMod.resetLifecycleEvents()
      betaMod.resetLifecycleEvents()
      const wbBrowserServices = createWorkbenchHostServices({ activeWorkspaceId: 'ws-dual' })
      const wbBrowserHost = createStandaloneWorkbenchHost({
        apiVersion: FRONTEND_SDK_API_VERSION,
        resourceBaseDir: 'workbench-resources',
        hostServices: wbBrowserServices.toSubpluginHostServices(),
      })
      wbBrowserHost.register({ manifest: alphaMod.manifest, load: async () => alphaMod })
      wbBrowserHost.register({ manifest: betaMod.manifest, load: async () => betaMod })
      wbBrowserHost.register({ manifest: portableSampleManifest, load: async () => portableSampleModule })

      await wbBrowserHost.trigger('command:sample.portable.inspect')
      const wbBrowserBetaOut = await wbBrowserHost.invokeContribution('command', 'beta.run', 'Union')
      const wbBrowserPortableOut = await wbBrowserHost.invokeContribution<typeof vsPortableOut>(
        'command',
        'sample.portable.inspect',
        wbBrowserBetaOut,
      )

      expect(vsBetaOut).toBe('beta -> [alpha@1.0.0] Hello, Union!')
      expect(wbSdkBetaOut).toBe(vsBetaOut)
      expect(wbBrowserBetaOut).toBe(vsBetaOut)

      expect(vsPortableOut.resource).toBe(true)
      expect(wbSdkPortableOut.resource).toBe(true)
      expect(wbBrowserPortableOut.resource).toBe(true)
      expect(wbSdkPortableOut.observedSelection?.primaryId).toBe('n-1')
      expect(wbBrowserPortableOut.observedSelection?.primaryId).toBe('n-1')
      expect(wbSdkPortableOut.greeting).toBe(vsBetaOut)
      expect(wbBrowserPortableOut.greeting).toBe(vsBetaOut)

      await vscodeHost.dispose()
      await vscodeServices.dispose()
      await wbSdkHost.dispose()
      await wbBrowserHost.dispose()
      wbBrowserServices.dispose()
    } finally {
      rmSync(tmpDraftDir, { recursive: true, force: true })
    }
  })

  it('rejects VS Code API leaks, privileged admin/backend injections, and arbitrary local path access (negative tests)', async () => {
    const fakeAcquireVsCodeApi = { postMessage() {}, getState() {}, setState() {} }
    const fakeVsCodeModule = { window: {}, workspace: {}, commands: {}, extensions: {} }

    const forbiddenPayloads: Array<[string, Record<string, unknown>]> = [
      ['vscode', { vscode: { requiredCapability: 'view.render', service: { ok: true } } }],
      ['acquireVsCodeApi', { acquireVsCodeApi: { requiredCapability: 'view.render', service: fakeAcquireVsCodeApi } }],
      ['secretStorage', { secretStorage: { requiredCapability: 'storage.state', service: { get() {} } } }],
      ['adminToken', { adminToken: { requiredCapability: 'ui.notify', service: { token: 'x' } } }],
      ['managementSession', { managementSession: { requiredCapability: 'ui.notify', service: { id: 'm' } } }],
      ['backendEngine', { backendEngine: { requiredCapability: 'ui.notify', service: { id: 'unidataengine', start() {} } } }],
      ['cordisContext', { cordisContext: { requiredCapability: 'ui.notify', service: { fiber: {}, provide() {}, inject() {}, effect() {} } } }],
      ['nestedVsCode', { bridge: { requiredCapability: 'view.render', service: { nested: fakeVsCodeModule } } }],
      ['nestedVsApi', { bridge: { requiredCapability: 'view.render', service: { client: fakeAcquireVsCodeApi } } }],
    ]

    for (const [label, payload] of forbiddenPayloads) {
      expect(
        () => createStandaloneWorkbenchHost({ hostServices: payload as never }),
        `Standalone host must reject ${label}`,
      ).toThrowError(WorkbenchAdapterError)
      expect(
        () => createSdkBackedWorkbenchHost({ extraHostServices: payload as never }),
        `SDK-backed workbench host must reject ${label}`,
      ).toThrowError()
    }

    expect(() => assertNoForbiddenHostInjection({ window: {}, workspace: {}, commands: {} })).toThrowError(
      WorkbenchAdapterError,
    )

    // Reject arbitrary local filesystem paths and forbidden storage keys inside host services
    const services = createWorkbenchHostServices()
    for (const badPath of ['/etc/passwd', 'C:\\Windows\\System32\\cmd.exe', '../secret.json', 'file:///Users/me/.ssh/id_rsa']) {
      expect(() => services.files.readFile(badPath)).toThrowError(WorkbenchAdapterError)
      expect(() => services.files.writeFile(badPath, 'x')).toThrowError(WorkbenchAdapterError)
    }
    expect(() => services.storage.set('ws-1', 'union.uniidentity', 'adminToken', 'secret')).toThrowError(
      WorkbenchAdapterError,
    )
    expect(() => services.storage.set('ws-1', 'union.uniidentity', 'secretKey', 'secret')).toThrowError(
      WorkbenchAdapterError,
    )

    // Reject resource traversal in subplugin runtime and forbidden capabilities in manifests
    const wbHost = createStandaloneWorkbenchHost({ hostServices: services.toSubpluginHostServices() })
    for (const badCap of ['vscode.api', 'local-admin', 'secrets.read', 'credentials.read', 'backend.engine']) {
      expect(() =>
        wbHost.register({
          manifest: {
            schemaVersion: 1,
            id: 'evil.plugin',
            version: '1.0.0',
            apiVersion: 1,
            boundary: 'builtin',
            dependencies: {},
            capabilities: [badCap as never],
            resourceRoot: 'subplugins/evil',
            activationTriggers: ['explicit'],
          },
          load: async () => ({ setup() {} }),
        }),
      ).toThrowError(WorkbenchAdapterError)
    }

    wbHost.register({
      manifest: {
        schemaVersion: 1,
        id: 'union.pathcheck',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['view.render'],
        resourceRoot: 'subplugins/pathcheck',
        activationTriggers: ['explicit'],
      },
      load: async () => ({
        setup(api) {
          expect(() => api.resolveResource('../../etc/passwd')).toThrowError(WorkbenchAdapterError)
          expect(() => api.resolveResource('/etc/passwd')).toThrowError(WorkbenchAdapterError)
          expect(() => api.hostService('adminToken')).toThrowError(WorkbenchAdapterError)
          expect(() => api.hostService('vscode')).toThrowError(WorkbenchAdapterError)
        },
      }),
    })
    await wbHost.activate('union.pathcheck')
    await wbHost.dispose()

    // Business views cannot see private paths or request privileged capabilities
    const filtered = prepareViewInput('cell', [{ id: 'c1', label: 'Cell 1', raw: '/Users/private', token: 'secret' } as never])
    expect(filtered?.items).toEqual([{ id: 'c1', label: 'Cell 1' }])
    const badViewManifest = new File(
      [JSON.stringify({
        id: 'evil.view',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'view.js',
        sha256: 'a'.repeat(64),
        input: 'catalog.v1',
        output: 'selection.v1',
        capabilities: ['vscode.api'],
      })],
      'manifest.json',
    )
    await expect(inspectViewFiles([badViewManifest, new File([''], 'view.js')])).rejects.toThrow()
  })

  it('keeps browser adapters free of vscode/node built-ins and compiles UnionViewsPanel.vue cleanly', () => {
    const adapterFiles = [
      'apps/unimap-desktop/desktop/adapters/types.ts',
      'apps/unimap-desktop/desktop/adapters/security.ts',
      'apps/unimap-desktop/desktop/adapters/catalog.ts',
      'apps/unimap-desktop/desktop/adapters/hostServices.ts',
      'apps/unimap-desktop/desktop/adapters/standaloneHost.ts',
      'apps/unimap-desktop/desktop/adapters/index.ts',
      'apps/unimap-desktop/desktop/panels/registry.ts',
    ]

    for (const rel of adapterFiles) {
      const src = readFileSync(resolve(REPO_ROOT, rel), 'utf8')
      expect(src).not.toMatch(/from\s+['"]vscode['"]/)
      expect(src).not.toMatch(/require\(['"]vscode['"]\)/)
      expect(src).not.toMatch(/acquireVsCodeApi/)
      expect(src).not.toMatch(/from\s+['"]node:/)
    }

    const registrySrc = readFileSync(resolve(REPO_ROOT, 'apps/unimap-desktop/desktop/panels/registry.ts'), 'utf8')
    expect(registrySrc).toContain('WORKBENCH_BUSINESS_ENTRIES')
    expect(registrySrc).toContain('WORKBENCH_PANEL_BINDINGS')
    expect(registrySrc).toContain('createWorkbenchPanelRegistry')

    // Portable Vue component (UnionViewsPanel.vue) parses & compiles cleanly for both hosts
    const vueSrc = readFileSync(resolve(REPO_ROOT, 'src/components/UnionViewsPanel.vue'), 'utf8')
    const parsed = parseSfc(vueSrc, { filename: 'UnionViewsPanel.vue' })
    expect(parsed.errors).toEqual([])
    const script = compileScript(parsed.descriptor, { id: 'union-views-panel' })
    expect(script.content).toContain('hostBridge')
    const tpl = compileTemplate({
      source: parsed.descriptor.template!.content,
      filename: 'UnionViewsPanel.vue',
      id: 'union-views-panel',
      compilerOptions: { bindingMetadata: script.bindings },
    })
    expect(tpl.errors).toEqual([])
    expect(tpl.code).toContain('union-views-host')
    expect(tpl.code).toContain('union-views-fallback')

    const vsBridge = createPortableHostBridge({ hostKind: 'vscode-webview' })
    const wbBridge = createPortableHostBridge({ hostKind: 'standalone-workbench' })
    expect(vsBridge.hostMessage).toContain('无法在编辑器定位')
    expect(wbBridge.supportsSecretStorage).toBe(false)
    expect(wbBridge.supportsWorkspaceFs).toBe(false)
    expect(wbBridge.unavailableFeatures).toContain('vscode.ExtensionContext.secrets')
  })
})
