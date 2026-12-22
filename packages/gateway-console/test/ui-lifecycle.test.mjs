import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_DIST_UI_DIR,
  getDaemonStatus,
  launchUi,
  loadUiBundle,
  requestConsole,
  startConsole,
  stopDaemon,
} from '@uni/gateway-console'
import {
  computeUiBundleDigest,
  inspectUiInstallation,
  installUi,
} from '@uni/gateway-packages/ui'
import { data, environment } from './fixture.mjs'

const cliBin = fileURLToPath(new URL('../bin/console.mjs', import.meta.url))

async function runCli(args, { cwd = tmpdir(), env = {} } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cliBin, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', c => { stdout += c })
    child.stderr.setEncoding('utf8').on('data', c => { stderr += c })
    child.on('error', rejectRun)
    child.on('close', code => {
      let json = null
      let errorJson = null
      try {
        if (stdout.trim()) json = JSON.parse(stdout.trim())
      } catch {
        /* non-JSON stdout */
      }
      try {
        if (stderr.trim()) errorJson = JSON.parse(stderr.trim().split('\n').at(-1))
      } catch {
        /* non-JSON diagnostic */
      }
      resolveRun({
        code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        json,
        errorJson,
      })
    })
  })
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function buildSyntheticUiBundle(dir, { version = '2.1.1', marker = 'v2.1.1', apiVersions = [1], minVersion = 1, maxVersion = 1 } = {}) {
  mkdirSync(dir, { recursive: true })
  const baseFiles = {
    'index.html': Buffer.from(
      '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./style.css">' +
        '<script type="module" src="./app.js"></script></head><body><main id="content"></main></body></html>\n',
      'utf8',
    ),
    'app.js': Buffer.from(`// synthetic management UI ${marker}\nexport const UI_VERSION = ${JSON.stringify(version)};\n`, 'utf8'),
    'style.css': Buffer.from(`body { margin: 0; } /* ${marker} */\n`, 'utf8'),
    LICENSE: Buffer.from('MIT License\n', 'utf8'),
    'THIRD_PARTY_NOTICES.md': Buffer.from('# Notices\n', 'utf8'),
  }
  const contentTypes = {
    'index.html': 'text/html; charset=utf-8',
    'app.js': 'text/javascript; charset=utf-8',
    'style.css': 'text/css; charset=utf-8',
    LICENSE: 'text/plain; charset=utf-8',
    'THIRD_PARTY_NOTICES.md': 'text/markdown; charset=utf-8',
  }
  const assets = []
  for (const [path, bytes] of Object.entries(baseFiles)) {
    writeFileSync(join(dir, path), bytes)
    assets.push({
      path,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      contentType: contentTypes[path],
    })
  }
  const manifest = {
    schemaVersion: 1,
    id: 'unigateway.management-ui',
    name: 'UniGateway Management UI',
    kind: 'management-ui',
    version,
    entrypoint: 'index.html',
    managementApiCompat: {
      protocol: 'unigateway-management-api',
      minVersion,
      maxVersion,
      supportedVersions: apiVersions,
      range: `>=${minVersion} <${maxVersion + 1}`,
    },
    runtimeRequirements: {
      requiresSourceTree: false,
      requiresDevServer: false,
      requiresVsCode: false,
      requiresNetworkCdn: false,
      supportedBrowsers: 'ES2022+',
    },
    thirdPartyNotices: {
      file: 'THIRD_PARTY_NOTICES.md',
      licenseFile: 'LICENSE',
      license: 'MIT',
      bundledExternalPackages: [],
    },
    assets,
    bundleDigest: computeUiBundleDigest(assets),
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return { dir, manifest, baseFiles }
}

function buildSignedUiEnvelope(uiDir, publisher, privateKey) {
  const manifest = JSON.parse(readFileSync(join(uiDir, 'manifest.json'), 'utf8'))
  const files = {}
  for (const asset of manifest.assets) {
    files[asset.sha256] = readFileSync(join(uiDir, asset.path)).toString('base64')
  }
  const payload = JSON.stringify({ schemaVersion: 1, manifest })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  return { catalog: { publisher, payload, signature }, files }
}

test('uiLoader validates dist-ui/manifest.json API v1 compat & SHA-256 digests and rejects untrusted, tampered, or incompatible bundles', async t => {
  const loaded = loadUiBundle(DEFAULT_DIST_UI_DIR)
  assert.equal(loaded.manifest.id, 'unigateway.management-ui')
  assert.deepEqual(loaded.manifest.managementApiCompat.supportedVersions, [1])
  assert.ok(loaded.routeAssets.has('/'))
  assert.ok(loaded.routeAssets.has('/app.js'))
  assert.ok(loaded.routeAssets.has('/style.css'))

  const work = mkdtempSync(join(tmpdir(), 'union-ui-loader-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  assert.throws(() => loadUiBundle(join(work, 'missing')), { code: 'UI_ASSETS_MISSING' })

  // Arbitrary frontend package (must not gain management UI trust)
  const arbDir = join(work, 'arbitrary')
  buildSyntheticUiBundle(arbDir)
  const arbManifest = JSON.parse(readFileSync(join(arbDir, 'manifest.json'), 'utf8'))
  arbManifest.id = 'thirdparty.dashboard'
  arbManifest.kind = 'frontend'
  writeFileSync(join(arbDir, 'manifest.json'), JSON.stringify(arbManifest))
  assert.throws(() => loadUiBundle(arbDir), { code: 'UNTRUSTED_UI_PACKAGE' })

  // Incompatible Management API v2 bundle
  const incompatDir = join(work, 'incompat')
  buildSyntheticUiBundle(incompatDir, { apiVersions: [2], minVersion: 2, maxVersion: 2 })
  assert.throws(() => loadUiBundle(incompatDir), { code: 'UNSUPPORTED_API_VERSION' })

  // Tampered asset SHA-256
  const tamperedDir = join(work, 'tampered')
  cpSync(DEFAULT_DIST_UI_DIR, tamperedDir, { recursive: true })
  writeFileSync(join(tamperedDir, 'app.js'), readFileSync(join(tamperedDir, 'app.js'), 'utf8') + '\n// tampered\n')
  assert.throws(() => loadUiBundle(tamperedDir), { code: 'DIGEST_MISMATCH' })

  // Unexpected extra file
  const extraDir = join(work, 'extra')
  cpSync(DEFAULT_DIST_UI_DIR, extraDir, { recursive: true })
  writeFileSync(join(extraDir, 'extra.js'), 'console.log(1)')
  assert.throws(() => loadUiBundle(extraDir), { code: 'UNEXPECTED_CONTENT' })

  // Hygiene violation (personal path / VS Code API) even with matching digest
  const poisonDir = join(work, 'poison')
  buildSyntheticUiBundle(poisonDir)
  const badBytes = Buffer.from('// /Users/alice/.union/console\nconst x = acquireVsCodeApi()\n', 'utf8')
  writeFileSync(join(poisonDir, 'app.js'), badBytes)
  const pManifest = JSON.parse(readFileSync(join(poisonDir, 'manifest.json'), 'utf8'))
  const appAsset = pManifest.assets.find(a => a.path === 'app.js')
  appAsset.size = badBytes.length
  appAsset.sha256 = sha256Hex(badBytes)
  pManifest.bundleDigest = computeUiBundleDigest(pManifest.assets)
  writeFileSync(join(poisonDir, 'manifest.json'), JSON.stringify(pManifest))
  assert.throws(() => loadUiBundle(poisonDir), { code: 'UNTRUSTED_UI_PACKAGE' })

  // Signed bundle negative & positive verification
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const validSrc = join(work, 'signed-src')
  buildSyntheticUiBundle(validSrc, { version: '2.2.0', marker: 'signed-2.2.0' })
  const signed = buildSignedUiEnvelope(validSrc, 'trusted-pub', privateKey)

  const stateDir = join(work, 'state')
  assert.throws(
    () =>
      installUi({
        stateDir,
        signedBundle: signed,
        keys: { other: publicKey },
      }),
    { code: 'UNKNOWN_PUBLISHER' },
  )

  const badSig = structuredClone(signed)
  badSig.catalog.payload = badSig.catalog.payload.replace('2.2.0', '2.2.1')
  assert.throws(
    () =>
      installUi({
        stateDir,
        signedBundle: badSig,
        keys: { 'trusted-pub': publicKey },
      }),
    { code: 'BAD_SIGNATURE' },
  )

  const okInstall = installUi({
    stateDir,
    signedBundle: signed,
    keys: { 'trusted-pub': publicKey },
  })
  assert.equal(okInstall.installed, true)
  assert.equal(okInstall.version, '2.2.0')
})

test('post-installing optional UI attaches to running headless daemon without resetting engines, tasks, or business sessions', async t => {
  const { stateDir, config } = environment(t)
  const daemon = await startConsole({ stateDir, config })
  t.after(() => daemon.close())

  assert.equal(daemon.mode, 'headless')
  assert.equal(daemon.uiAttached, false)

  // Install & start engine + issue business grant + open business session BEFORE UI exists
  const enginePlan = await requestConsole(stateDir, 'plan', ['install', data + '@1.0.0'])
  await requestConsole(stateDir, 'apply', [enginePlan.id])
  const caller = { userId: 'alice', workspaceId: 'lab', entry: 'workflow' }
  await requestConsole(stateDir, 'grant', [{ id: 'g1', operationId: 'edit.v1', permissions: ['read'], userId: 'alice', workspaceId: 'lab' }])
  const bizClient = daemon.connect(caller)
  const taskReceipt = join(stateDir, 'data', data, 'task-keep.json')
  writeFileSync(taskReceipt, JSON.stringify({ taskId: 'task-1', status: 'running' }))

  const callBusinessRpc = async () => {
    const res = await fetch(daemon.rpcUrl + '/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bizClient.token, 'content-type': 'application/json' },
      body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: bizClient.token } }),
    })
    return res.json()
  }
  assert.equal((await callBusinessRpc()).result, '1.0.0')

  // Headless routes & links blocked
  assert.equal((await fetch(daemon.origin + '/')).status, 404)
  assert.equal((await fetch(daemon.origin + '/session', { method: 'POST' })).status, 404)
  await assert.rejects(requestConsole(stateDir, 'link.issue', []), { code: 'UI_NOT_ATTACHED' })

  // Unconfirmed ui.install must fail
  await assert.rejects(requestConsole(stateDir, 'ui.install', [{ sourceDir: DEFAULT_DIST_UI_DIR }]), {
    code: 'CONFIRMATION_REQUIRED',
  })

  // Structured ManagementRequest plan.preview -> replaced plan fails -> latest plan succeeds
  const stalePlan = await requestConsole(stateDir, 'plan.preview', ['ui-install', DEFAULT_DIST_UI_DIR])
  const uiPlan = await requestConsole(stateDir, 'plan.preview', ['ui-install', DEFAULT_DIST_UI_DIR])
  assert.equal(uiPlan.action, 'ui.install')
  assert.equal(uiPlan.to, '2.1.0')

  const discovery = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8'))
  const staleResp = await fetch(daemon.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 1,
      instanceId: daemon.instanceId,
      action: 'ui.install',
      callerSurface: 'cli',
      params: { sourceDir: DEFAULT_DIST_UI_DIR },
      confirmation: {
        planId: stalePlan.planId,
        planDigest: stalePlan.planDigest,
        instanceId: daemon.instanceId,
        action: 'ui.install',
        callerSurface: 'cli',
      },
    }),
  })
  assert.equal(staleResp.status, 409)
  assert.equal((await staleResp.json()).error, 'PLAN_CONFLICT')

  const installResp = await fetch(daemon.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 1,
      instanceId: daemon.instanceId,
      action: 'ui.install',
      callerSurface: 'cli',
      params: { sourceDir: DEFAULT_DIST_UI_DIR },
      confirmation: {
        planId: uiPlan.planId,
        planDigest: uiPlan.planDigest,
        instanceId: daemon.instanceId,
        action: 'ui.install',
        callerSurface: 'cli',
      },
    }),
  })
  assert.equal(installResp.status, 200)
  const installData = await installResp.json()
  assert.equal(installData.uiAttached, true)
  assert.equal(installData.mode, 'with-ui')
  assert.equal(daemon.uiAttached, true)
  assert.equal(daemon.mode, 'with-ui')

  // Replay of consumed UI plan must fail
  const replayResp = await fetch(daemon.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 1,
      instanceId: daemon.instanceId,
      action: 'ui.install',
      callerSurface: 'cli',
      params: { sourceDir: DEFAULT_DIST_UI_DIR },
      confirmation: {
        planId: uiPlan.planId,
        planDigest: uiPlan.planDigest,
        instanceId: daemon.instanceId,
        action: 'ui.install',
        callerSurface: 'cli',
      },
    }),
  })
  assert.equal(replayResp.status, 409)
  assert.equal((await replayResp.json()).error, 'PLAN_CONFLICT')

  // Verify /health, static assets, and dist-ui wire format (/session + /manage)
  const health = await (await fetch(daemon.origin + '/health')).json()
  assert.equal(health.uiAttached, true)
  assert.equal(health.mode, 'with-ui')
  assert.equal(health.capabilities.ui.available, true)

  const indexRes = await fetch(daemon.origin + '/')
  assert.equal(indexRes.status, 200)
  assert.match(await indexRes.text(), /UniGateway/)

  const { url } = await requestConsole(stateDir, 'link.issue', [])
  const nonce = new URL(url).hash.slice(1)
  const sessionRes = await fetch(daemon.origin + '/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + nonce, origin: daemon.origin },
  })
  assert.equal(sessionRes.status, 200)
  const { token: browserToken } = await sessionRes.json()

  // Exact dist-ui/src/apiClient.js payload format
  const uiStatusRes = await fetch(daemon.origin + '/manage', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + browserToken,
      origin: daemon.origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      action: 'status',
      args: [],
      apiVersion: 1,
      callerSurface: 'browser-ui',
    }),
  })
  assert.equal(uiStatusRes.status, 200)
  const uiStatus = await uiStatusRes.json()
  assert.equal(uiStatus.apiVersion, 1)
  assert.equal(uiStatus.uiAttached, true)
  assert.equal(uiStatus.engines[0].status, 'ready')

  // Browser cannot invoke local-cli-only UI/credential/trace actions
  for (const forbidden of ['ui.install', 'ui.remove', 'ui.disable', 'credentials.rotate', 'link.issue', 'client.issue', 'trace.query']) {
    const res = await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + browserToken,
        origin: daemon.origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: forbidden, args: [], apiVersion: 1, callerSurface: 'browser-ui' }),
    })
    assert.equal(res.status, 403, `browser must be rejected for ${forbidden}`)
    assert.equal((await res.json()).error, 'LOCAL_CLI_ONLY')
  }

  // Verify continuity: business RPC, engine, and task receipt were never reset!
  assert.equal((await callBusinessRpc()).result, '1.0.0')
  assert.equal(readFileSync(taskReceipt, 'utf8'), JSON.stringify({ taskId: 'task-1', status: 'running' }))
})

test('single-use nonce, TTL expiry, loopback Origin/Host checks, session revocation, and page-close continuity', async t => {
  const { stateDir, config } = environment(t)
  installUi({ stateDir, sourceDir: DEFAULT_DIST_UI_DIR })

  const daemon = await startConsole({
    stateDir,
    config,
    launchTtlMs: 80,
    sessionTtlMs: 140,
  })
  t.after(() => daemon.close())

  const enginePlan = await requestConsole(stateDir, 'plan', ['install', data + '@1.0.0'])
  await requestConsole(stateDir, 'apply', [enginePlan.id])
  const caller = { userId: 'bob', workspaceId: 'ws1', entry: 'workflow' }
  await requestConsole(stateDir, 'grant', [{ id: 'g-bob', operationId: 'edit.v1', permissions: ['read'], userId: 'bob', workspaceId: 'ws1' }])
  const biz = daemon.connect(caller)

  // Origin & Host enforcement
  for (const badOrigin of ['https://evil.invalid', 'http://127.0.0.1:1', 'null', '']) {
    const r = await fetch(daemon.origin + '/health', { headers: { Origin: badOrigin } })
    assert.equal(r.status, 403, `expected 403 for Origin=${JSON.stringify(badOrigin)}`)
  }
  const { url: l1 } = await requestConsole(stateDir, 'link.issue', [])
  const n1 = new URL(l1).hash.slice(1)
  assert.equal(
    (await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + n1, origin: 'https://evil.invalid' },
    })).status,
    403,
  )

  // Single-use nonce
  const ok1 = await fetch(daemon.origin + '/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + n1, origin: daemon.origin },
  })
  assert.equal(ok1.status, 200)
  const { token: t1 } = await ok1.json()
  assert.equal(
    (await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + n1, origin: daemon.origin },
    })).status,
    401,
  )

  // Browser self-revocation (e.g. closing/logging out tab) does not affect daemon, engines, or business RPC
  assert.equal(
    (await fetch(daemon.origin + '/session/revoke', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + t1, origin: daemon.origin },
    })).status,
    200,
  )
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + t1, origin: daemon.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )

  // Expired launch nonce
  const { url: l2 } = await requestConsole(stateDir, 'link.issue', [])
  const n2 = new URL(l2).hash.slice(1)
  await new Promise(r => setTimeout(r, 110))
  assert.equal(
    (await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + n2, origin: daemon.origin },
    })).status,
    401,
  )

  // Expired browser session
  const { url: l3 } = await requestConsole(stateDir, 'link.issue', [])
  const n3 = new URL(l3).hash.slice(1)
  const { token: t3 } = await (
    await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + n3, origin: daemon.origin },
    })
  ).json()
  await new Promise(r => setTimeout(r, 170))
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + t3, origin: daemon.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )

  // CLI ui.revoke invalidates active session & pending nonce immediately
  const longDaemon = await startConsole({ stateDir: stateDir + '-long', config })
  t.after(() => longDaemon.close())
  await requestConsole(stateDir + '-long', 'ui.install', [{ sourceDir: DEFAULT_DIST_UI_DIR, confirm: true }])
  const { url: l4 } = await requestConsole(stateDir + '-long', 'link.issue', [])
  const { url: l5 } = await requestConsole(stateDir + '-long', 'link.issue', [])
  const { token: t4 } = await (
    await fetch(longDaemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l4).hash.slice(1), origin: longDaemon.origin },
    })
  ).json()
  const revoked = await requestConsole(stateDir + '-long', 'ui.revoke', [])
  assert.equal(revoked.revoked, true)
  assert.equal(revoked.invalidatedSessions, 1)
  assert.equal(
    (await fetch(longDaemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + t4, origin: longDaemon.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )
  assert.equal(
    (await fetch(longDaemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l5).hash.slice(1), origin: longDaemon.origin },
    })).status,
    401,
  )

  // Business RPC & engine stayed live throughout
  const rpcRes = await fetch(daemon.rpcUrl + '/rpc', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + biz.token, 'content-type': 'application/json' },
    body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: biz.token } }),
  })
  assert.equal((await rpcRes.json()).result, '1.0.0')
})

test('replace, disable, re-enable, rollback, remove, and disk-tamper recovery preserve engines, tasks, and business sessions', async t => {
  const { dir, stateDir, config } = environment(t)
  const v2Src = join(dir, 'ui-2.1.1')
  buildSyntheticUiBundle(v2Src, { version: '2.1.1', marker: 'upgrade-marker' })

  const daemon = await startConsole({ stateDir, config })
  t.after(async () => {
    try {
      await daemon.close()
    } catch {
      /* may already be closed */
    }
  })

  const enginePlan = await requestConsole(stateDir, 'plan', ['install', data + '@1.0.0'])
  await requestConsole(stateDir, 'apply', [enginePlan.id])
  const caller = { userId: 'carol', workspaceId: 'proj', entry: 'workflow' }
  await requestConsole(stateDir, 'grant', [{ id: 'g-carol', operationId: 'edit.v1', permissions: ['read'], userId: 'carol', workspaceId: 'proj' }])
  const biz = daemon.connect(caller)
  const checkBiz = async () => {
    const r = await fetch(daemon.rpcUrl + '/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + biz.token, 'content-type': 'application/json' },
      body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: biz.token } }),
    })
    assert.equal((await r.json()).result, '1.0.0')
  }

  // Install v2.1.0
  await requestConsole(stateDir, 'ui.install', [{ sourceDir: DEFAULT_DIST_UI_DIR, confirm: true }])
  const l1 = await requestConsole(stateDir, 'link.issue', [])
  const l1Unused = await requestConsole(stateDir, 'link.issue', [])
  const { token: s1 } = await (
    await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l1.url).hash.slice(1) },
    })
  ).json()

  // Replace/upgrade to v2.1.1 -> old session s1 & unused link l1Unused must fail immediately
  const upg = await requestConsole(stateDir, 'ui.install', [{ sourceDir: v2Src, confirm: true }])
  assert.equal(upg.version, '2.1.1')
  assert.equal(upg.invalidatedSessions, 1)
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + s1, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )
  assert.equal(
    (await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l1Unused.url).hash.slice(1) },
    })).status,
    401,
  )
  assert.match(await (await fetch(daemon.origin + '/app.js')).text(), /upgrade-marker/)
  await checkBiz()

  // Rollback to v2.1.0
  const l2 = await requestConsole(stateDir, 'link.issue', [])
  const { token: s2 } = await (
    await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l2.url).hash.slice(1) },
    })
  ).json()
  const rb = await requestConsole(stateDir, 'ui.rollback', [{ confirm: true }])
  assert.equal(rb.version, '2.1.0')
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + s2, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )

  // Disable UI -> routes return 404, session/link invalidated, engines & business RPC intact
  const l3 = await requestConsole(stateDir, 'link.issue', [])
  const { token: s3 } = await (
    await fetch(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(l3.url).hash.slice(1) },
    })
  ).json()
  const dis = await requestConsole(stateDir, 'ui.disable', [{ confirm: true }])
  assert.equal(dis.installed, true)
  assert.equal(dis.enabled, false)
  assert.equal(dis.uiAttached, false)
  assert.equal((await fetch(daemon.origin + '/')).status, 404)
  assert.equal((await fetch(daemon.origin + '/app.js')).status, 404)
  assert.equal((await fetch(daemon.origin + '/session', { method: 'POST', headers: { authorization: 'Bearer x' } })).status, 404)
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + s3, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )
  assert.equal((await (await fetch(daemon.origin + '/health')).json()).capabilities.ui.reason, 'UI_DISABLED')
  await checkBiz()

  // Re-enable -> old s3 remains invalid, new link works
  await requestConsole(stateDir, 'ui.enable', [{ confirm: true }])
  assert.equal(
    (await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + s3, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )
  assert.equal((await fetch(daemon.origin + '/')).status, 200)

  // Disk tamper while running -> GET /app.js refuses to serve tampered JS and detaches UI
  const inspected = inspectUiInstallation(stateDir)
  writeFileSync(join(inspected.slotDir, 'app.js'), '// evil injected')
  const tamperedRes = await fetch(daemon.origin + '/app.js')
  assert.equal(tamperedRes.status, 403)
  assert.equal((await tamperedRes.json()).error, 'DIGEST_MISMATCH')
  assert.equal(daemon.uiAttached, false)
  await daemon.close()

  // Restarting daemon when installed UI is tampered stays safely headless with diagnostic reason
  const recovered = await startConsole({ stateDir, config })
  assert.equal(recovered.mode, 'headless')
  assert.equal(recovered.uiAttached, false)
  assert.equal(recovered.health().capabilities.ui.reason, 'DIGEST_MISMATCH')
  await recovered.close()

  // Reinstall & remove UI cleanly without losing engine/data
  const finalDaemon = await startConsole({ stateDir, config })
  t.after(() => finalDaemon.close())
  await requestConsole(stateDir, 'ui.install', [{ sourceDir: DEFAULT_DIST_UI_DIR, confirm: true }])
  assert.equal(finalDaemon.uiAttached, true)
  const rmPlan = await requestConsole(stateDir, 'plan.preview', ['ui-remove'])
  const rmRes = await requestConsole(stateDir, 'ui.remove', [{ planId: rmPlan.planId }])
  assert.equal(rmRes.installed, false)
  assert.equal(rmRes.uiAttached, false)
  assert.equal((await fetch(finalDaemon.origin + '/')).status, 404)
  assert.equal(existsSync(join(stateDir, 'data', data)), true)
  assert.equal(inspectUiInstallation(stateDir).installed, false)
})

test('standalone launcher (launchUi) reuses single daemon, avoids 2nd stateDir, and guides when stopped or UI missing', async t => {
  const { dir, stateDir, configFile } = environment(t)
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // 1. Daemon stopped + user did not choose to start -> guidance without creating stateDir
  const missingStateDir = join(dir, 'never-created-state')
  const stoppedPrompt = await launchUi({ stateDir: missingStateDir, startIfStopped: false })
  assert.equal(stoppedPrompt.launched, false)
  assert.equal(stoppedPrompt.code, 'DAEMON_NOT_RUNNING')
  assert.equal(existsSync(missingStateDir), false)

  // 2. User chooses to start, but optional UI is not installed yet -> clear UI_NOT_INSTALLED guidance
  const noUi = await launchUi({ stateDir, startIfStopped: true, configFile, openBrowser: false })
  assert.equal(noUi.launched, false)
  assert.equal(noUi.code, 'UI_NOT_INSTALLED')
  assert.equal(existsSync(join(stateDir, 'console.lock')), false)

  // 3. Install optional UI, then launchUi with prompt approval -> starts detached daemon on same stateDir
  installUi({ stateDir, sourceDir: DEFAULT_DIST_UI_DIR })
  const openedUrls = []
  const firstLaunch = await launchUi({
    stateDir,
    configFile,
    onPrompt: async () => true,
    openUrl: async url => {
      openedUrls.push(url)
      return { opened: true }
    },
  })
  assert.equal(firstLaunch.launched, true)
  assert.equal(firstLaunch.startedDaemon, true)
  assert.equal(firstLaunch.reused, false)
  assert.equal(firstLaunch.stateRoot, stateDir)
  assert.equal(openedUrls.length, 1)

  // 4. Re-open twice -> reuses exact same daemon instanceId & pid, never launches a 2nd daemon
  const secondLaunch = await launchUi({
    stateDir,
    openUrl: async url => {
      openedUrls.push(url)
      return { opened: true }
    },
  })
  assert.equal(secondLaunch.launched, true)
  assert.equal(secondLaunch.startedDaemon, false)
  assert.equal(secondLaunch.reused, true)
  assert.equal(secondLaunch.instanceId, firstLaunch.instanceId)
  assert.equal(secondLaunch.pid, firstLaunch.pid)
  assert.notEqual(secondLaunch.url, firstLaunch.url)
  assert.equal((await getDaemonStatus(stateDir)).pid, firstLaunch.pid)

  // Both issued URLs can authenticate independently (single-use each)
  for (const url of openedUrls) {
    const u = new URL(url)
    const r = await fetch(u.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + u.hash.slice(1), origin: u.origin },
    })
    assert.equal(r.status, 200)
  }

  // 5. Disable UI while daemon runs -> launcher reports UI_DISABLED without starting a 2nd daemon
  await requestConsole(stateDir, 'ui.disable', [{ confirm: true }])
  const disabledLaunch = await launchUi({ stateDir, openBrowser: false })
  assert.equal(disabledLaunch.launched, false)
  assert.equal(disabledLaunch.reused, true)
  assert.equal(disabledLaunch.code, 'UI_DISABLED')
  assert.equal(disabledLaunch.instanceId, firstLaunch.instanceId)
})

test('CLI `ui` subcommands wire status, install, open, revoke, disable, enable, rollback, and remove with #106 exit codes', async t => {
  const { dir, stateDir, configFile } = environment(t)
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  const cli = args => runCli(['--state-dir', stateDir, ...args], { cwd: dir })
  const v2Src = join(dir, 'cli-ui-2.1.1')
  buildSyntheticUiBundle(v2Src, { version: '2.1.1', marker: 'cli-v211' })

  // 1. Help & initial status
  const helpUi = await cli(['help', 'ui', '--json'])
  assert.equal(helpUi.code, 0)
  assert.equal(helpUi.json.command, 'ui')

  const badSub = await cli(['ui', 'bogus'])
  assert.equal(badSub.code, 2)
  assert.equal(badSub.errorJson.error, 'UNKNOWN_COMMAND')

  const st0 = await cli(['ui', 'status'])
  assert.equal(st0.code, 0)
  assert.equal(st0.json.installed, false)
  assert.equal(st0.json.daemonRunning, false)

  // 2. `ui open` while daemon is stopped without `--start` fails exit 3 without creating state files
  const openStopped = await cli(['ui', 'open', '--no-browser'])
  assert.equal(openStopped.code, 3)
  assert.equal(openStopped.errorJson.error, 'DAEMON_NOT_RUNNING')

  // 3. Offline `ui install` confirmation / cancel / dry-run / plan-digest mismatch / --yes
  assert.equal((await cli(['ui', 'install'])).code, 6)
  assert.equal((await cli(['ui', 'install', '--no'])).code, 6)
  const dryInstall = await cli(['ui', 'install', '--dry-run'])
  assert.equal(dryInstall.code, 0)
  assert.equal(dryInstall.json.dryRun, true)
  assert.equal(dryInstall.json.applied, false)
  assert.equal((await cli(['ui', 'status'])).json.installed, false)

  const badDigest = await cli(['ui', 'install', '--plan-digest', '0'.repeat(64), '--yes'])
  assert.equal(badDigest.code, 7)
  assert.equal(badDigest.errorJson.error, 'PLAN_CONFLICT')

  const offlineInstall = await cli(['ui', 'install', '--yes'])
  assert.equal(offlineInstall.code, 0, offlineInstall.stderr)
  assert.equal(offlineInstall.json.applied, true)
  assert.equal(offlineInstall.json.version, '2.1.0')

  // 4. `ui open --start --no-browser` starts detached daemon without printing sensitive #nonce, then reuses it
  const openStart = await cli(['ui', 'open', '--start', '--config', configFile, '--no-browser'])
  assert.equal(openStart.code, 0, openStart.stderr)
  assert.equal(openStart.json.launched, true)
  assert.equal(openStart.json.startedDaemon, true)
  assert.ok(!openStart.stdout.includes('#'))

  const openReuse = await cli(['ui', 'open', '--no-browser'])
  assert.equal(openReuse.code, 0, openReuse.stderr)
  assert.equal(openReuse.json.reused, true)
  assert.equal(openReuse.json.startedDaemon, false)
  assert.equal(openReuse.json.pid, openStart.json.pid)
  assert.equal(openReuse.json.instanceId, openStart.json.instanceId)
  assert.ok(!openReuse.stdout.includes('#'))

  // 5. Online `ui install` upgrade -> `ui revoke` -> `ui rollback` -> `ui disable` -> `ui enable` -> `ui remove`
  const onlineUpg = await cli(['ui', 'install', v2Src, '--yes'])
  assert.equal(onlineUpg.code, 0, onlineUpg.stderr)
  assert.equal(onlineUpg.json.version, '2.1.1')

  const linkRes = await cli(['link'])
  assert.equal(linkRes.code, 0)
  const nonce = new URL(linkRes.json.url).hash.slice(1)
  const { token } = await (
    await fetch(openStart.json.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + nonce, origin: openStart.json.origin },
    })
  ).json()

  assert.equal((await cli(['ui', 'revoke'])).code, 6)
  const revoked = await cli(['ui', 'revoke', '--yes'])
  assert.equal(revoked.code, 0)
  assert.equal(revoked.json.invalidatedSessions, 1)
  assert.equal(
    (await fetch(openStart.json.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )

  const rb = await cli(['ui', 'rollback', '--yes'])
  assert.equal(rb.code, 0, rb.stderr)
  assert.equal(rb.json.version, '2.1.0')

  const dis = await cli(['ui', 'disable', '--yes'])
  assert.equal(dis.code, 0)
  assert.equal(dis.json.uiAttached, false)
  const openDisabled = await cli(['ui', 'open', '--no-browser'])
  assert.equal(openDisabled.code, 8)
  assert.equal(openDisabled.errorJson.error, 'UI_DISABLED')

  const en = await cli(['ui', 'enable', '--yes'])
  assert.equal(en.code, 0)
  assert.equal(en.json.uiAttached, true)

  assert.equal((await cli(['ui', 'remove'])).code, 6)
  const rm = await cli(['ui', 'remove', '--yes'])
  assert.equal(rm.code, 0, rm.stderr)
  assert.equal(rm.json.installed, false)
  assert.equal(rm.json.uiAttached, false)

  const stFinal = await cli(['ui', 'status'])
  assert.equal(stFinal.code, 0)
  assert.equal(stFinal.json.installed, false)
  assert.equal(stFinal.json.daemonRunning, true)
})
