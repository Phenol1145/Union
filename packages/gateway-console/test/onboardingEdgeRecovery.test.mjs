import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { createGateway } from '@uni/unigateway'
import {
  getDaemonStatus,
  isPidAlive,
  stopDaemon,
} from '../src/daemon.mjs'
import {
  DEFAULT_DIST_ONBOARDING_DIR,
  startGuiOnboardingServer,
} from '../src/guiOnboarding.mjs'
import {
  CHECKPOINT_FILENAME,
  ONBOARDING_STATE_FILENAME,
  OnboardingContractError,
  RESUME_CONTEXT_FILENAME,
  onboardingPaths,
  runNonInteractiveOnboarding,
  sanitizeText,
  verifyRemoteEndpoint,
} from '../src/onboardingWizard.mjs'
import { attachRemote } from '../src/remote.mjs'
import { data, deployment, environment, flow } from './fixture.mjs'

const execFileAsync = promisify(execFile)
const CLI_BIN = fileURLToPath(new URL('../bin/console.mjs', import.meta.url))

const SENTINEL_BEARER = 'tok_synth_bearer_267_never_leak_999'
const SENTINEL_NONCE = 'nonce_synth_267_one_time_launch_abcdef123456'
const SENTINEL_REMOTE_PASS = 'pass_synth_remote_267_xyz'
const SENTINEL_QUERY_TOKEN = 'qtok_synth_267_secret'

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function createLegacyVaultFixture(baseDir) {
  const legacyDir = join(baseDir, 'legacy-vault')
  mkdirSync(join(legacyDir, 'notes'), { recursive: true })
  const files = {
    meta: join(legacyDir, 'vault.json'),
    note: join(legacyDir, 'notes', 'research.md'),
    map: join(legacyDir, 'mindmap.um'),
  }
  writeFileSync(files.meta, JSON.stringify({ vaultId: 'legacy-267', version: 1, docs: 42 }, null, 2))
  writeFileSync(files.note, '# Legacy Research Notes\nImportant unmodified user content.\n')
  writeFileSync(files.map, 'mindmap\n  root((Legacy))\n    child\n')
  const snapshots = Object.fromEntries(Object.entries(files).map(([k, p]) => [k, sha256File(p)]))
  return {
    legacyDir,
    files,
    assertUnchanged() {
      for (const [key, filePath] of Object.entries(files)) {
        assert.equal(existsSync(filePath), true, `legacy file ${key} must still exist`)
        assert.equal(sha256File(filePath), snapshots[key], `legacy file ${key} must remain byte-identical`)
      }
    },
  }
}

function assertNoTmpStagingFiles(rootDir) {
  if (!existsSync(rootDir)) return
  for (const dir of [rootDir, join(rootDir, 'packages')]) {
    if (!existsSync(dir)) continue
    const leftover = readdirSync(dir).filter(name => name.startsWith('.tmp-'))
    assert.deepEqual(leftover, [], `unexpected leftover temp staging files in ${dir}`)
  }
}

async function createFaultyLoopbackRemote(t) {
  let mode = 'healthy'
  let healthHits = 0
  let rpcHits = 0
  const openSockets = new Set()

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/health') {
      healthHits++
      if (mode === 'drop') {
        req.socket.destroy()
        return
      }
      if (mode === '503') {
        res.writeHead(503, { 'Content-Type': 'text/plain' })
        res.end('Service Unavailable')
        return
      }
      if (mode === 'truncated-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"status":"rea')
        req.socket.destroy()
        return
      }
      if (mode === 'timeout') {
        // Hold connection open beyond client timeout; cleaned up on close.
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ready', apiVersion: 1 }))
      return
    }

    if (url.pathname === '/rpc' && req.method === 'POST') {
      rpcHits++
      if (mode === 'drop') {
        req.socket.destroy()
        return
      }
      if (mode === '503') {
        res.writeHead(503, { 'Content-Type': 'text/plain' })
        res.end('Upstream Unavailable')
        return
      }
      if (mode === 'timeout') {
        return
      }
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: body.id,
            ns: body.ns,
            method: body.method,
            ok: true,
            result: 'remote-recovered-ok',
          }),
        )
      })
      return
    }

    res.writeHead(404)
    res.end()
  })

  server.on('connection', socket => {
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))
  })

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const endpointUrl = `http://127.0.0.1:${port}`

  t.after(async () => {
    for (const sock of openSockets) sock.destroy()
    await new Promise(resolveClose => server.close(() => resolveClose()))
  })

  return {
    endpointUrl,
    setMode(next) {
      mode = next
    },
    getHits: () => ({ healthHits, rpcHits }),
  }
}

test('disk exhaustion: availableDiskBytes quota check and injected ENOSPC fail cleanly with zero half-written state and preserved legacy data', async t => {
  const env = environment(t)
  const legacy = createLegacyVaultFixture(env.dir)

  // 1) Quota-limited preflight via probeOverrides.availableDiskBytes (zero files created)
  const quotaStateDir = join(env.dir, 'state-quota-full')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: quotaStateDir,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      probeOverrides: { availableDiskBytes: 2048 },
    }),
    err => err instanceof OnboardingContractError && err.code === 'DISK_SPACE_INSUFFICIENT',
  )
  assert.equal(existsSync(quotaStateDir), false, 'quota preflight failure must not create stateDir')
  legacy.assertUnchanged()

  // 2) Mid-apply injected ENOSPC write failure (never fills real disk!)
  const enospcStateDir = join(env.dir, 'state-enospc-mid-apply')
  t.after(async () => {
    try {
      await stopDaemon(enospcStateDir)
    } catch {
      /* already stopped */
    }
  })

  const paths = onboardingPaths(enospcStateDir)
  let spawnedPid = null
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: enospcStateDir,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      hooks: {
        onStepComplete: async step => {
          if (step === 'install-packages') {
            const st = await getDaemonStatus(enospcStateDir)
            if (st.running) spawnedPid = st.pid
          }
        },
        writeJson: filePath => {
          if (filePath === paths.stateFile) {
            throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
          }
          // For other files during setup, fail if disk is already full after stateFile trigger
          writeFileSync(filePath, JSON.stringify({}), { mode: 0o600 })
        },
      },
    }),
    err =>
      err instanceof OnboardingContractError &&
      err.code === 'DISK_SPACE_INSUFFICIENT' &&
      /ENOSPC|磁盘空间/.test(err.message),
  )

  // Half-written stateFile must not exist, no .tmp-* staging files, and newly spawned daemon must be stopped!
  assert.equal(existsSync(paths.stateFile), false, 'ENOSPC must not leave half-written onboarding-state.json')
  assertNoTmpStagingFiles(enospcStateDir)
  const statusAfter = await getDaemonStatus(enospcStateDir)
  assert.equal(statusAfter.running, false, 'newly spawned daemon must be stopped on ENOSPC failure')
  if (spawnedPid) {
    assert.equal(isPidAlive(spawnedPid), false, 'daemon PID must not linger after ENOSPC cleanup')
  }
  legacy.assertUnchanged()
})

test('mid-flight network interruption against loopback remote (drop / 503 / timeout / truncated JSON) fails cleanly and retries idempotently upon recovery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-m17-remote-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacy = createLegacyVaultFixture(dir)
  const remote = await createFaultyLoopbackRemote(t)
  const stateDir = join(dir, 'state-remote-recovery')

  // 1) Onboarding remote-attach across all mid-flight fault modes: zero false success, zero partial state
  for (const faultMode of ['drop', '503', 'timeout', 'truncated-json']) {
    remote.setMode(faultMode)
    await assert.rejects(
      runNonInteractiveOnboarding({
        stateDir,
        profile: 'cli-only',
        engines: [],
        remoteTarget: { remoteId: 'drill-remote', endpointUrl: remote.endpointUrl },
        yes: true,
        hooks: { remoteTimeoutMs: 200 },
      }),
      err => err instanceof OnboardingContractError && err.code === 'REMOTE_UNREACHABLE',
      `expected REMOTE_UNREACHABLE during remote fault mode=${faultMode}`,
    )
    assert.equal(existsSync(onboardingPaths(stateDir).stateFile), false, `no false completion during ${faultMode}`)
  }

  // 2) Remote recovers -> clean retry succeeds, and second retry is idempotent
  remote.setMode('healthy')
  const firstSuccess = await runNonInteractiveOnboarding({
    stateDir,
    profile: 'cli-only',
    engines: [],
    remoteTarget: { remoteId: 'drill-remote', endpointUrl: remote.endpointUrl },
    yes: true,
    hooks: { remoteTimeoutMs: 1000 },
  })
  assert.equal(firstSuccess.ok, true)
  assert.equal(firstSuccess.serviceOnline, true)
  assert.equal(firstSuccess.sampleOperation.kind, 'remote-probe')
  assert.equal(firstSuccess.sampleOperation.remoteId, 'drill-remote')

  const secondRetry = await runNonInteractiveOnboarding({
    stateDir,
    profile: 'cli-only',
    engines: [],
    remoteTarget: { remoteId: 'drill-remote', endpointUrl: remote.endpointUrl },
    yes: true,
    hooks: { remoteTimeoutMs: 1000 },
  })
  assert.equal(secondRetry.ok, true)
  assert.equal(secondRetry.serviceOnline, true)
  assert.equal(secondRetry.reentry, true)

  // 3) Direct attachRemote() RPC forwarding under mid-flight faults & recovery (zero token leakage)
  const { approved } = deployment(flow)
  const gw = createGateway({ approved })
  t.after(() => gw.close())
  const caller = { userId: 'u-drill', workspaceId: 'ws-drill', taskId: 'task-drill' }
  const remoteLink = attachRemote(gw, {
    id: 'drill-remote',
    url: remote.endpointUrl,
    caller,
    token: SENTINEL_BEARER,
    approved,
    timeoutMs: 200,
  })
  t.after(() => remoteLink.detach())
  gw.grant({
    id: 'grant-drill',
    operationId: 'run.v1',
    permissions: ['read'],
    userId: caller.userId,
    workspaceId: caller.workspaceId,
    taskId: caller.taskId,
  })

  const session = gw.open({ ...caller, entry: 'workflow' })

  for (const [faultMode, expectedCode] of [
    ['drop', 'UNREACHABLE'],
    ['503', 'UNREACHABLE'],
    ['timeout', 'TIMEOUT'],
  ]) {
    remote.setMode(faultMode)
    await assert.rejects(
      session.call({ ns: 'demo', method: 'run', params: {} }),
      err => {
        assert.equal(err.code, expectedCode, `attachRemote fault=${faultMode} should map to ${expectedCode}`)
        assert.ok(!String(err.message).includes(SENTINEL_BEARER), 'remote token must never leak in error message')
        return true
      },
    )
  }

  // Once remote recovers, RPC call succeeds cleanly on retry
  remote.setMode('healthy')
  const rpcResult = await session.call({ ns: 'demo', method: 'run', params: {} })
  assert.equal(rpcResult, 'remote-recovered-ok')
  legacy.assertUnchanged()
})

test('cancel mid-onboarding cleans staging files and leaves zero lingering daemon processes (CLI apply & GUI cancel)', async t => {
  const env = environment(t)
  const legacy = createLegacyVaultFixture(env.dir)

  // 1) Mid-apply cancel via AbortController right after install-packages spawns a fresh daemon
  const cancelStateDir = join(env.dir, 'state-cancel-mid-apply')
  t.after(async () => {
    try {
      await stopDaemon(cancelStateDir)
    } catch {
      /* already stopped */
    }
  })
  const controller = new AbortController()
  let spawnedPid = null

  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: cancelStateDir,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      hooks: {
        signal: controller.signal,
        onStepComplete: async step => {
          if (step === 'install-packages') {
            const st = await getDaemonStatus(cancelStateDir)
            if (st.running) spawnedPid = st.pid
            // Simulate leftover temp file in stateDir before cancelling
            writeFileSync(join(cancelStateDir, '.tmp-staging-test'), 'partial', { mode: 0o600 })
            controller.abort()
          }
        },
      },
    }),
    err => err?.code === 'CANCELLED' && err?.cancelled === true,
  )

  const paths = onboardingPaths(cancelStateDir)
  assert.equal(existsSync(paths.checkpointFile), false, 'cancel must clean up checkpoint file')
  assert.equal(existsSync(paths.resumeContextFile), false, 'cancel must clean up resume context file')
  assert.equal(existsSync(paths.stateFile), false, 'cancel must not leave onboarding-state.json')
  assertNoTmpStagingFiles(cancelStateDir)
  const statusAfterCancel = await getDaemonStatus(cancelStateDir)
  assert.equal(statusAfterCancel.running, false, 'cancel must stop newly-spawned daemon')
  assert.ok(spawnedPid && spawnedPid > 0, 'test must have observed a spawned daemon PID before cancel')
  assert.equal(isPidAlive(spawnedPid), false, 'spawned daemon PID must not linger after cancel')

  // 2) GUI onboarding server: upload bundle -> plan -> cancel cleans staged bundles & pending plans
  const guiStateDir = join(env.dir, 'state-gui-cancel')
  const server = await startGuiOnboardingServer({
    stateDir: guiStateDir,
    config: env.config,
    configFile: env.configFile,
    onboardingUiDir: DEFAULT_DIST_ONBOARDING_DIR,
  })
  t.after(() => server.close())

  const sessRes = await fetch(server.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + server.nonce },
  })
  const { token } = await sessRes.json()

  const importRes = await fetch(server.origin + '/api/import-bundle', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/octet-stream',
      'x-bundle-filename': 'offline-bundle.json',
    },
    body: env.bytes,
  })
  assert.equal(importRes.status, 200)
  const { stagedBundleId } = await importRes.json()

  const planRes = await fetch(server.origin + '/api/plan', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      journey: 'fresh-install',
      profile: 'knowledge',
      combination: 'cli-only',
      engines: ['unidataengine'],
      installPath: guiStateDir,
      stagedBundleId,
    }),
  })
  assert.equal(planRes.status, 200)
  const { plan } = await planRes.json()

  const cancelRes = await fetch(server.origin + '/api/cancel', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(cancelRes.status, 200)
  const cancelBody = await cancelRes.json()
  assert.equal(cancelBody.cancelled, true)
  assert.equal(cancelBody.writesPerformed, false)
  assert.equal(existsSync(guiStateDir), false, 'GUI cancel must leave zero files on disk')

  // Attempting to apply the cancelled plan must fail with PLAN_CONFLICT
  const replayRes = await fetch(server.origin + '/api/apply', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      planId: plan.planId,
      planDigest: plan.planDigest,
      confirmed: true,
      acceptedInstallPath: guiStateDir,
      acceptedPermissions: plan.requiredPermissions,
    }),
  })
  assert.equal(replayRes.status, 409)
  assert.equal((await replayRes.json()).code, 'PLAN_CONFLICT')
  legacy.assertUnchanged()
})

test('repeated startup & quickstart against the same stateDir are idempotent (single healthy instance, zero duplicate daemons, preserved data)', async t => {
  const env = environment(t)
  const legacy = createLegacyVaultFixture(env.dir)

  // 1) Repeated runNonInteractiveOnboarding against same stateDir
  const stateDir1 = join(env.dir, 'state-idempotent-onb')
  t.after(async () => {
    try {
      await stopDaemon(stateDir1)
    } catch {
      /* ignore */
    }
  })

  const run1 = await runNonInteractiveOnboarding({
    stateDir: stateDir1,
    configFile: env.configFile,
    profile: 'knowledge',
    yes: true,
  })
  assert.equal(run1.ok, true)
  assert.equal(run1.serviceOnline, true)
  const status1 = await getDaemonStatus(stateDir1)
  assert.equal(status1.running, true)
  const discovery1 = readFileSync(join(stateDir1, 'console.json'), 'utf8')

  // Plant a user file inside the managed engine data dir to verify zero corruption on repeat start
  const userDataFile = join(stateDir1, 'data', data, 'user-notes.md')
  mkdirSync(join(stateDir1, 'data', data), { recursive: true, mode: 0o700 })
  writeFileSync(userDataFile, 'keep-my-data-intact\n')
  const userDataHash = sha256File(userDataFile)

  const run2 = await runNonInteractiveOnboarding({
    stateDir: stateDir1,
    configFile: env.configFile,
    profile: 'knowledge',
    yes: true,
  })
  assert.equal(run2.ok, true)
  assert.equal(run2.reentry, true)
  assert.equal(run2.serviceOnline, true)
  const status2 = await getDaemonStatus(stateDir1)
  assert.equal(status2.running, true)
  assert.equal(status2.pid, status1.pid, 'repeated onboarding must reuse exact same daemon PID')
  assert.equal(status2.instanceId, status1.instanceId, 'repeated onboarding must reuse exact same instanceId')
  assert.equal(readFileSync(join(stateDir1, 'console.json'), 'utf8'), discovery1, 'console.json must not be rotated/corrupted')
  assert.equal(sha256File(userDataFile), userDataHash, 'existing engine data must remain byte-identical')

  await stopDaemon(stateDir1)
  assert.equal(isPidAlive(status1.pid), false, 'stopped daemon must not linger')

  // 2) Repeated CLI `quickstart --yes` against same stateDir
  const stateDir2 = join(env.dir, 'state-idempotent-cli')
  t.after(async () => {
    try {
      await stopDaemon(stateDir2)
    } catch {
      /* ignore */
    }
  })

  const cliArgs = ['--state-dir', stateDir2, 'quickstart', '--config', env.configFile, '--profile', 'knowledge', '--yes']
  const firstCli = await execFileAsync(process.execPath, [CLI_BIN, ...cliArgs], { cwd: env.dir })
  const firstJson = JSON.parse(firstCli.stdout.trim())
  assert.equal(firstJson.ok, true)
  assert.equal(firstJson.applied, true)
  assert.ok(Number.isSafeInteger(firstJson.daemon.pid) && firstJson.daemon.pid > 0)

  const secondCli = await execFileAsync(process.execPath, [CLI_BIN, ...cliArgs], { cwd: env.dir })
  const secondJson = JSON.parse(secondCli.stdout.trim())
  assert.equal(secondJson.ok, true)
  assert.equal(secondJson.applied, false)
  assert.equal(secondJson.daemon.instanceId, firstJson.daemon.instanceId)
  assert.equal(secondJson.daemon.pid, firstJson.daemon.pid)

  await stopDaemon(stateDir2)
  assert.equal(isPidAlive(firstJson.daemon.pid), false)
  legacy.assertUnchanged()
})

test('auth & log redaction: synthetic bearer tokens, launch links, and remote credentials never appear in errors, stderr, state files, or logs', async t => {
  const env = environment(t)
  const stateDir = join(env.dir, 'state-redaction')
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // 1) Unit check on sanitizeText across all credential shapes
  const rawSample = [
    `Authorization: Bearer ${SENTINEL_BEARER}`,
    `launch=http://127.0.0.1:4321/#${SENTINEL_NONCE}`,
    `remote=https://admin:${SENTINEL_REMOTE_PASS}@remote.example.invalid:8443/health?token=${SENTINEL_QUERY_TOKEN}`,
    `{"remoteToken":"${SENTINEL_BEARER}","password":"${SENTINEL_REMOTE_PASS}"}`,
    `remoteToken=${SENTINEL_BEARER} secret=${SENTINEL_QUERY_TOKEN}`,
  ].join(' | ')
  const redacted = sanitizeText(rawSample)
  for (const sentinel of [SENTINEL_BEARER, SENTINEL_NONCE, SENTINEL_REMOTE_PASS, SENTINEL_QUERY_TOKEN]) {
    assert.ok(!redacted.includes(sentinel), `sanitizeText leaked sentinel ${sentinel}: ${redacted}`)
  }

  // 2) verifyRemoteEndpoint rejects embedded URL credentials without echoing them
  await assert.rejects(
    verifyRemoteEndpoint({
      remoteId: 'cred-remote',
      endpointUrl: `http://admin:${SENTINEL_REMOTE_PASS}@127.0.0.1:19999/health?token=${SENTINEL_QUERY_TOKEN}#${SENTINEL_NONCE}`,
    }),
    err => {
      assert.equal(err.code, 'INVALID_ONBOARDING_INPUT')
      const msg = String(err.message)
      for (const sentinel of [SENTINEL_REMOTE_PASS, SENTINEL_QUERY_TOKEN, SENTINEL_NONCE]) {
        assert.ok(!msg.includes(sentinel), `verifyRemoteEndpoint leaked ${sentinel}`)
      }
      return true
    },
  )

  // 3) CLI stderr error output redacts synthetic tokens/links if passed in a failing command
  let cliStderr = ''
  let cliStdout = ''
  try {
    await execFileAsync(
      process.execPath,
      [
        CLI_BIN,
        '--state-dir',
        stateDir,
        'quickstart',
        '--wizard',
        '--non-interactive',
        '--yes',
        '--remote-id',
        'bad-remote',
        '--remote-url',
        `http://admin:${SENTINEL_REMOTE_PASS}@127.0.0.1:19999/#${SENTINEL_NONCE}`,
      ],
      { cwd: env.dir },
    )
    assert.fail('expected CLI command with credential-bearing URL to fail')
  } catch (err) {
    cliStdout = String(err.stdout ?? '')
    cliStderr = String(err.stderr ?? '')
  }
  for (const sentinel of [SENTINEL_REMOTE_PASS, SENTINEL_NONCE, SENTINEL_BEARER]) {
    assert.ok(!cliStdout.includes(sentinel), `CLI stdout leaked ${sentinel}`)
    assert.ok(!cliStderr.includes(sentinel), `CLI stderr leaked ${sentinel}`)
  }

  // 4) Full onboarding run -> verify state files, console.log, and `logs` CLI output never leak console.json secret or sentinels
  const res = await runNonInteractiveOnboarding({
    stateDir,
    configFile: env.configFile,
    profile: 'knowledge',
    yes: true,
  })
  assert.equal(res.ok, true)

  const consoleSecret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret
  const logsCli = await execFileAsync(process.execPath, [CLI_BIN, '--state-dir', stateDir, 'logs'], { cwd: env.dir })
  assert.ok(!logsCli.stdout.includes(consoleSecret), 'CLI logs output must never include console.json secret')

  const filesToInspect = [
    join(stateDir, ONBOARDING_STATE_FILENAME),
    join(stateDir, CHECKPOINT_FILENAME),
    join(stateDir, RESUME_CONTEXT_FILENAME),
    join(stateDir, 'logs', 'console.log'),
  ]
  for (const file of filesToInspect) {
    if (!existsSync(file)) continue
    const content = readFileSync(file, 'utf8')
    assert.ok(!content.includes(consoleSecret), `secret leaked in ${file}`)
    assert.doesNotMatch(content, /Bearer\s+[A-Za-z0-9._~+/-]{10,}/i, `Bearer token leaked in ${file}`)
    assert.doesNotMatch(content, /\/#[A-Za-z0-9._~-]{12,}/, `one-time launch link leaked in ${file}`)
    for (const sentinel of [SENTINEL_BEARER, SENTINEL_NONCE, SENTINEL_REMOTE_PASS, SENTINEL_QUERY_TOKEN]) {
      assert.ok(!content.includes(sentinel), `sentinel leaked in ${file}`)
    }
  }
})
