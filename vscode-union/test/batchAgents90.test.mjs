import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSingleHostVsix } from '../scripts/build-vsix.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const unionDir = path.resolve(testDir, '..')
const repoRoot = path.resolve(unionDir, '..')

const compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-90-compile-'))
const compileRes = await buildSingleHostVsix({
  repoRoot,
  compileOnly: true,
  outDir: compileDir,
})
assert.equal(compileRes.ok, true)

const req = createRequire(path.join(repoRoot, 'package.json'))
const esbuild = req('esbuild')
const kernelBundlePath = path.join(compileDir, 'dist', 'kernel.cjs')
await esbuild.build({
  entryPoints: [path.join(unionDir, 'src', 'host', 'kernel.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode'],
  alias: {
    '@uni/subplugin-sdk': path.join(repoRoot, 'packages', 'subplugin-sdk', 'dist', 'index.js'),
    '@uni/gateway-client': path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js'),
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

function createMockVscodeAdapter(options = {}) {
  const workspaceState = options.workspaceState ?? createMockMemento()
  const globalState = options.globalState ?? createMockMemento()
  const commands = new Map()
  const treeViews = new Map()
  const webviewViews = new Map()
  const customEditors = new Map()
  const contexts = new Map()
  const openedPanels = []
  let workspaceFolders = options.workspaceFolders ?? [
    { name: 'ws-alpha', uri: { fsPath: '/tmp/union-90-ws-alpha', toString: () => 'file:///tmp/union-90-ws-alpha' } },
  ]
  const wsListeners = []

  return {
    extensionId: 'union.union',
    version: '2.1.0',
    extensionPath: compileDir,
    globalStoragePath: path.join(compileDir, 'global-storage'),
    workspaceState,
    globalState,
    get workspaceFolders() {
      return workspaceFolders
    },
    textDocuments: [],
    activeTextEditor: undefined,
    extensionsAll: [{ id: 'union.union', isActive: true, packageJSON: { version: '2.1.0' } }],
    contexts,
    openedPanels,
    treeViews,
    webviewViews,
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
    registerWebviewViewProvider(viewId, provider) {
      webviewViews.set(viewId, provider)
      return { dispose: () => webviewViews.delete(viewId) }
    },
    registerTreeDataProvider(viewId, provider) {
      treeViews.set(viewId, { provider })
      return { dispose: () => treeViews.delete(viewId) }
    },
    createTreeView(viewId, opts) {
      const tv = {
        visible: false,
        onDidChangeVisibility: () => ({ dispose: () => {} }),
        dispose: () => treeViews.delete(viewId),
      }
      treeViews.set(viewId, { provider: opts.treeDataProvider, treeView: tv })
      return tv
    },
    registerCustomEditorProvider(viewType, provider) {
      customEditors.set(viewType, provider)
      return { dispose: () => customEditors.delete(viewType) }
    },
    createWebviewPanel(viewType, title) {
      const disposeListeners = []
      const messageListeners = []
      const postedMessages = []
      let disposed = false
      const panel = {
        viewType,
        title,
        postedMessages,
        get disposed() {
          return disposed
        },
        webview: {
          html: '',
          options: {},
          onDidReceiveMessage(listener) {
            messageListeners.push(listener)
            return {
              dispose() {
                const idx = messageListeners.indexOf(listener)
                if (idx >= 0) messageListeners.splice(idx, 1)
              },
            }
          },
          async postMessage(msg) {
            postedMessages.push(msg)
            return true
          },
          async _emitMessage(msg) {
            for (const l of [...messageListeners]) await l(msg)
          },
        },
        onDidDispose(listener) {
          disposeListeners.push(listener)
          return { dispose: () => {} }
        },
        dispose() {
          if (disposed) return
          disposed = true
          for (const l of [...disposeListeners]) l()
        },
      }
      openedPanels.push(panel)
      return panel
    },
    onDidOpenTextDocument: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders(listener) {
      wsListeners.push(listener)
      return { dispose: () => {} }
    },
    async _switchWorkspace(name, fsPath) {
      workspaceFolders = [{ name, uri: { fsPath, toString: () => `file://${fsPath}` } }]
      for (const l of [...wsListeners]) await l({})
    },
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  }
}

test('1. startup & passive module listing load 0 modules and perform 0 SecretStorage/keychain probes', async () => {
  const adapter = createMockVscodeAdapter({ workspaceFolders: [] })
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })

  await kernel.start()
  const diag = kernel.getDiagnostics()
  assert.deepEqual(diag.activatedModules, [])
  assert.equal(diag.startupSecretProbeCount, 0)

  const listed = await adapter.executeCommand('union.manager.listModules')
  assert.equal(listed.length, 18)
  for (const id of ['uniidentity', 'uniskills', 'uniagents', 'unimcp']) {
    const mod = listed.find((m) => m.moduleId === id)
    assert.ok(mod)
    assert.equal(mod.loaded, false)
    assert.equal(kernel.getLoadStats(id).loadCount, 0)
  }
  assert.equal(kernel.getDiagnostics().startupSecretProbeCount, 0)

  await kernel.dispose()
})

test('2. 4-module independent toggle, missing dependencies, and standalone unimcp operation', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  // Disable uniidentity, uniskills, uniagents while keeping unimcp enabled -> unimcp still operates independently!
  await kernel.setModuleEnabled('uniidentity', false)
  await kernel.setModuleEnabled('uniskills', false)
  await kernel.setModuleEnabled('uniagents', false)

  const blockedId = await adapter.executeCommand('uniidentity.openStudio')
  assert.equal(blockedId.ok, false)
  assert.equal(blockedId.reason, 'MODULE_DISABLED')
  assert.equal(kernel.getLoadStats('uniidentity').loadCount, 0)

  const mcpList = await adapter.executeCommand('unimcp.mcpListTools')
  assert.equal(mcpList.ok, true)
  assert.equal(kernel.getLoadStats('unimcp').loadCount, 1)

  const mcpGrant = await api.invokeContribution('event', 'unimcp.session', {
    action: 'authorize',
    explicitUserConsent: true,
    purpose: 'Standalone MCP inspection while uniagents is disabled',
    permissions: ['mcp.read'],
  })
  const mcpRes = await adapter.executeCommand('unimcp.mcpCallTool', {
    toolName: 'unimcp.vault.info',
    grantId: mcpGrant.grantId,
  })
  assert.equal(mcpRes.ok, true)
  assert.equal(mcpRes.value.receipt.authorizationKind, 'standalone-grant')

  // Enable uniagents while uniidentity/uniskills are NOT active -> uniagents UI reports missing/inactive deps & blocks dispatch!
  await kernel.setModuleEnabled('uniagents', true)
  const dashRes = await adapter.executeCommand('uniagents.openDashboard')
  assert.equal(dashRes.ok, true)
  const depStatusPre = await api.invokeContribution('event', 'uniagents.session', {
    action: 'getDependencyStatus',
  })
  assert.equal(depStatusPre.ready, false)

  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Should fail when dependencies are disabled or not loaded',
      }),
    (err) => err.code === 'DEPENDENCY_DISABLED' || err.code === 'DEPENDENCY_NOT_LOADED',
  )

  // Activate uniidentity & uniskills, then disable uniidentity -> disabledDependencies reports ['uniidentity'] & dispatch rejects with DEPENDENCY_DISABLED
  await kernel.setModuleEnabled('uniidentity', true)
  await kernel.setModuleEnabled('uniskills', true)
  await adapter.executeCommand('uniidentity.refresh')
  await adapter.executeCommand('uniskills.refresh')
  await kernel.setModuleEnabled('uniidentity', false)
  const depStatusDisabled = await api.invokeContribution('event', 'uniagents.session', {
    action: 'getDependencyStatus',
  })
  assert.equal(depStatusDisabled.ready, false)
  assert.deepEqual(depStatusDisabled.disabledDependencies, ['uniidentity'])
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Should fail with DEPENDENCY_DISABLED',
      }),
    (err) => err.code === 'DEPENDENCY_DISABLED',
  )

  // Re-enable uniidentity, check uniidentity mount fallback when unistorage is disabled
  await kernel.setModuleEnabled('unistorage', false)
  await kernel.setModuleEnabled('uniidentity', true)

  const mountFallback = await adapter.executeCommand('uniidentity.mountFolder', {
    absPath: path.join(compileDir, 'tmp-identities'),
  })
  assert.equal(mountFallback.ok, true)
  assert.equal(mountFallback.value.unistorageAvailable, false)

  await kernel.dispose()
})

test('3. identity selection/switch, skill ordering & versioning, and dependency order (uniagents -> uniidentity, uniskills)', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  // Activate in dependency order
  await adapter.executeCommand('uniidentity.refresh')
  await adapter.executeCommand('uniskills.refresh')
  await adapter.executeCommand('uniagents.refreshSessions')

  const depStatus = await api.invokeContribution('event', 'uniagents.session', {
    action: 'getDependencyStatus',
  })
  assert.equal(depStatus.ready, true)
  assert.deepEqual(depStatus.dependencyOrder, ['uniidentity', 'uniskills', 'uniagents'])

  // Selecting & composing identity NEVER grants tool or agent execution permissions
  const sel = await api.invokeContribution('event', 'uniidentity.session', {
    action: 'selectIdentity',
    identityId: 'synth-architect',
  })
  assert.deepEqual(sel.grantedToolPermissions, [])
  assert.equal(sel.mcpAuthorized, false)
  assert.equal(sel.agentExecutionAuthorized, false)
  assert.equal(sel.authorizationRequiredForExecution, true)

  // Unapproved agent dispatch & skill invocation fail with AUTHORIZATION_REQUIRED
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Unapproved run',
      }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniskills.session', {
        action: 'invokeSkill',
        skillId: 'domain-modeling',
      }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )

  // Register versioned skill, test skill ordering & version mismatch rejection
  await api.invokeContribution('event', 'uniskills.session', {
    action: 'registerSkill',
    name: 'contract-audit',
    markdown: [
      '---',
      'name: contract-audit',
      'description: Audit API contracts',
      'version: 2.1.0',
      'tags: [audit, contract]',
      '---',
      '# Contract Audit',
    ].join('\n'),
  })
  const ordered = await api.invokeContribution('event', 'uniskills.session', {
    action: 'orderSkills',
    orderIds: ['contract-audit', 'evidence-audit', 'domain-modeling'],
  })
  assert.deepEqual(
    ordered.map((s) => `${s.id}@${s.version}`),
    ['contract-audit@2.1.0', 'evidence-audit@1.0.0', 'domain-modeling@1.2.0'],
  )

  const grant = await api.invokeContribution('event', 'uniidentity.session', {
    action: 'authorize',
    identityId: 'synth-architect',
    explicitUserConsent: true,
    purpose: 'Execute ordered skills and agent dispatch',
    permissions: ['skill.invoke', 'agent.dispatch'],
  })

  // Version pin mismatch rejected
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Check version pin',
        grantId: grant.grantId,
        skills: [{ id: 'contract-audit', expectedVersion: '1.0.0' }],
      }),
    (err) => err.code === 'VERSION_MISMATCH',
  )

  // Correct version pin succeeds and preserves skill ordering
  const receipt = await api.invokeContribution('event', 'uniagents.session', {
    action: 'dispatch',
    objective: 'Verify identity + ordered skills',
    grantId: grant.grantId,
    skills: [
      { id: 'domain-modeling', expectedVersion: '1.2.0' },
      { id: 'contract-audit', expectedVersion: '2.1.0' },
    ],
  })
  assert.equal(receipt.status, 'COMPLETED')
  assert.deepEqual(receipt.dependencyOrder, ['uniidentity', 'uniskills', 'uniagents'])
  assert.deepEqual(
    receipt.skillBindings.map((s) => s.id),
    ['contract-audit', 'domain-modeling'],
  )

  // Identity switch revokes old identity grant
  await api.invokeContribution('event', 'uniidentity.session', {
    action: 'switchIdentity',
    identityId: 'synth-reviewer',
  })
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Replay old identity grant',
        grantId: grant.grantId,
      }),
    (err) => err.code === 'IDENTITY_MISMATCH' || err.code === 'REVOKED',
  )

  await kernel.dispose()
})

test('4. unimcp.* namespace isolation and policy enforcement', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  await adapter.executeCommand('unimcp.mcpListTools')
  await api.invokeContribution('event', 'unimcp.session', {
    action: 'setPolicy',
    policy: {
      readOnly: true,
      allowedNamespaces: ['vault', 'dataset'],
      deniedTools: ['unimcp.dataset.read'],
    },
  })

  const grant = await api.invokeContribution('event', 'unimcp.session', {
    action: 'authorize',
    explicitUserConsent: true,
    purpose: 'Policy check',
    permissions: ['mcp.read', 'mcp.write', 'mcp.execute'],
  })

  // Foreign namespaces rejected
  for (const foreignTool of ['uniidentity.authorize', 'uniagents.dispatch', 'uniskills.newSkill', 'union.manager.setModuleEnabled']) {
    await assert.rejects(
      () =>
        api.invokeContribution('event', 'unimcp.session', {
          action: 'callTool',
          toolName: foreignTool,
          grantId: grant.grantId,
        }),
      (err) => err.code === 'NAMESPACE_NOT_ALLOWED',
    )
  }

  // Disallowed namespace rejected
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'unimcp.session', {
        action: 'callTool',
        toolName: 'unimcp.search.query',
        grantId: grant.grantId,
      }),
    (err) => err.code === 'NAMESPACE_NOT_ALLOWED',
  )

  // Denied tool rejected
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'unimcp.session', {
        action: 'callTool',
        toolName: 'unimcp.dataset.read',
        grantId: grant.grantId,
      }),
    (err) => err.code === 'TOOL_DENIED',
  )

  // Read-only policy rejects write tool
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'unimcp.session', {
        action: 'callTool',
        toolName: 'unimcp.dataset.write',
        grantId: grant.grantId,
        args: { path: 'x.json', content: '{}' },
      }),
    (err) => err.code === 'READ_ONLY_VIOLATION',
  )

  // Allowed namespace + read access succeeds
  const okCall = await api.invokeContribution('event', 'unimcp.session', {
    action: 'callTool',
    toolName: 'unimcp.vault.info',
    grantId: grant.grantId,
  })
  assert.equal(okCall.ok, true)

  await kernel.dispose()
})

test('5. delegation, writeback, mid-flight revocation (REVOKED), replay rejection, and cross-workspace denial (WORKSPACE_MISMATCH)', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  await adapter.executeCommand('uniidentity.refresh')
  await adapter.executeCommand('uniskills.refresh')
  await adapter.executeCommand('uniagents.refreshSessions')
  await adapter.executeCommand('unimcp.mcpListTools')

  await api.invokeContribution('event', 'uniidentity.session', {
    action: 'selectIdentity',
    identityId: 'synth-architect',
  })
  const grant = await api.invokeContribution('event', 'uniidentity.session', {
    action: 'authorize',
    identityId: 'synth-architect',
    explicitUserConsent: true,
    purpose: 'Delegated synthetic model + MCP tool workflow',
    permissions: ['agent.dispatch', 'mcp.read', 'mcp.write'],
    allowedNamespaces: ['vault', 'dataset'],
  })

  // Positive delegation + writeback
  const dlgRes = await api.invokeContribution('event', 'uniagents.session', {
    action: 'delegateToMcp',
    grantId: grant.grantId,
    toolName: 'unimcp.dataset.write',
    permissions: ['mcp.write'],
    allowedNamespaces: ['dataset'],
    writebackKey: 'result-1',
    args: { note: 'delegated writeback' },
  })
  assert.equal(dlgRes.receipt.ok, true)
  const writebacks = await api.invokeContribution('event', 'unimcp.session', { action: 'getWritebacks' })
  assert.ok(writebacks['result-1'])

  // Replay of same delegation token is rejected with REVOKED
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'unimcp.session', {
        action: 'callTool',
        toolName: 'unimcp.dataset.write',
        delegationTokenId: dlgRes.delegationTokenId,
      }),
    (err) => err.code === 'REVOKED',
  )

  // Mid-flight synthetic model revocation -> must fail with REVOKED and perform ZERO writeback
  let markStarted
  const started = new Promise((r) => {
    markStarted = r
  })
  let releaseModel
  const gate = new Promise((r) => {
    releaseModel = r
  })
  await api.invokeContribution('event', 'uniagents.session', {
    action: 'setExecutor',
    executor: async () => {
      markStarted()
      await gate
      return { summary: 'late model output' }
    },
  })

  const beforeReceipts = await api.invokeContribution('event', 'uniagents.session', { action: 'getReceipts' })
  const inflight = api.invokeContribution('event', 'uniagents.session', {
    action: 'dispatch',
    objective: 'Slow synthetic model run',
    grantId: grant.grantId,
  })
  await started
  await api.invokeContribution('event', 'uniidentity.session', {
    action: 'revokeGrant',
    grantId: grant.grantId,
    reason: 'User revoked during synthetic model run',
  })
  releaseModel()

  await assert.rejects(() => inflight, (err) => err.code === 'REVOKED')
  const afterReceipts = await api.invokeContribution('event', 'uniagents.session', { action: 'getReceipts' })
  assert.equal(afterReceipts.length, beforeReceipts.length, 'Revoked in-flight run must write back 0 receipts')

  // Re-authorize in ws-alpha, then switch to ws-beta -> old grant & cross-workspace requests rejected with WORKSPACE_MISMATCH
  const grant2 = await api.invokeContribution('event', 'uniidentity.session', {
    action: 'authorize',
    identityId: 'synth-architect',
    explicitUserConsent: true,
    purpose: 'Pre-switch grant',
    permissions: ['agent.dispatch', 'mcp.read'],
  })
  await adapter._switchWorkspace('ws-beta', '/tmp/union-90-ws-beta')

  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Cross workspace replay',
        grantId: grant2.grantId,
        workspaceId: '/tmp/union-90-ws-alpha',
      }),
    (err) => err.code === 'WORKSPACE_MISMATCH',
  )
  await assert.rejects(
    () =>
      api.invokeContribution('event', 'uniagents.session', {
        action: 'dispatch',
        objective: 'Old grant in new workspace',
        grantId: grant2.grantId,
      }),
    (err) => err.code === 'WORKSPACE_MISMATCH' || err.code === 'REVOKED',
  )

  await kernel.dispose()
})

test('6. missing/cancelled credentials, on-demand consent, and zero secret/personal-path leakage in Webviews & exports', async () => {
  const adapter = createMockVscodeAdapter()
  const kernel = new SingleHostKernel({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: path.join(compileDir, 'dist'),
  })
  await kernel.start()
  const api = kernel.getPublicApi()

  const canarySk = 'sk-canary-90-secret-abcdef123456'
  const canaryMacPath = '/Users/alice/.ssh/id_ed25519'

  await adapter.executeCommand('uniidentity.refresh')
  await adapter.executeCommand('uniagents.openSettings')
  await adapter.executeCommand('unimcp.openDashboard')

  await api.invokeContribution('event', 'uniagents.session', { action: 'registerCanary', value: canarySk, kind: 'secret' })
  await api.invokeContribution('event', 'uniagents.session', { action: 'registerCanary', value: canaryMacPath, kind: 'path' })
  await api.invokeContribution('event', 'uniidentity.session', { action: 'registerCanary', value: canarySk, kind: 'secret' })
  await api.invokeContribution('event', 'uniidentity.session', { action: 'registerCanary', value: canaryMacPath, kind: 'path' })

  // Passive startup/listing probe count remains 0; passive probe attempt blocked
  assert.equal(kernel.getDiagnostics().startupSecretProbeCount, 0)
  await assert.rejects(
    () => api.invokeContribution('event', 'uniagents.session', { action: 'probeStartupGuard', source: 'settings-open' }),
    (err) => err.code === 'FORBIDDEN',
  )

  // User cancels on-demand credential prompt -> AUTHORIZATION_CANCELLED
  const cancelledCred = await api.invokeContribution('event', 'uniagents.session', {
    action: 'requestOnDemandCredential',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    userCancelled: true,
    purpose: 'Execute single synthetic agent turn',
  })
  assert.equal(cancelledCred.ok, false)
  assert.equal(cancelledCred.code, 'AUTHORIZATION_CANCELLED')

  // Missing credential -> CREDENTIAL_MISSING
  const missingCred = await api.invokeContribution('event', 'uniagents.session', {
    action: 'requestOnDemandCredential',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    purpose: 'Execute single synthetic agent turn',
  })
  assert.equal(missingCred.ok, false)
  assert.equal(missingCred.code, 'CREDENTIAL_MISSING')

  // On-demand credential lookup with synthetic secret -> masked only, zero raw secret leakage
  await api.invokeContribution('event', 'uniagents.session', {
    action: 'setCredentialLookup',
    lookup: () => canarySk,
  })
  const okCred = await api.invokeContribution('event', 'uniagents.session', {
    action: 'requestOnDemandCredential',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    purpose: 'Execute single synthetic agent turn',
    rawSecretForTest: canarySk,
  })
  assert.equal(okCred.ok, true)
  assert.equal(okCred.code, 'OK')

  // Attempt dispatch with canary in objective -> redacted in receipts, exports, and Webview HTML
  await api.invokeContribution('event', 'uniidentity.session', {
    action: 'selectIdentity',
    identityId: 'synth-architect',
  })
  const grant = await api.invokeContribution('event', 'uniidentity.session', {
    action: 'authorize',
    identityId: 'synth-architect',
    explicitUserConsent: true,
    purpose: `Run near ${canaryMacPath}`,
    permissions: ['agent.dispatch'],
  })
  await adapter.executeCommand('uniskills.refresh')
  await api.invokeContribution('event', 'uniagents.session', {
    action: 'dispatch',
    objective: `Check Bearer ${canarySk} at ${canaryMacPath}`,
    grantId: grant.grantId,
  })

  const exported = await api.invokeContribution('event', 'uniagents.session', { action: 'exportDiagnostics' })
  const idDiag = await api.invokeContribution('event', 'uniidentity.session', { action: 'getDiagnostics' })
  const panelsHtml = adapter.openedPanels.map((p) => p.webview.html).join('\n')
  const combined = [JSON.stringify(okCred), JSON.stringify(exported), JSON.stringify(idDiag), panelsHtml].join('\n')

  assert.equal(combined.includes(canarySk), false, 'Canary secret must never appear in UI, logs, or exports')
  assert.equal(combined.includes(canaryMacPath), false, 'Personal path must never appear in UI, logs, or exports')
  assert.equal(combined.includes('/Users/alice'), false)
  assert.equal(exported.startupSecretProbeCount, 0)

  await kernel.dispose()
})

test.after(() => {
  fs.rmSync(compileDir, { recursive: true, force: true })
})

test('copying the external MCP configuration uses the installed executable and never embeds credentials', async t => {
  const adapter=createMockVscodeAdapter()
  const copied=[]
  adapter.writeClipboardText=async text=>copied.push(JSON.parse(text))
  const kernel=new SingleHostKernel({adapter,manifestReport,packageManifest,builtinBaseDir:path.join(compileDir,'dist')})
  await kernel.start()
  t.after(()=>kernel.dispose())
  const command='unimcp.copyStdioConfig'
  assert.ok(packageManifest.activationEvents.includes('onCommand:'+command))
  assert.equal(copied.length,0)
  const config={servers:{unimcp:{type:'stdio',command:'node',args:[path.join(compileDir,'modules/unimcp/bin/unimcp-mcp-server.js')]}}}
  const result=await adapter.executeCommand(command,{token:'fake',path:'override'})
  assert.equal(result.value.ok,true)
  assert.deepEqual(copied,[config])
  await adapter.executeCommand('unimcp.openDashboard')
  const panel=adapter.openedPanels.at(-1)
  assert.match(panel.webview.html,/复制.*MCP/)
  await panel.webview._emitMessage({type:'copyStdioConfig'})
  assert.deepEqual(copied,[config,config])
})
