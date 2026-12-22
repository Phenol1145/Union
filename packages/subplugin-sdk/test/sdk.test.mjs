import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from 'cordis'
import {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  validateSubpluginManifest,
  planSubpluginGraph,
  satisfiesSemver,
  isCompatibleApiVersion,
  createFrontendHost,
} from '@uni/subplugin-sdk'

const pkgRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const alphaUrl = pathToFileURL(resolve(pkgRoot, 'examples/alpha/dist/index.js')).href
const betaUrl = pathToFileURL(resolve(pkgRoot, 'examples/beta/dist/index.js')).href

const VALID_SHA256 = 'a'.repeat(64)

function builtinManifest(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    version: '1.0.0',
    apiVersion: FRONTEND_SDK_API_VERSION,
    boundary: 'builtin',
    dependencies: {},
    capabilities: ['command.register'],
    optionalCapabilities: [],
    resourceRoot: 'subplugins/' + id.replace(/\./g, '/'),
    activationTriggers: ['explicit'],
    ...overrides,
  }
}

function dynamicManifest(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    version: '1.0.0',
    apiVersion: FRONTEND_SDK_API_VERSION,
    boundary: 'dynamic',
    dependencies: {},
    capabilities: ['view.render', 'selection.emit'],
    optionalCapabilities: ['task.observe'],
    resourceRoot: 'views/' + id.replace(/\./g, '/'),
    activationTriggers: ['view:' + id + '.panel', 'explicit'],
    sha256: VALID_SHA256,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. Independently built alpha & beta examples: lazy load, order, deactivate, re-enable
// ---------------------------------------------------------------------------

test('independently built alpha & beta load lazily in dependency order, deactivate safely, and re-enable cleanly', async () => {
  const alphaMod = await import(alphaUrl)
  const betaMod = await import(betaUrl)
  alphaMod.resetLifecycleEvents()
  betaMod.resetLifecycleEvents()

  const host = createFrontendHost({ resourceBaseDir: pkgRoot })
  assert.equal(host.apiVersion, FRONTEND_SDK_API_VERSION)
  assert.deepEqual(host.listRegistered(), [])
  assert.deepEqual(host.listActive(), [])

  let alphaLoadCalls = 0
  let betaLoadCalls = 0

  // Register beta BEFORE alpha to verify registration does not require topological registration order
  // and does not eagerly call load() or setup().
  host.register({
    manifest: betaMod.manifest,
    async load() {
      betaLoadCalls++
      return await import(betaUrl)
    },
  })
  host.register({
    manifest: alphaMod.manifest,
    async load() {
      alphaLoadCalls++
      return await import(alphaUrl)
    },
  })

  assert.equal(alphaLoadCalls, 0)
  assert.equal(betaLoadCalls, 0)
  assert.equal(host.listRegistered().length, 2)
  assert.deepEqual(host.listActive(), [])
  assert.equal(host.isActive('example.alpha'), false)
  assert.equal(host.isActive('example.beta'), false)
  assert.equal(host.getState('example.alpha'), 'registered')
  assert.equal(host.getState('example.beta'), 'registered')
  assert.equal(host.getLoadStats('example.alpha').loadCount, 0)
  assert.equal(host.getLoadStats('example.beta').loadCount, 0)

  // Triggering beta lazily loads alpha first, then beta.
  const activated = await host.trigger('command:beta.run')
  assert.deepEqual(activated, ['example.beta'])
  assert.equal(alphaLoadCalls, 1)
  assert.equal(betaLoadCalls, 1)
  assert.equal(host.isActive('example.alpha'), true)
  assert.equal(host.isActive('example.beta'), true)
  assert.deepEqual(host.listActive().map(m => m.id), ['example.alpha', 'example.beta'])
  assert.deepEqual(alphaMod.lifecycleEvents, ['alpha:setup'])
  assert.deepEqual(betaMod.lifecycleEvents, ['beta:setup'])

  assert.equal(
    await host.invokeContribution('command', 'alpha.greet', 'Ada'),
    '[alpha@1.0.0] Hello, Ada!',
  )
  assert.equal(
    await host.invokeContribution('command', 'beta.run', 'Ada'),
    'beta -> [alpha@1.0.0] Hello, Ada!',
  )

  // Cannot deactivate alpha while beta still depends on it (without cascade).
  await assert.rejects(host.deactivate('example.alpha'), err => {
    assert(err instanceof SubpluginError)
    assert.equal(err.code, 'CONFLICT')
    assert.equal(err.subpluginId, 'example.alpha')
    return true
  })
  assert.equal(host.isActive('example.alpha'), true)

  // Deactivate beta, then alpha.
  await host.deactivate('example.beta')
  assert.equal(host.isActive('example.beta'), false)
  assert.equal(host.getState('example.beta'), 'deactivated')
  assert.deepEqual(betaMod.lifecycleEvents, ['beta:setup', 'beta:disposed'])
  await assert.rejects(host.invokeContribution('command', 'beta.run', 'Ada'), { code: 'NOT_FOUND' })

  await host.deactivate('example.alpha')
  assert.equal(host.isActive('example.alpha'), false)
  assert.equal(host.getState('example.alpha'), 'deactivated')
  assert.deepEqual(alphaMod.lifecycleEvents, ['alpha:setup', 'alpha:disposed'])
  await assert.rejects(host.invokeContribution('command', 'alpha.greet', 'Ada'), { code: 'NOT_FOUND' })

  // Re-enabling beta cleanly re-runs setup for alpha and beta in fresh Cordis fibers.
  await host.activate('example.beta')
  assert.equal(host.getLoadStats('example.alpha').setupCount, 2)
  assert.equal(host.getLoadStats('example.alpha').disposeCount, 1)
  assert.equal(host.getLoadStats('example.beta').setupCount, 2)
  assert.equal(host.getLoadStats('example.beta').disposeCount, 1)
  assert.equal(
    await host.invokeContribution('command', 'beta.run', 'Grace'),
    'beta -> [alpha@1.0.0] Hello, Grace!',
  )

  // Cascade deactivation tears down beta first, then alpha.
  const cascadeOrder = await host.deactivate('example.alpha', { cascade: true })
  assert.deepEqual(cascadeOrder, ['example.beta', 'example.alpha'])
  assert.deepEqual(host.listActive(), [])
  assert.equal(host.getLoadStats('example.alpha').disposeCount, 2)
  assert.equal(host.getLoadStats('example.beta').disposeCount, 2)

  await host.dispose()
})

// ---------------------------------------------------------------------------
// 2. Concurrent first-entry deduplication
// ---------------------------------------------------------------------------

test('concurrent first-entry activates alpha and beta strictly once in dependency order', async () => {
  const host = createFrontendHost({ resourceBaseDir: pkgRoot })
  const events = []
  let alphaLoadCount = 0
  let alphaSetupCount = 0
  let betaLoadCount = 0
  let betaSetupCount = 0

  host.register({
    manifest: builtinManifest('example.alpha', {
      capabilities: ['command.register', 'service.export'],
      activationTriggers: ['command:alpha.greet', 'explicit'],
    }),
    async load() {
      alphaLoadCount++
      await new Promise(r => setTimeout(r, 15))
      return {
        async setup(api) {
          alphaSetupCount++
          events.push('alpha:start')
          await new Promise(r => setTimeout(r, 15))
          api.provide({ tag: 'alpha-v1' })
          api.registerContribution('command', 'alpha.greet', () => 'hi')
          events.push('alpha:done')
        },
      }
    },
  })

  host.register({
    manifest: builtinManifest('example.beta', {
      dependencies: { 'example.alpha': '^1.0.0' },
      activationTriggers: ['command:beta.run', 'explicit'],
    }),
    async load() {
      betaLoadCount++
      await new Promise(r => setTimeout(r, 10))
      return {
        async setup(api) {
          betaSetupCount++
          events.push('beta:start')
          const alpha = api.service('example.alpha')
          assert.equal(alpha.tag, 'alpha-v1')
          await new Promise(r => setTimeout(r, 10))
          api.registerContribution('command', 'beta.run', () => alpha.tag)
          events.push('beta:done')
        },
      }
    },
  })

  await Promise.all([
    host.activate('example.beta'),
    host.activate('example.beta'),
    host.trigger('command:beta.run'),
    host.activate('example.alpha'),
  ])

  assert.equal(alphaLoadCount, 1)
  assert.equal(alphaSetupCount, 1)
  assert.equal(betaLoadCount, 1)
  assert.equal(betaSetupCount, 1)
  assert.deepEqual(events, ['alpha:start', 'alpha:done', 'beta:start', 'beta:done'])
  assert.equal(host.getLoadStats('example.alpha').loadCount, 1)
  assert.equal(host.getLoadStats('example.alpha').setupCount, 1)
  assert.equal(host.getLoadStats('example.beta').loadCount, 1)
  assert.equal(host.getLoadStats('example.beta').setupCount, 1)
  assert.equal(await host.invokeContribution('command', 'beta.run'), 'alpha-v1')

  await host.dispose()
})

// ---------------------------------------------------------------------------
// 3. Manifest validation, semver, API compatibility & boundary enforcement
// ---------------------------------------------------------------------------

test('validateSubpluginManifest returns an immutable snapshot and rejects prototype/getter/sparse/extra abuse', () => {
  const raw = builtinManifest('union.sample', {
    capabilities: ['command.register'],
    optionalCapabilities: ['ui.notify'],
  })
  const validated = validateSubpluginManifest(raw)
  raw.capabilities.push('workspace.fs')
  raw.dependencies['evil.dep'] = '1.0.0'
  assert.deepEqual(validated.capabilities, ['command.register'])
  assert.deepEqual(validated.dependencies, {})
  assert.throws(() => { validated.capabilities.push('ui.notify') }, TypeError)

  let getterCalled = false
  const withGetter = {
    ...builtinManifest('union.getter'),
    get boundary() {
      getterCalled = true
      return 'builtin'
    },
  }
  const inherited = Object.create(builtinManifest('union.inherited'))
  const sparse = builtinManifest('union.sparse', { capabilities: Array(1) })
  const extraField = { ...builtinManifest('union.extra'), sneaky: true }
  const protoPolluted = JSON.parse(
    '{"schemaVersion":1,"id":"union.proto","version":"1.0.0","apiVersion":1,"boundary":"builtin","dependencies":{"__proto__":"1.0.0"},"capabilities":[],"optionalCapabilities":[],"resourceRoot":"subplugins/proto","activationTriggers":["explicit"]}',
  )
  const badId = builtinManifest('InvalidId')
  const badVersion = builtinManifest('union.badver', { version: '01.0.0' })
  const emptyTriggers = builtinManifest('union.notrig', { activationTriggers: [] })
  const dupTrigger = builtinManifest('union.duptrig', { activationTriggers: ['explicit', 'explicit'] })
  const overlapCap = builtinManifest('union.overlap', {
    capabilities: ['ui.notify'],
    optionalCapabilities: ['ui.notify'],
  })

  for (const invalid of [
    withGetter, inherited, sparse, extraField, protoPolluted,
    badId, badVersion, emptyTriggers, dupTrigger, overlapCap,
  ]) {
    assert.throws(() => validateSubpluginManifest(invalid), { code: 'INVALID_MANIFEST' })
  }
  assert.equal(getterCalled, false)
})

test('semver constraints and API version major compatibility use strict numeric parsing', () => {
  for (const [range, actual, expected] of [
    ['1.0.0', '1.0.0', true],
    ['1.0.0', '1.0.1', false],
    ['^1.2.0', '1.10.0', true],
    ['^1.10.0', '1.2.0', false],
    ['^1.0.0', '2.0.0', false],
    ['^0.2.1', '0.2.9', true],
    ['^0.2.1', '0.3.0', false],
    ['^0.0.1', '0.0.2', false],
    ['~1.2.3', '1.2.10', true],
    ['~1.2.3', '1.3.0', false],
    ['>=1.2.0', '1.10.0', true],
    ['>=1.2.0', '2.0.0', true],
    ['>=1.10.0', '1.2.0', false],
  ]) {
    assert.equal(satisfiesSemver(actual, range), expected, `${actual} vs ${range}`)
  }

  assert.equal(isCompatibleApiVersion(1, 1), true)
  assert.equal(isCompatibleApiVersion(1, '1.4.0'), true)
  assert.equal(isCompatibleApiVersion('^1.0.0', '1.3.0'), true)
  assert.equal(isCompatibleApiVersion('~1.0.0', '1.0.2'), true)
  assert.equal(isCompatibleApiVersion('>=1.0.0', '1.5.0'), true)
  assert.equal(isCompatibleApiVersion(2, 1), false)
  assert.equal(isCompatibleApiVersion('^2.0.0', 1), false)
  assert.equal(isCompatibleApiVersion('^1.2.0', '1.0.0'), false)
  assert.equal(isCompatibleApiVersion('>=1.0.0', '2.0.0'), false)

  assert.throws(
    () => validateSubpluginManifest(builtinManifest('union.future', { apiVersion: 2 })),
    { code: 'INCOMPATIBLE_API', path: 'apiVersion' },
  )
  assert.throws(
    () => validateSubpluginManifest(builtinManifest('union.future2', { apiVersion: '^2.0.0' })),
    { code: 'INCOMPATIBLE_API', path: 'apiVersion' },
  )
})

test('resourceRoot traversal and dynamic boundary escalations are strictly rejected', () => {
  // Resource root escapes
  for (const badRoot of ['../secret', 'a/../../secret', '/etc/passwd', 'C:/Windows/System32', 'a/b/..']) {
    assert.throws(
      () => validateSubpluginManifest(builtinManifest('union.escape', { resourceRoot: badRoot })),
      { code: 'BOUNDARY_VIOLATION', path: 'resourceRoot' },
    )
  }
  for (const malformedRoot of ['', '.', 'a\\b', 'a\0b', 'sub//dir']) {
    assert.throws(
      () => validateSubpluginManifest(builtinManifest('union.badroot', { resourceRoot: malformedRoot })),
      err => err instanceof SubpluginError && (err.code === 'INVALID_MANIFEST' || err.code === 'BOUNDARY_VIOLATION'),
    )
  }

  // Dynamic missing sha256
  const noSha = dynamicManifest('dynamic.nosha')
  delete noSha.sha256
  assert.throws(() => validateSubpluginManifest(noSha), { code: 'BOUNDARY_VIOLATION', path: 'sha256' })

  // Dynamic malformed sha256
  assert.throws(
    () => validateSubpluginManifest(dynamicManifest('dynamic.badsha', { sha256: 'not-a-hash' })),
    { code: 'INVALID_MANIFEST', path: 'sha256' },
  )

  // Dynamic requesting privileged builtin capabilities (both required and optional)
  for (const cap of [
    'workspace.fs',
    'command.register',
    'command.override',
    'customEditor.register',
    'language.register',
    'service.export',
  ]) {
    assert.throws(
      () => validateSubpluginManifest(dynamicManifest('dynamic.priv', { capabilities: [cap] })),
      { code: 'BOUNDARY_VIOLATION' },
    )
    assert.throws(
      () => validateSubpluginManifest(dynamicManifest('dynamic.optpriv', { optionalCapabilities: [cap] })),
      { code: 'BOUNDARY_VIOLATION' },
    )
  }

  // Dynamic requesting privileged triggers
  for (const trigger of ['command:steal.cmd', 'customEditor:steal.ed', 'language:typescript']) {
    assert.throws(
      () => validateSubpluginManifest(dynamicManifest('dynamic.trig', { activationTriggers: [trigger] })),
      { code: 'BOUNDARY_VIOLATION' },
    )
  }

  // Forbidden backend/admin capabilities rejected even for builtin
  for (const cap of ['local-admin', 'admin.session', 'backend.engine', 'engine.host', 'cordis.root', 'secrets.read']) {
    assert.throws(
      () => validateSubpluginManifest(builtinManifest('builtin.admin', { capabilities: [cap] })),
      { code: 'BOUNDARY_VIOLATION' },
    )
  }

  // Valid dynamic manifest succeeds
  const validDyn = validateSubpluginManifest(dynamicManifest('dynamic.good'))
  assert.equal(validDyn.boundary, 'dynamic')
  assert.equal(validDyn.sha256, VALID_SHA256)
})

// ---------------------------------------------------------------------------
// 4. Graph planning: missing dep, cycles (direct/multi-hop/deep), version mismatch, duplicates
// ---------------------------------------------------------------------------

test('planSubpluginGraph catches missing deps, cycles, version mismatches, duplicates and boundary violations', () => {
  const a = builtinManifest('pkg.alpha', { version: '1.0.0', activationTriggers: ['command:pkg.a'] })
  const bMissing = builtinManifest('pkg.beta', { dependencies: { 'pkg.ghost': '^1.0.0' } })
  assert.throws(() => planSubpluginGraph([bMissing]), { code: 'MISSING_DEPENDENCY' })

  // Version mismatch
  const bBadVer = builtinManifest('pkg.beta', { dependencies: { 'pkg.alpha': '^2.0.0' } })
  assert.throws(() => planSubpluginGraph([a, bBadVer]), { code: 'INCOMPATIBLE_VERSION' })

  // Direct cycle
  const cyc1 = builtinManifest('cyc.one', { dependencies: { 'cyc.two': '^1.0.0' } })
  const cyc2 = builtinManifest('cyc.two', { dependencies: { 'cyc.one': '^1.0.0' } })
  assert.throws(() => planSubpluginGraph([cyc1, cyc2]), { code: 'DEPENDENCY_CYCLE' })

  // Multi-hop cycle
  const hop1 = builtinManifest('hop.one', { dependencies: { 'hop.two': '^1.0.0' } })
  const hop2 = builtinManifest('hop.two', { dependencies: { 'hop.three': '^1.0.0' } })
  const hop3 = builtinManifest('hop.three', { dependencies: { 'hop.one': '^1.0.0' } })
  assert.throws(() => planSubpluginGraph([hop1, hop2, hop3]), { code: 'DEPENDENCY_CYCLE' })

  // Deep 5000-node cycle (must not overflow JS call stack)
  const deepChain = Array.from({ length: 5000 }, (_, i) =>
    builtinManifest(`deep.n${i}`, { dependencies: { [`deep.n${(i + 1) % 5000}`]: '1.0.0' } }),
  )
  assert.throws(() => planSubpluginGraph(deepChain), { code: 'DEPENDENCY_CYCLE' })

  // Duplicate ID
  assert.throws(() => planSubpluginGraph([a, a]), { code: 'DUPLICATE_REGISTRATION' })

  // Duplicate exclusive trigger ownership
  const dupCmd = builtinManifest('pkg.other', { activationTriggers: ['command:pkg.a'] })
  assert.throws(() => planSubpluginGraph([a, dupCmd]), { code: 'DUPLICATE_REGISTRATION' })

  // Shared non-exclusive triggers are allowed across multiple subplugins
  const lang1 = builtinManifest('lang.one', { activationTriggers: ['language:markdown', 'event:ready'] })
  const lang2 = builtinManifest('lang.two', { activationTriggers: ['language:markdown', 'event:ready'] })
  const sorted = planSubpluginGraph([lang1, lang2])
  assert.equal(sorted.length, 2)

  // Builtin depending on dynamic is forbidden by default
  const dyn = dynamicManifest('dyn.widget')
  const badBuiltin = builtinManifest('builtin.consumer', { dependencies: { 'dyn.widget': '^1.0.0' } })
  assert.throws(() => planSubpluginGraph([dyn, badBuiltin]), { code: 'BOUNDARY_VIOLATION' })
})

test('host rejects missing dependency and incompatible version BEFORE calling load()', async () => {
  const host = createFrontendHost({ resourceBaseDir: pkgRoot })
  let loaded = false
  host.register({
    manifest: builtinManifest('dep.alpha', { version: '1.0.0' }),
    async load() { loaded = true; return { setup() {} } },
  })
  host.register({
    manifest: builtinManifest('dep.beta', { dependencies: { 'dep.alpha': '^2.0.0' } }),
    async load() { loaded = true; return { setup() {} } },
  })
  host.register({
    manifest: builtinManifest('dep.gamma', { dependencies: { 'dep.missing': '^1.0.0' } }),
    async load() { loaded = true; return { setup() {} } },
  })

  await assert.rejects(host.activate('dep.beta'), { code: 'INCOMPATIBLE_VERSION' })
  await assert.rejects(host.activate('dep.gamma'), { code: 'MISSING_DEPENDENCY' })
  assert.equal(loaded, false)
  await host.dispose()
})

// ---------------------------------------------------------------------------
// 5. Mid-init failure rollback, sanitized error, sibling health, clean retry
// ---------------------------------------------------------------------------

test('mid-init failure rolls back partial disposables & contributions, preserves siblings, sanitizes secrets, and allows retry', async () => {
  const host = createFrontendHost({ resourceBaseDir: pkgRoot })
  const log = []

  // Healthy sibling
  host.register({
    manifest: builtinManifest('sib.healthy', {
      capabilities: ['command.register', 'service.export'],
      activationTriggers: ['command:sib.ping'],
    }),
    async load() {
      return {
        setup(api) {
          api.provide({ ok: true })
          api.registerContribution('command', 'sib.ping', () => 'pong')
          api.onDispose(() => log.push('sib:disposed'))
        },
      }
    },
  })
  await host.activate('sib.healthy')

  // Failing subplugin (first attempt throws mid-init with secret-like text, second attempt succeeds)
  let attempt = 0
  host.register({
    manifest: builtinManifest('sib.flaky', {
      capabilities: ['command.register'],
      activationTriggers: ['command:flaky.run'],
    }),
    async load() {
      return {
        async setup(api) {
          attempt++
          api.registerDisposable({ dispose() { log.push(`d1:${attempt}`) } })
          api.registerContribution('command', 'flaky.run', () => `ok:${attempt}`)
          api.onDispose(() => log.push(`d2:${attempt}`))
          if (attempt === 1) {
            await Promise.resolve()
            throw new Error('boom bearer sk-secret-token-99999999 password=my-secret')
          }
        },
      }
    },
  })

  await assert.rejects(host.activate('sib.flaky'), err => {
    assert(err instanceof SubpluginError)
    assert.equal(err.code, 'ACTIVATION_FAILED')
    assert.equal(err.subpluginId, 'sib.flaky')
    assert(!err.message.includes('sk-secret-token-99999999'), 'secret token must be redacted')
    assert(!err.message.includes('my-secret'), 'password must be redacted')
    return true
  })

  // Disposables rolled back in reverse order; contribution unregistered; state is 'failed'.
  assert.deepEqual(log, ['d2:1', 'd1:1'])
  assert.equal(host.getState('sib.flaky'), 'failed')
  assert.equal(host.isActive('sib.flaky'), false)
  assert.equal(host.getLoadStats('sib.flaky').lastError?.code, 'ACTIVATION_FAILED')
  await assert.rejects(host.invokeContribution('command', 'flaky.run'), { code: 'NOT_FOUND' })

  // Healthy sibling completely unaffected!
  assert.equal(host.isActive('sib.healthy'), true)
  assert.equal(await host.invokeContribution('command', 'sib.ping'), 'pong')

  // Retry succeeds cleanly!
  await host.activate('sib.flaky')
  assert.equal(host.getState('sib.flaky'), 'active')
  assert.equal(host.getLoadStats('sib.flaky').lastError, undefined)
  assert.equal(await host.invokeContribution('command', 'flaky.run'), 'ok:2')

  await host.dispose()
  assert.deepEqual(log, ['d2:1', 'd1:1', 'd2:2', 'd1:2', 'sib:disposed'])
})

// ---------------------------------------------------------------------------
// 6. Late callbacks after failed init AND after deactivate/re-enable
// ---------------------------------------------------------------------------

test('late callbacks after failed init and after deactivate are strictly blocked with FORBIDDEN', async () => {
  const host = createFrontendHost({
    resourceBaseDir: pkgRoot,
    hostServices: {
      notifier: {
        requiredCapability: 'ui.notify',
        service: { notify: msg => `notified:${msg}` },
      },
    },
  })

  host.register({
    manifest: builtinManifest('base.svc', {
      capabilities: ['service.export'],
    }),
    async load() {
      return { setup(api) { api.provide({ value: 42 }) } }
    },
  })

  // Case A: late callback after init failure
  let failedApi
  host.register({
    manifest: builtinManifest('late.fail', {
      dependencies: { 'base.svc': '^1.0.0' },
      capabilities: ['command.register', 'ui.notify'],
    }),
    async load() {
      return {
        setup(api) {
          failedApi = api
          throw new Error('setup failed')
        },
      }
    },
  })

  await assert.rejects(host.activate('late.fail'), { code: 'ACTIVATION_FAILED' })
  assert.equal(failedApi.signal.aborted, true)
  assert.throws(() => failedApi.registerDisposable(() => {}), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.onDispose(() => {}), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.registerContribution('command', 'late.ghost', () => {}), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.provide({}), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.service('base.svc'), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.hostService('notifier'), { code: 'FORBIDDEN' })
  assert.throws(() => failedApi.resolveResource('index.html'), { code: 'FORBIDDEN' })
  assert.equal(host.listContributions('command').length, 0)

  // Case B: post-setup registration forbidden while active, and all API methods forbidden after deactivate & re-enable
  const capturedApis = []
  host.register({
    manifest: builtinManifest('late.active', {
      dependencies: { 'base.svc': '^1.0.0' },
      capabilities: ['command.register', 'ui.notify'],
    }),
    async load() {
      return {
        setup(api) {
          capturedApis.push(api)
          assert.equal(api.service('base.svc').value, 42)
          assert.equal(api.hostService('notifier').notify('hi'), 'notified:hi')
          api.registerContribution('command', 'late.ok', () => 'live')
        },
      }
    },
  })

  await host.activate('late.active')
  const api1 = capturedApis[0]
  // Registration after setup() completes is forbidden even while active
  assert.throws(() => api1.onDispose(() => {}), { code: 'FORBIDDEN' })
  assert.throws(() => api1.registerDisposable(() => {}), { code: 'FORBIDDEN' })
  assert.throws(() => api1.registerContribution('command', 'late.after', () => {}), { code: 'FORBIDDEN' })
  assert.throws(() => api1.provide({}), { code: 'FORBIDDEN' })
  // Reading live services while active still works
  assert.equal(api1.service('base.svc').value, 42)
  assert.equal(api1.hostService('notifier').notify('still-live'), 'notified:still-live')

  await host.deactivate('late.active')
  await host.activate('late.active') // Re-enable with fresh api2

  // Retired api1 remains permanently dead even though late.active is active again!
  assert.equal(api1.signal.aborted, true)
  assert.throws(() => api1.service('base.svc'), { code: 'FORBIDDEN' })
  assert.throws(() => api1.hostService('notifier'), { code: 'FORBIDDEN' })
  assert.throws(() => api1.resolveResource('file.txt'), { code: 'FORBIDDEN' })
  assert.throws(() => api1.registerContribution('command', 'late.zombie', () => {}), { code: 'FORBIDDEN' })

  const api2 = capturedApis[1]
  assert.equal(api2.signal.aborted, false)
  assert.equal(api2.service('base.svc').value, 42)

  await host.dispose()
})

// ---------------------------------------------------------------------------
// 7. Isolation, optional capabilities, dynamic runtime limits & forbidden hostServices
// ---------------------------------------------------------------------------

test('enforces hostService security guard, Cordis context isolation, undeclared sibling blocking & dynamic limits', async () => {
  // Forbidden keys in hostServices rejected immediately at host creation
  for (const key of [
    'adminToken',
    'managementSession',
    'backendEngine',
    'engineHost',
    'cordisContext',
    'secrets',
    'local-admin',
  ]) {
    assert.throws(
      () => createFrontendHost({
        resourceBaseDir: pkgRoot,
        hostServices: {
          [key]: { requiredCapability: 'ui.notify', service: { ok: true } },
        },
      }),
      { code: 'FORBIDDEN' },
    )
  }

  // Forbidden values under benign keys rejected at host creation
  const rawCordis = new Context()
  assert.throws(
    () => createFrontendHost({
      resourceBaseDir: pkgRoot,
      hostServices: {
        benign: { requiredCapability: 'ui.notify', service: rawCordis },
      },
    }),
    { code: 'FORBIDDEN' },
  )
  assert.throws(
    () => createFrontendHost({
      resourceBaseDir: pkgRoot,
      hostServices: {
        benign: {
          requiredCapability: 'ui.notify',
          service: { id: 'unidataengine', start() {}, mount() {}, stop() {} },
        },
      },
    }),
    { code: 'FORBIDDEN' },
  )
  assert.throws(
    () => createFrontendHost({
      resourceBaseDir: pkgRoot,
      hostServices: {
        benign: {
          requiredCapability: 'ui.notify',
          service: { nested: { adminToken: 'secret-123' } },
        },
      },
    }),
    { code: 'FORBIDDEN' },
  )

  // Two independent hosts do not share Cordis contexts or contributions
  const hostA = createFrontendHost({
    resourceBaseDir: pkgRoot,
    capabilityPolicy: manifest => manifest.boundary === 'dynamic'
      ? ['view.render', 'selection.emit'] // intentionally omit optional 'task.observe'
      : ['command.register', 'service.export', 'view.render'],
    hostServices: {
      taskFeed: { requiredCapability: 'task.observe', service: { count: () => 1 } },
      selectionBus: { requiredCapability: 'selection.emit', service: { emit: id => `sel:${id}` } },
    },
  })
  const hostB = createFrontendHost({ resourceBaseDir: pkgRoot })

  hostA.register({
    manifest: builtinManifest('iso.secret', { capabilities: ['service.export'] }),
    async load() { return { setup(api) { api.provide({ secret: 'top-secret' }) } } },
  })
  hostA.register({
    manifest: builtinManifest('iso.nosey', { capabilities: ['command.register'] }),
    async load() {
      return {
        setup(api) {
          assert.equal(Object.isFrozen(api), true)
          assert.equal(api.context, undefined)
          assert.equal(api.root, undefined)
          assert.equal(api.host, undefined)
          // Undeclared sibling service is forbidden
          assert.throws(() => api.service('iso.secret'), { code: 'FORBIDDEN' })
          // Forbidden host service names are always FORBIDDEN
          assert.throws(() => api.hostService('adminToken'), { code: 'FORBIDDEN' })
          assert.throws(() => api.hostService('backendEngine'), { code: 'FORBIDDEN' })
          assert.throws(() => api.hostService('cordisContext'), { code: 'FORBIDDEN' })
          // Resource confinement at runtime
          const safePath = api.resolveResource('assets/logo.svg')
          assert(safePath.startsWith(api.resourceRoot))
          assert.throws(() => api.resolveResource('../escape.txt'), { code: 'BOUNDARY_VIOLATION' })
          assert.throws(() => api.resolveResource('/etc/passwd'), { code: 'BOUNDARY_VIOLATION' })
          assert.throws(() => api.resolveResource('a\\b'), { code: 'BOUNDARY_VIOLATION' })
          assert.throws(() => api.resolveResource('a\0b'), { code: 'BOUNDARY_VIOLATION' })
        },
      }
    },
  })
  hostA.register({
    manifest: dynamicManifest('dyn.view'),
    async load() {
      return {
        setup(api) {
          // Optional capability 'task.observe' was denied by host policy -> degraded gracefully
          assert.deepEqual(api.grantedOptionalCapabilities, [])
          assert.throws(() => api.hostService('taskFeed'), { code: 'FORBIDDEN' })
          assert.equal(api.hostService('selectionBus').emit('item-1'), 'sel:item-1')
          // Dynamic subplugin cannot provide services or register commands
          assert.throws(() => api.provide({ bad: true }), { code: 'BOUNDARY_VIOLATION' })
          assert.throws(() => api.registerContribution('command', 'dyn.cmd', () => {}), { code: 'BOUNDARY_VIOLATION' })
          // Allowed view contribution works
          api.registerContribution('view', 'dyn.view.panel', () => '<panel/>')
        },
      }
    },
  })

  await hostA.activate('iso.secret')
  await hostA.activate('iso.nosey')
  await hostA.activate('dyn.view')

  const dynStats = hostA.getLoadStats('dyn.view')
  assert.deepEqual(dynStats.grantedOptionalCapabilities, [])
  assert.deepEqual(dynStats.degradedOptionalCapabilities, ['task.observe'])
  assert.equal(await hostA.invokeContribution('view', 'dyn.view.panel'), '<panel/>')

  // Host B is completely isolated from Host A
  assert.deepEqual(hostB.listRegistered(), [])
  assert.deepEqual(hostB.listActive(), [])
  await assert.rejects(hostB.invokeContribution('view', 'dyn.view.panel'), { code: 'NOT_FOUND' })

  await hostA.dispose()
  await hostB.dispose()
})

// ---------------------------------------------------------------------------
// 8. Duplicate live contribution & dispose failure resilience
// ---------------------------------------------------------------------------

test('duplicate live contribution is rejected and dispose errors still run all remaining cleanups', async () => {
  const host = createFrontendHost({ resourceBaseDir: pkgRoot })
  const cleaned = []

  host.register({
    manifest: builtinManifest('dup.first', { capabilities: ['command.register'] }),
    async load() {
      return {
        setup(api) {
          api.registerContribution('command', 'shared.action', () => 'first')
          api.onDispose(() => cleaned.push('first-1'))
          api.onDispose(() => { throw new Error('dispose boom') })
          api.onDispose(() => cleaned.push('first-2'))
        },
      }
    },
  })
  host.register({
    manifest: builtinManifest('dup.second', { capabilities: ['command.register'] }),
    async load() {
      return {
        setup(api) {
          api.onDispose(() => cleaned.push('second-rolled-back'))
          api.registerContribution('command', 'shared.action', () => 'second')
        },
      }
    },
  })

  await host.activate('dup.first')
  await assert.rejects(host.activate('dup.second'), err => {
    assert(err instanceof SubpluginError)
    assert.equal(err.code, 'DUPLICATE_REGISTRATION')
    return true
  })
  assert.deepEqual(cleaned, ['second-rolled-back'])
  assert.equal(await host.invokeContribution('command', 'shared.action'), 'first')

  // Deactivating dup.first runs ALL disposables in reverse order despite middle error
  await assert.rejects(host.deactivate('dup.first'), { code: 'DISPOSE_FAILED' })
  assert.deepEqual(cleaned, ['second-rolled-back', 'first-2', 'first-1'])
  assert.equal(host.getState('dup.first'), 'deactivated')
  await assert.rejects(host.invokeContribution('command', 'shared.action'), { code: 'NOT_FOUND' })

  await host.dispose()
})

// ---------------------------------------------------------------------------
// 9. Async timer late callbacks, broadcast event trigger, policy denial & sha256 verification
// ---------------------------------------------------------------------------

test('async timer callbacks scheduled inside setup are blocked after init failure and after deactivate', async () => {
  const host = createFrontendHost({
    resourceBaseDir: pkgRoot,
    hostServices: {
      notifier: { requiredCapability: 'ui.notify', service: { send: () => 'ok' } },
    },
  })

  host.register({
    manifest: builtinManifest('timer.dep', { capabilities: ['service.export'] }),
    async load() { return { setup(api) { api.provide({ ready: true }) } } },
  })

  const lateErrors = []
  let failTimerDone
  const failTimerPromise = new Promise(r => { failTimerDone = r })

  host.register({
    manifest: builtinManifest('timer.fail', {
      dependencies: { 'timer.dep': '^1.0.0' },
      capabilities: ['command.register', 'ui.notify'],
    }),
    async load() {
      return {
        setup(api) {
          setTimeout(() => {
            assert.equal(api.signal.aborted, true)
            for (const fn of [
              () => api.registerContribution('command', 'timer.leak', () => {}),
              () => api.onDispose(() => {}),
              () => api.service('timer.dep'),
              () => api.hostService('notifier'),
            ]) {
              try { fn() } catch (e) { lateErrors.push(e.code) }
            }
            failTimerDone()
          }, 15)
          throw new Error('sync setup abort')
        },
      }
    },
  })

  await assert.rejects(host.activate('timer.fail'), { code: 'ACTIVATION_FAILED' })
  await failTimerPromise
  assert.deepEqual(lateErrors, ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'])
  assert.equal(host.listContributions('command').length, 0)

  const afterDeactivateErrors = []
  let deactTimerDone
  const deactTimerPromise = new Promise(r => { deactTimerDone = r })

  host.register({
    manifest: builtinManifest('timer.deact', {
      dependencies: { 'timer.dep': '^1.0.0' },
      capabilities: ['command.register', 'ui.notify'],
    }),
    async load() {
      return {
        setup(api) {
          setTimeout(() => {
            assert.equal(api.signal.aborted, true)
            for (const fn of [
              () => api.registerContribution('command', 'timer.leak2', () => {}),
              () => api.service('timer.dep'),
              () => api.hostService('notifier'),
            ]) {
              try { fn() } catch (e) { afterDeactivateErrors.push(e.code) }
            }
            deactTimerDone()
          }, 20)
        },
      }
    },
  })

  await host.activate('timer.deact')
  await host.deactivate('timer.deact')
  await deactTimerPromise
  assert.deepEqual(afterDeactivateErrors, ['FORBIDDEN', 'FORBIDDEN', 'FORBIDDEN'])

  await host.dispose()
})

test('broadcast event triggers deduplicate shared dependencies, required policy denial blocks before load, and sha256 mismatch is rejected', async () => {
  const host = createFrontendHost({
    resourceBaseDir: pkgRoot,
    capabilityPolicy: manifest => manifest.id === 'policy.denied'
      ? ['view.render']
      : ['command.register', 'service.export', 'view.render', 'selection.emit', 'ui.notify'],
  })

  let sharedLoads = 0
  host.register({
    manifest: builtinManifest('evt.shared', { capabilities: ['service.export'] }),
    async load() {
      sharedLoads++
      await new Promise(r => setTimeout(r, 10))
      return { setup(api) { api.provide({ shared: true }) } }
    },
  })
  host.register({
    manifest: builtinManifest('evt.one', {
      dependencies: { 'evt.shared': '^1.0.0' },
      activationTriggers: ['event:workspace.ready'],
    }),
    async load() {
      return { setup(api) { assert.equal(api.service('evt.shared').shared, true) } }
    },
  })
  host.register({
    manifest: builtinManifest('evt.two', {
      dependencies: { 'evt.shared': '^1.0.0' },
      activationTriggers: ['event:workspace.ready'],
    }),
    async load() {
      return { setup(api) { assert.equal(api.service('evt.shared').shared, true) } }
    },
  })

  // Unmatched trigger loads nothing
  assert.deepEqual(await host.trigger('event:nothing.here'), [])
  assert.equal(sharedLoads, 0)

  // Broadcast trigger activates both listeners while loading shared dep once
  const triggered = await host.trigger('event:workspace.ready')
  assert.deepEqual(triggered, ['evt.one', 'evt.two'])
  assert.equal(sharedLoads, 1)
  assert.deepEqual(host.plan(['evt.one']).map(m => m.id), ['evt.shared', 'evt.one'])

  // Duplicate register ID and exclusive trigger rejected without mutating host state
  assert.throws(
    () => host.register({ manifest: builtinManifest('evt.one'), load: async () => ({ setup() {} }) }),
    { code: 'DUPLICATE_REGISTRATION' },
  )
  host.register({
    manifest: builtinManifest('excl.owner', { activationTriggers: ['command:unique.cmd'] }),
    load: async () => ({ setup() {} }),
  })
  assert.throws(
    () => host.register({
      manifest: builtinManifest('excl.thief', { activationTriggers: ['command:unique.cmd'] }),
      load: async () => ({ setup() {} }),
    }),
    { code: 'DUPLICATE_REGISTRATION' },
  )
  assert.equal(host.listRegistered().some(m => m.id === 'excl.thief'), false)

  // Required capability denied by host policy fails BEFORE load() runs
  let deniedLoaded = false
  host.register({
    manifest: builtinManifest('policy.denied', { capabilities: ['command.register'] }),
    async load() { deniedLoaded = true; return { setup() {} } },
  })
  await assert.rejects(host.activate('policy.denied'), { code: 'BOUNDARY_VIOLATION' })
  assert.equal(deniedLoaded, false)

  // Dynamic subplugin with mismatched sha256 source payload rejected before setup()
  let tamperedSetup = false
  host.register({
    manifest: dynamicManifest('dyn.tampered', { sha256: 'b'.repeat(64) }),
    async load() {
      return {
        source: 'export function setup() { /* tampered */ }',
        setup() { tamperedSetup = true },
      }
    },
  })
  await assert.rejects(host.activate('dyn.tampered'), { code: 'BOUNDARY_VIOLATION', path: 'sha256' })
  assert.equal(tamperedSetup, false)

  // Service-less dependency satisfies Cordis inject but api.service() reports NOT_FOUND
  host.register({
    manifest: builtinManifest('dep.noservice', { capabilities: [] }),
    async load() { return { setup() {} } },
  })
  host.register({
    manifest: builtinManifest('dep.consumer', {
      dependencies: { 'dep.noservice': '^1.0.0' },
      capabilities: [],
    }),
    async load() {
      return {
        setup(api) {
          assert.throws(() => api.service('dep.noservice'), { code: 'NOT_FOUND' })
        },
      }
    },
  })
  await host.activate('dep.consumer')

  await host.dispose()
  await assert.rejects(host.activate('evt.one'), { code: 'CONFLICT' })
})
