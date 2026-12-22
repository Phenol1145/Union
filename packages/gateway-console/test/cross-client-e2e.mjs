import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGateway, serveGateway } from '@uni/unigateway'
import {
  DEFAULT_DIST_UI_DIR,
  requestConsole,
  startConsole,
  stopDaemon,
} from '@uni/gateway-console'
import { data, deployment, flow } from './fixture.mjs'

const pkgDir = fileURLToPath(new URL('..', import.meta.url))
const pyE2eScript = fileURLToPath(new URL('./cross-client-e2e.py', import.meta.url))

function makeSignedArtifact({ id, version, codeBody, privateKey }) {
  const bytes = Buffer.from(codeBody)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const manifest = {
    schemaVersion: 1,
    kind: 'runtime',
    id,
    host: id,
    version,
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [],
  }
  const pkg = {
    manifest,
    files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
  }
  const payload = JSON.stringify({ version: 1, packages: [pkg] })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  return {
    sha256,
    bytes,
    pkg,
    bundle: Buffer.from(
      JSON.stringify({
        catalog: { publisher: 'test', payload, signature },
        files: { [sha256]: bytes.toString('base64') },
      }),
    ),
  }
}

function createCrossClientFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-cross-e2e-'))
  const stateDir = join(dir, 'state')
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const dataV1 = makeSignedArtifact({
    id: data,
    version: '1.0.0',
    privateKey,
    codeBody:
      'export function createPlugins({approved,options}){if(!options.dataRoot)throw Error("missing");' +
      'return approved.map(m=>({manifest:m,setup:()=>()=>"1.0.0"}))}\n' +
      'export function probe(){return {library:true,lean:false}}',
  })
  const dataV2 = makeSignedArtifact({
    id: data,
    version: '2.0.0',
    privateKey,
    codeBody:
      'export function createPlugins({approved,options}){if(!options.dataRoot)throw Error("missing");' +
      'return approved.map(m=>({manifest:m,setup:()=>()=>"2.0.0"}))}\n' +
      'export function probe(){return {library:true,lean:true}}',
  })
  const flowV1 = makeSignedArtifact({
    id: flow,
    version: '1.0.0',
    privateKey,
    codeBody:
      'export function createPlugins({approved}){return approved.map(m=>({manifest:m,setup:()=>()=>"flow-1.0.0"}))}\n' +
      'export function probe(){return {executor:true}}',
  })

  const v1Payload = JSON.stringify({ version: 1, packages: [dataV1.pkg, flowV1.pkg] })
  const v1Signature = sign(null, Buffer.from(v1Payload), privateKey).toString('base64')
  const v1BundlePath = join(dir, 'v1-bundle.json')
  writeFileSync(
    v1BundlePath,
    JSON.stringify({
      catalog: { publisher: 'test', payload: v1Payload, signature: v1Signature },
      files: {
        [dataV1.sha256]: dataV1.bytes.toString('base64'),
        [flowV1.sha256]: flowV1.bytes.toString('base64'),
      },
    }),
  )

  const dataDep = deployment(data)
  dataDep.optionalCapabilities = ['lean']
  dataDep.capabilityMap = { 'edit.v1': ['library', 'lean'] }

  return {
    dir,
    stateDir,
    privateKey,
    publicKey,
    dataV1,
    dataV2,
    flowV1,
    v1BundlePath,
    dataDep,
  }
}

test('single management daemon enforces cross-client pendingPlan visibility, PLAN_CONFLICT, PLAN_EXPIRED, and cancel across CLI and browser API', async t => {
  const fx = createCrossClientFixture(t)
  const config = {
    keys: { test: fx.publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [fx.dataDep, deployment(flow)],
    offline: fx.v1BundlePath,
  }
  const daemon = await startConsole({ stateDir: fx.stateDir, config, withUi: true, uiDir: DEFAULT_DIST_UI_DIR })
  t.after(() => daemon.close())

  const { url } = await requestConsole(fx.stateDir, 'link.issue', [])
  const sessionRes = await fetch(daemon.origin + '/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + new URL(url).hash.slice(1), origin: daemon.origin },
  })
  assert.equal(sessionRes.status, 200)
  const { token: browserToken } = await sessionRes.json()

  const browserPost = async payload => {
    const res = await fetch(daemon.origin + '/manage', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + browserToken,
        origin: daemon.origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ apiVersion: 1, callerSurface: 'browser-ui', ...payload }),
    })
    return { status: res.status, body: await res.json() }
  }

  // 1. CLI creates plan -> browser inspects pendingPlan via status & plan.pending without creating a second plan
  const cliPlan = await requestConsole(fx.stateDir, 'plan', ['install', `${data}@1.0.0`])
  assert.equal(cliPlan.createdBy, 'cli')
  assert.match(cliPlan.planDigest, /^[0-9a-f]{64}$/)

  const uiStatus = await browserPost({ action: 'status', args: [] })
  assert.equal(uiStatus.status, 200)
  assert.equal(uiStatus.body.pendingPlan.id, cliPlan.id)
  assert.equal(uiStatus.body.pendingPlan.planDigest, cliPlan.planDigest)
  assert.equal(uiStatus.body.pendingPlan.createdBy, 'cli')

  const uiPending = await browserPost({ action: 'plan.pending', args: [] })
  assert.equal(uiPending.status, 200)
  assert.equal(uiPending.body.pending, true)
  assert.equal(uiPending.body.pendingPlan.id, cliPlan.id)

  // 2. Browser creates replacement plan -> old CLI planId fails with 409 PLAN_CONFLICT
  const uiPlan = await browserPost({ action: 'plan', args: ['install', `${data}@1.0.0`] })
  assert.equal(uiPlan.status, 200)
  assert.equal(uiPlan.body.createdBy, 'browser-ui')
  assert.notEqual(uiPlan.body.id, cliPlan.id)

  await assert.rejects(requestConsole(fx.stateDir, 'apply', [cliPlan.id]), { code: 'PLAN_CONFLICT' })

  // 3. CLI inspects UI-created plan & confirms with digest -> browser replay fails with 409 PLAN_CONFLICT
  const cliStatus = await requestConsole(fx.stateDir, 'status', [])
  assert.equal(cliStatus.pendingPlan.id, uiPlan.body.id)
  assert.equal(cliStatus.pendingPlan.createdBy, 'browser-ui')

  const applied = await requestConsole(fx.stateDir, 'apply', [uiPlan.body.id], undefined, {
    planDigest: uiPlan.body.planDigest,
  })
  assert.equal(applied.installed[0].version, '1.0.0')
  assert.equal(applied.pendingPlan, null)

  const staleReplay = await browserPost({ action: 'apply', args: [uiPlan.body.id] })
  assert.equal(staleReplay.status, 409)
  assert.equal(staleReplay.body.error, 'PLAN_CONFLICT')

  // 4. Unknown planId preserves CONFIRMATION_REQUIRED; expired plan returns PLAN_EXPIRED; cancel prevents apply
  await assert.rejects(requestConsole(fx.stateDir, 'apply', ['never-existed-plan']), {
    code: 'CONFIRMATION_REQUIRED',
  })

  const expired = await requestConsole(fx.stateDir, 'plan', ['install', `${flow}@1.0.0`], undefined, { ttlMs: 0 })
  await assert.rejects(requestConsole(fx.stateDir, 'apply', [expired.id]), { code: 'PLAN_EXPIRED' })

  const toCancel = await browserPost({ action: 'plan', args: ['install', `${flow}@1.0.0`] })
  assert.equal(toCancel.status, 200)
  const cancelled = await browserPost({ action: 'plan.cancel', args: [toCancel.body.id] })
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.cancelled, true)
  await assert.rejects(requestConsole(fx.stateDir, 'apply', [toCancel.body.id]), { code: 'PLAN_CONFLICT' })
})

test('real Playwright Chromium + real bin/console.mjs CLI cross-client E2E against single daemon', { timeout: 90000 }, async t => {
  const fx = createCrossClientFixture(t)
  t.after(async () => {
    try {
      await stopDaemon(fx.stateDir)
    } catch {
      /* already stopped */
    }
  })

  const repoServer = createServer((req, res) => {
    if (req.url === '/catalog.json') {
      const payload = JSON.stringify({
        version: 1,
        packages: [fx.dataV1.pkg, fx.dataV2.pkg, fx.flowV1.pkg],
      })
      const signature = sign(null, Buffer.from(payload), fx.privateKey).toString('base64')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ publisher: 'test', payload, signature }))
      return
    }
    for (const item of [fx.dataV1, fx.dataV2, fx.flowV1]) {
      if (req.url === `/files/${item.sha256}`) {
        res.writeHead(200, { 'content-length': String(item.bytes.length) })
        res.end(item.bytes)
        return
      }
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolveListen => repoServer.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => repoServer.close(resolveClose)))
  const sourceUrl = `http://127.0.0.1:${repoServer.address().port}`

  const remoteCaller = {
    userId: 'remote-e2e',
    workspaceId: 'ws-remote',
    taskId: 'task-e2e',
    entry: 'workflow',
  }
  const remoteManifest = {
    schemaVersion: 1,
    kind: 'plugin',
    id: 'demo.remote-host',
    host: flow,
    version: '1.0.0',
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [
      {
        id: 'ping.v1',
        contractVersion: '1.0.0',
        ns: 'remote',
        method: 'ping',
        permissions: ['read'],
        entries: ['workflow'],
        mode: 'sync',
        provider: 'demo.remote-host',
        input: { type: 'object', properties: {} },
        output: { type: 'string' },
      },
    ],
  }
  const approved = [remoteManifest]
  const remoteGw = createGateway({ approved })
  remoteGw.grant({
    id: 'remote-allow',
    operationId: 'ping.v1',
    permissions: ['read'],
    userId: remoteCaller.userId,
    workspaceId: remoteCaller.workspaceId,
    taskId: remoteCaller.taskId,
  })
  remoteGw.register(approved[0], () => 'remote-ok')
  const remoteServer = await serveGateway({ gateway: remoteGw, port: 0 })
  t.after(async () => {
    await remoteServer.close()
    remoteGw.close()
  })
  const remoteToken = remoteServer.connect(remoteCaller).token

  const configFile = join(fx.dir, 'config.json')
  writeFileSync(
    configFile,
    JSON.stringify({
      keys: { test: fx.publicKey.export({ type: 'spki', format: 'pem' }) },
      source: sourceUrl,
      offline: fx.v1BundlePath,
      engines: [fx.dataDep, deployment(flow)],
      remote: [
        {
          id: 'lab-remote',
          url: remoteServer.url,
          token: remoteToken,
          caller: remoteCaller,
          approved,
        },
      ],
    }),
  )

  const fixturePayload = {
    dir: fx.dir,
    stateDir: fx.stateDir,
    configFile,
    v1BundlePath: fx.v1BundlePath,
    sourceUrl,
    remoteUrl: remoteServer.url,
    remoteToken,
    remoteCaller,
  }

  const pyResult = await new Promise((resolveRun, rejectRun) => {
    const child = spawn('python3', ['-I', '-B', pyE2eScript], {
      cwd: pkgDir,
      env: {
        ...process.env,
        CROSS_CLIENT_FIXTURE: JSON.stringify(fixturePayload),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk
    })
    child.on('error', rejectRun)
    child.on('close', code => {
      resolveRun({ code, stdout: stdout.trim(), stderr: stderr.trim() })
    })
  })

  assert.equal(pyResult.code, 0, `Playwright E2E failed:\nSTDOUT:\n${pyResult.stdout}\nSTDERR:\n${pyResult.stderr}`)
  const summary = JSON.parse(pyResult.stdout.splitlines ? pyResult.stdout : pyResult.stdout.split('\n').at(-1))
  assert.equal(summary.ok, true)
  assert.ok(summary.scenarios.single_daemon_attach.pid > 0)
  assert.equal(summary.scenarios.cli_plan_to_ui_confirm.installedVersion, '1.0.0')
  assert.equal(summary.scenarios.ui_plan_to_cli_confirm_and_stale_conflict.staleBrowserConvergedTo, '2.0.0')
  assert.equal(summary.scenarios.ui_plan_to_cli_confirm_and_stale_conflict.cliReplayError, 'PLAN_CONFLICT')
  assert.equal(summary.scenarios.concurrent_cancel_idempotency_busy_timeout.duplicateApplyRequestsSent, 1)
  assert.equal(summary.scenarios.concurrent_cancel_idempotency_busy_timeout.replayHttpStatus, 409)
  assert.equal(summary.scenarios.ui_flows_grants_remote_revoke_offline_reconnect.sessionRevokeAndOfflineVerified, true)

  // Verify console.json secret never leaked into daemon log
  const daemonLog = readFileSync(join(fx.stateDir, 'logs', 'console.log'), 'utf8')
  assert.doesNotMatch(daemonLog, /#[A-Za-z0-9_-]{20,}/)
  assert.doesNotMatch(daemonLog, /alice-canary-user/)
})
