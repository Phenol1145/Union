import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { assertOutputHygiene, buildUi, verifyBuiltUi } from '../build.mjs'
import { createApiClient } from '../src/apiClient.js'
import { UI_MANIFEST_META } from '../src/constants.js'
import {
  checkApiCompatibility,
  deriveOperationalState,
  escapeHtml,
  normalizeSnapshot,
} from '../src/stateModel.js'
import { renderStateBanner, renderWorkspaceContent } from '../src/views.js'

const uiSrcDir = fileURLToPath(new URL('..', import.meta.url))
const distUiDir = fileURLToPath(new URL('../../dist-ui', import.meta.url))

function baseSnapshot(overrides = {}) {
  return normalizeSnapshot({
    status: 'ready',
    instanceId: 'inst-test-01',
    pid: 12345,
    apiVersion: 1,
    supportedApiVersions: [1],
    mode: 'with-ui',
    uiAttached: true,
    profiles: {
      knowledge: ['unidataengine'],
      research: ['unidataengine', 'uniflowengine'],
      automation: ['uniflowengine'],
    },
    installed: [{ id: 'unidataengine', kind: 'runtime', version: '2.0.0' }],
    catalog: [],
    engines: [
      {
        id: 'unidataengine',
        status: 'ready',
        alive: true,
        ready: true,
        version: '2.0.0',
        pending: 0,
        restarts: 0,
        capabilities: { library: { available: true }, lean: { available: true } },
      },
    ],
    routes: [
      {
        id: 'storage.resources.search',
        ns: 'storage.resources',
        method: 'search',
        contractVersion: '1.0.0',
        provider: 'unidataengine',
        entries: ['workflow'],
        permissions: ['read'],
      },
    ],
    grants: [],
    remote: [],
    history: [],
    capabilities: { 'management:read': { available: true } },
    ...overrides,
  })
}

test('independent UI build is deterministic, self-contained, and matches dist-ui manifest', t => {
  const tmpA = mkdtempSync(join(tmpdir(), 'unigateway-ui-a-'))
  const tmpB = mkdtempSync(join(tmpdir(), 'unigateway-ui-b-'))
  t.after(() => {
    rmSync(tmpA, { recursive: true, force: true })
    rmSync(tmpB, { recursive: true, force: true })
  })

  const buildA = buildUi({ outDir: tmpA })
  const buildB = buildUi({ outDir: tmpB })
  assert.equal(buildA.manifest.id, 'unigateway.management-ui')
  assert.equal(buildA.manifest.version, UI_MANIFEST_META.version)
  assert.deepEqual(buildA.manifest.managementApiCompat.supportedVersions, [1])
  assert.equal(buildA.manifest.bundleDigest, buildB.manifest.bundleDigest)
  assert.deepEqual(buildA.manifest.assets, buildB.manifest.assets)
  assert.deepEqual(buildA.manifest.thirdPartyNotices.bundledExternalPackages, [])

  const verifiedDist = verifyBuiltUi({ outDir: distUiDir })
  assert.equal(verifiedDist.verified, true)
  assert.equal(verifiedDist.manifest.bundleDigest, buildA.manifest.bundleDigest)

  const assetNames = verifiedDist.manifest.assets.map(a => a.path)
  for (const required of ['index.html', 'app.js', 'style.css', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    assert(assetNames.includes(required), `Missing asset ${required}`)
  }
})

test('hygiene checks reject tampered SHA-256, personal paths, admin secrets, and second package managers', t => {
  const dir = mkdtempSync(join(tmpdir(), 'unigateway-ui-neg-'))
  const tampered = mkdtempSync(join(tmpdir(), 'unigateway-ui-tampered-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(tampered, { recursive: true, force: true })
  })
  const { manifest } = buildUi({ outDir: dir })

  cpSync(dir, tampered, { recursive: true })
  writeFileSync(join(tampered, 'app.js'), readFileSync(join(tampered, 'app.js'), 'utf8') + '\n// tampered\n')
  assert.throws(() => verifyBuiltUi({ outDir: tampered }), /SHA-256 mismatch/)

  for (const badToken of [
    '/Users/alice/.union/console',
    'const f = "console.json"',
    'const k = "management-admin"',
    'const canary = "tok_secret_never_leak_99"',
    'acquireVsCodeApi()',
    'createPackageManager()',
    'https://cdn.example.com/lib.js',
  ]) {
    const poisonedDir = mkdtempSync(join(tmpdir(), 'unigateway-ui-poison-'))
    t.after(() => rmSync(poisonedDir, { recursive: true, force: true }))
    cpSync(dir, poisonedDir, { recursive: true })
    const badPath = join(poisonedDir, 'app.js')
    const bytes = Buffer.from(readFileSync(badPath, 'utf8') + '\n// ' + badToken + '\n', 'utf8')
    writeFileSync(badPath, bytes)
    const clonedManifest = structuredClone(manifest)
    const entry = clonedManifest.assets.find(a => a.path === 'app.js')
    const { createHash } = globalThis.process.getBuiltinModule('node:crypto')
    entry.sha256 = createHash('sha256').update(bytes).digest('hex')
    entry.size = bytes.length
    assert.throws(() => assertOutputHygiene(poisonedDir, clonedManifest), /Hygiene violation/)
  }
})

test('derives and renders all 6 required operational states with next-step guidance and never masks connection errors as empty data', () => {
  // 1. disconnected (network failure)
  const disc = deriveOperationalState({
    snapshot: null,
    lastError: { code: 'NETWORK_ERROR', kind: 'connection', message: 'connect ECONNREFUSED' },
    hasToken: true,
  })
  assert.equal(disc.state, 'disconnected')
  assert.equal(disc.canRenderData, false)
  const discHtml = renderWorkspaceContent('概览', null, disc)
  assert.match(discHtml, /data-ui-state="disconnected"/)
  assert.match(discHtml, /unigateway start/)
  assert.match(discHtml, /重新连接/)
  assert.doesNotMatch(discHtml, /当前没有记录/)

  // 2. version-incompatible (API v2 vs UI v1)
  const incompat = deriveOperationalState({
    snapshot: baseSnapshot({ apiVersion: 2, supportedApiVersions: [2] }),
    lastError: null,
    hasToken: true,
  })
  assert.equal(incompat.state, 'version-incompatible')
  assert.equal(incompat.canRenderData, false)
  const incompatHtml = renderWorkspaceContent('概览', baseSnapshot({ apiVersion: 2, supportedApiVersions: [2] }), incompat)
  assert.match(incompatHtml, /data-ui-state="version-incompatible"/)
  assert.match(incompatHtml, /unigateway ui update/)
  assert.doesNotMatch(incompatHtml, /当前没有记录/)

  // 3. restricted (UNAUTHORIZED -> locked; LOCAL_CLI_ONLY -> banner + readable snapshot)
  const unauth = deriveOperationalState({
    snapshot: null,
    lastError: { code: 'UNAUTHORIZED', kind: 'restricted', httpStatus: 401 },
    hasToken: false,
  })
  assert.equal(unauth.state, 'restricted')
  assert.equal(unauth.canRenderData, false)
  const unauthHtml = renderWorkspaceContent('概览', null, unauth)
  assert.match(unauthHtml, /data-ui-state="restricted"/)
  assert.match(unauthHtml, /unigateway link/)
  assert.doesNotMatch(unauthHtml, /当前没有记录/)

  const localCliOnly = deriveOperationalState({
    snapshot: baseSnapshot(),
    lastError: { code: 'LOCAL_CLI_ONLY', kind: 'restricted', httpStatus: 403 },
    hasToken: true,
  })
  assert.equal(localCliOnly.state, 'restricted')
  assert.equal(localCliOnly.canRenderData, true)
  assert.match(renderStateBanner(localCliOnly), /仅限本机 CLI/)

  // 4. engine-not-installed
  const notInstalledSnap = baseSnapshot({
    installed: [],
    engines: [
      { id: 'unidataengine', status: 'not-installed', alive: false, ready: false },
      { id: 'uniflowengine', status: 'not-installed', alive: false, ready: false },
    ],
    routes: [],
  })
  const notInst = deriveOperationalState({ snapshot: notInstalledSnap })
  assert.equal(notInst.state, 'engine-not-installed')
  assert.equal(notInst.canRenderData, true)
  const notInstHtml = renderWorkspaceContent('概览', notInstalledSnap, notInst)
  assert.match(notInstHtml, /data-ui-state="engine-not-installed"/)
  assert.match(notInstHtml, /查看安装计划/)

  // 5. degraded (missing capability + catalogError)
  const degradedSnap = baseSnapshot({
    status: 'degraded',
    catalogError: 'INVALID_RELEASE',
    engines: [
      {
        id: 'unidataengine',
        status: 'degraded',
        alive: true,
        ready: false,
        version: '2.0.0',
        capabilities: {
          library: { available: true },
          lean: { available: false, reason: 'Lean 4.36.0 missing', recovery: '安装 Lean 4.36.0' },
        },
      },
    ],
  })
  const degraded = deriveOperationalState({ snapshot: degradedSnap })
  assert.equal(degraded.state, 'degraded')
  assert.equal(degraded.canRenderData, true)
  const degradedHtml = renderWorkspaceContent('服务与健康', degradedSnap, degraded)
  assert.match(degradedHtml, /data-ui-state="degraded"/)
  assert.match(degradedHtml, /安装 Lean 4\.36\.0/)
  assert.match(degradedHtml, /INVALID_RELEASE/)

  // 6. connected (healthy)
  const connSnap = baseSnapshot()
  const conn = deriveOperationalState({ snapshot: connSnap })
  assert.equal(conn.state, 'connected')
  assert.equal(conn.canRenderData, true)
  const connHtml = renderWorkspaceContent('概览', connSnap, conn)
  assert.match(connHtml, /data-ui-state="connected"/)
  assert.match(connHtml, /运行中的引擎/)
  assert.match(connHtml, /仅限本机 CLI/)

  // 7. pendingPlan banner & read-only / CLI-only labels
  const pendingSnap = baseSnapshot({
    pendingPlan: {
      id: 'plan-cli-123',
      mode: 'update',
      createdBy: 'cli',
      planDigest: 'a'.repeat(64),
      permissions: ['read'],
      changes: [{ id: 'unidataengine', from: '1.0.0', to: '2.0.0', dependencies: {}, permissions: ['read'] }],
    },
  })
  const pendingHtml = renderWorkspaceContent('概览', pendingSnap, deriveOperationalState({ snapshot: pendingSnap }))
  assert.match(pendingHtml, /id="pending-plan-panel"/)
  assert.match(pendingHtml, /plan-cli-123/)
  assert.match(pendingHtml, /CLI 发起/)
  assert.match(pendingHtml, /检查并确认计划/)

  const routesHtml = renderWorkspaceContent('路由', connSnap, conn)
  assert.match(routesHtml, /只读视图/)
  const accessHtml = renderWorkspaceContent('权限', connSnap, conn)
  assert.match(accessHtml, /签发\/撤销仅限本机 CLI/)
  const remoteHtml = renderWorkspaceContent('远端连接', connSnap, conn)
  assert.match(remoteHtml, /接入\/断开仅限本机 CLI/)
})

test('checkApiCompatibility handles legacy v2.0.0 status payloads and explicit v1/v2 payloads', () => {
  assert.equal(checkApiCompatibility({ engines: [], installed: [] }).compatible, true)
  assert.equal(checkApiCompatibility({ apiVersion: 1, supportedApiVersions: [1] }).compatible, true)
  assert.equal(checkApiCompatibility({ apiVersion: 2, supportedApiVersions: [2] }).compatible, false)
  assert.equal(checkApiCompatibility({ apiVersion: 1, supportedApiVersions: [2] }).compatible, false)
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
})

test('apiClient classifies synthetic transport, auth, and API version failures cleanly', async () => {
  let token = 'tok-1'
  const mkClient = fetchImpl =>
    createApiClient({
      fetchImpl,
      getToken: () => token,
      setToken: v => {
        token = v
      },
      timeoutMs: 500,
    })

  // Network error
  await assert.rejects(
    mkClient(async () => {
      throw new TypeError('Failed to fetch')
    }).request('status'),
    err => err.kind === 'connection' && err.code === 'NETWORK_ERROR' && err.retryable === true,
  )

  // HTTP 503 non-JSON
  await assert.rejects(
    mkClient(async () => new Response('down', { status: 503 })).request('status'),
    err => err.kind === 'connection' && err.code === 'HTTP_ERROR',
  )

  // 426 UNSUPPORTED_API_VERSION
  await assert.rejects(
    mkClient(
      async () =>
        new Response(JSON.stringify({ error: 'UNSUPPORTED_API_VERSION', details: { supportedVersions: [2] } }), {
          status: 426,
          headers: { 'content-type': 'application/json' },
        }),
    ).request('status'),
    err => err.kind === 'version-incompatible' && err.code === 'UNSUPPORTED_API_VERSION',
  )

  // 403 LOCAL_CLI_ONLY
  await assert.rejects(
    mkClient(
      async () =>
        new Response(JSON.stringify({ error: 'LOCAL_CLI_ONLY' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
    ).request('service.start'),
    err => err.kind === 'restricted' && err.code === 'LOCAL_CLI_ONLY',
  )

  // #nonce exchange
  const client = mkClient(async (url, init) => {
    assert.equal(url, '/session')
    assert.equal(init.headers.authorization, 'Bearer nonce-abc')
    return new Response(JSON.stringify({ token: 'session-xyz' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  const exchanged = await client.exchangeNonce('nonce-abc')
  assert.equal(exchanged, 'session-xyz')
  assert.equal(token, 'session-xyz')
})
