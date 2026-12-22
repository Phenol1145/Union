import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { build } from 'esbuild'
import { validateManagementStatusPayload } from '@uni/platform-contracts'
import {
  getDaemonStatus,
  requestConsole,
  restartDaemon,
  startConsole,
  startDaemon,
  stopDaemon,
} from '@uni/gateway-console'
import { ensurePrivateDir } from '../src/daemon.mjs'
import { data, environment } from './fixture.mjs'

const execFileAsync = promisify(execFile)
const bin = fileURLToPath(new URL('../bin/console.mjs', import.meta.url))

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

async function runCli(args, env = {}, cwd = tmpdir()) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...process.env, ...env },
  })
  return { stdout: stdout.trim(), stderr: stderr.trim(), json: stdout.trim() ? JSON.parse(stdout.trim()) : null }
}

test('detached gateway relinquishes its workers after losing the state lock', {timeout: 20000}, async t => {
  const { stateDir, configFile } = environment(t)
  const { pid, instanceId } = await startDaemon({stateDir, configFile})
  try {
    const run = async (...args) => (await runCli(['--state-dir', stateDir, ...args])).json
    const plan = await run('plan', 'install', data + '@1.0.0')
    await run('apply', plan.id)
    const worker = (await run('status')).engines.find(row => row.id === data)
    assert.ok(Number.isSafeInteger(worker?.pid) && worker.pid > 0 && isPidAlive(worker.pid))
    const lock = join(stateDir, 'console.lock')
    const current = JSON.parse(readFileSync(lock, 'utf8'))
    assert.equal(current.instanceId, instanceId)
    assert.equal(current.pid, pid)
    // Another instance now owns this path. Never delete the replacement lock.
    writeFileSync(lock, JSON.stringify({ ...current, instanceId: 'replacement', pid: process.pid }))
    for (let i = 0; i < 100 && isPidAlive(pid); ++i) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(isPidAlive(pid), false, 'unowned gateway still alive')
    assert.equal(isPidAlive(worker.pid), false, 'unowned worker still alive')
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).instanceId, 'replacement')
  } finally {
    if (isPidAlive(pid)) process.kill(pid, 'SIGTERM')
  }
})

test('headless mode starts with zero UI files, zero engines, exposes sanitized /health, and blocks UI/session routes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-headless-alone-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Bundle ONLY console.mjs into an empty directory without public/, ui-src/, VS Code, or engines.
  const bundleOut = join(root, 'bin', 'console.mjs')
  await build({
    entryPoints: [bin],
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    outfile: bundleOut,
    banner: {
      js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
    },
  })
  assert.deepEqual(readdirSync(root), ['bin'])

  const stateDir = join(root, 'state')
  const env = { HOME: root, TMPDIR: root, PATH: join(root, 'no-browser-bin') }
  const child = spawn(process.execPath, [bundleOut, '--state-dir', stateDir, 'serve'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exit = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
    await exit
  })

  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr += chunk
  })
  const linePromise = new Promise((resolveLine, rejectLine) => {
    let buf = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      buf += chunk
      const idx = buf.indexOf('\n')
      if (idx !== -1) resolveLine(buf.slice(0, idx))
    })
    exit.then(([code]) => rejectLine(Error(`Exited early (${code}): ${stderr}`)))
  })
  const summary = JSON.parse(await linePromise)
  assert.equal(summary.mode, 'headless')
  assert.equal(summary.uiAttached, false)
  assert.equal(summary.url, undefined)
  assert.ok(summary.instanceId)
  assert.ok(summary.origin)
  assert.ok(summary.rpcUrl)

  // Static UI routes and browser session endpoint MUST be disabled (404).
  for (const path of ['/', '/app.js', '/style.css']) {
    const res = await fetch(summary.origin + path)
    assert.equal(res.status, 404, `expected 404 for ${path}`)
  }
  const sessionRes = await fetch(summary.origin + '/session', {
    method: 'POST',
    headers: { authorization: 'Bearer fake' },
  })
  assert.equal(sessionRes.status, 404)

  // Loopback Host & Origin enforcement on GET /health.
  const badOrigin = await fetch(summary.origin + '/health', {
    headers: { Origin: 'https://evil.invalid' },
  })
  assert.equal(badOrigin.status, 403)

  // GET /health returns sanitized validateManagementStatusPayload-aligned JSON with zero secrets.
  const healthRes = await fetch(summary.origin + '/health')
  assert.equal(healthRes.status, 200)
  const health = await healthRes.json()
  const validated = validateManagementStatusPayload(health)
  assert.equal(validated.mode, 'headless')
  assert.equal(validated.uiAttached, false)
  assert.equal(validated.status, 'ready')
  assert.deepEqual(validated.engines, [])
  const secret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret
  assert.ok(!JSON.stringify(health).includes(secret))

  // CLI `link` refuses in headless mode, and `--open` without `--with-ui` fails non-zero.
  await assert.rejects(runCli(['--state-dir', stateDir, 'link'], env, root))
  await assert.rejects(runCli(['--state-dir', join(root, 'state2'), 'serve', '--open'], env, root))

  // Opting into --with-ui when UI assets do not exist fails cleanly.
  await assert.rejects(
    startConsole({ stateDir: join(root, 'state-missing-ui'), withUi: true, uiDir: join(root, 'missing-ui') }),
    { code: 'UI_ASSETS_MISSING' },
  )
})

test('channel isolation enforces #104 validateChannelIsolation between business-rpc and management-api', async t => {
  const { stateDir, config } = environment(t)

  // 1) Headless mode rejects business tokens on /manage and rejects management secrets on /rpc.
  const headless = await startConsole({ stateDir, config })
  t.after(() => headless.close())
  assert.equal(headless.mode, 'headless')
  assert.equal(headless.uiAttached, false)
  assert.equal(headless.url, undefined)

  const client = headless.connect({ userId: 'u1', workspaceId: 'w1', entry: 'workflow' })
  const discovery = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8'))

  const bizOnManage = await fetch(headless.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + client.token, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'status', args: [] }),
  })
  assert.equal(bizOnManage.status, 403)
  assert.equal((await bizOnManage.json()).error, 'FORBIDDEN')

  const bizOnImport = await fetch(headless.origin + '/import', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + client.token, 'content-type': 'application/octet-stream' },
    body: Buffer.from('{}'),
  })
  assert.equal(bizOnImport.status, 403)
  assert.equal((await bizOnImport.json()).error, 'FORBIDDEN')

  const mgmtOnRpc = await fetch(headless.rpcUrl + '/rpc', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: discovery.secret } }),
  })
  assert.equal(mgmtOnRpc.status, 401)

  const mgmtActionOnRpc = await fetch(headless.rpcUrl + '/rpc', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + client.token, 'content-type': 'application/json' },
    body: JSON.stringify({ ns: 'management', method: 'status', params: {}, auth: { token: client.token } }),
  })
  const mgmtActionBody = await mgmtActionOnRpc.json()
  assert.equal(mgmtActionBody.ok, false)

  // Version negotiation and instanceId checks on structured ManagementRequest.
  const badVer = await fetch(headless.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 99,
      instanceId: headless.instanceId,
      action: 'status.read',
      callerSurface: 'cli',
    }),
  })
  assert.equal(badVer.status, 400)
  const badVerJson = await badVer.json()
  assert.equal(badVerJson.error, 'UNSUPPORTED_API_VERSION')
  assert.deepEqual(badVerJson.supportedVersions, [1])

  const wrongInstance = await fetch(headless.origin + '/manage', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + discovery.secret, 'content-type': 'application/json' },
    body: JSON.stringify({
      apiVersion: 1,
      instanceId: 'wrong_instance',
      action: 'status.read',
      callerSurface: 'cli',
    }),
  })
  assert.equal(wrongInstance.status, 409)
  assert.equal((await wrongInstance.json()).error, 'INSTANCE_MISMATCH')
  await headless.close()

  // 2) With-UI mode isolates browser-ui tokens from local-cli-only management actions.
  const withUi = await startConsole({ stateDir, config, withUi: true })
  t.after(() => withUi.close())
  assert.equal(withUi.mode, 'with-ui')
  assert.equal(withUi.uiAttached, true)
  const { hash } = new URL(withUi.url)
  const sessionRes = await fetch(withUi.origin + '/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + hash.slice(1) },
  })
  assert.equal(sessionRes.status, 200)
  const { token: browserToken } = await sessionRes.json()

  for (const forbiddenAction of ['service.start', 'service.stop', 'grants.issue', 'trace.query', 'client.issue', 'ui.install']) {
    const res = await fetch(withUi.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + browserToken, 'content-type': 'application/json' },
      body: JSON.stringify({ action: forbiddenAction, args: [] }),
    })
    assert.equal(res.status, 403, `expected 403 for browser calling ${forbiddenAction}`)
    assert.equal((await res.json()).error, 'LOCAL_CLI_ONLY')
  }

  // Browser session MUST NOT invoke ui-install / ui-remove planning via plan / plan.preview
  for (const uiPlanReq of [
    { action: 'plan', args: ['ui-install'] },
    { action: 'plan.preview', args: ['ui-install'] },
    { action: 'plan', args: ['ui-remove'] },
    { action: 'plan.preview', args: ['ui', 'install'] },
    { action: 'plan.preview', args: ['ui', 'remove'] },
    { apiVersion: 1, instanceId: withUi.instanceId, callerSurface: 'browser-ui', action: 'plan.preview', params: { target: 'ui', mode: 'install' } },
  ]) {
    const res = await fetch(withUi.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + browserToken, 'content-type': 'application/json' },
      body: JSON.stringify(uiPlanReq),
    })
    assert.equal(res.status, 403, `expected 403 for browser UI plan ${JSON.stringify(uiPlanReq)}`)
    assert.equal((await res.json()).error, 'LOCAL_CLI_ONLY')
  }
  const pendingCheck = await requestConsole(stateDir, 'plan.pending', [])
  assert.equal(pendingCheck.pending, false)
})

test('detached background daemon survives parent shell exit, supports start/status/restart/stop and preserves engine autoStart/probe', async t => {
  const { stateDir, dir, configFile } = environment(t)
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* already stopped */
    }
  })

  // Launch via an intermediate child shell that exits immediately, proving terminal-exit survival.
  const launcher = spawn(
    process.execPath,
    [
      '-e',
      `import { execFileSync } from 'node:child_process';` +
        `const out = execFileSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(bin)}, '--state-dir', ${JSON.stringify(stateDir)}, 'start', '--config', ${JSON.stringify(configFile)}], { encoding: 'utf8' });` +
        `process.stdout.write(out);`,
    ],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let launcherOut = ''
  let launcherErr = ''
  launcher.stdout.on('data', c => {
    launcherOut += c
  })
  launcher.stderr.on('data', c => {
    launcherErr += c
  })
  const [launcherCode] = await once(launcher, 'exit')
  assert.equal(launcherCode, 0, launcherErr)

  const started = JSON.parse(launcherOut.trim())
  assert.equal(started.daemon, true)
  assert.equal(started.mode, 'headless')
  assert.equal(started.uiAttached, false)
  assert.ok(isPidAlive(started.pid))

  // Verify discovery/pid/log permissions and zero secret leakage in daemon logs.
  assert.equal(statSync(join(stateDir, 'console.json')).mode & 0o077, 0)
  assert.equal(statSync(join(stateDir, 'console.pid')).mode & 0o077, 0)
  assert.equal(statSync(join(stateDir, 'console.lock')).mode & 0o077, 0)
  const secret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret
  const logText = readFileSync(started.logFile, 'utf8')
  assert.ok(!logText.includes(secret))

  // Install & autoStart engine via CLI on the detached daemon, then probe capabilities.
  const plan = (await runCli(['--state-dir', stateDir, 'plan', 'install', data + '@1.0.0'], {}, dir)).json
  await runCli(['--state-dir', stateDir, 'apply', plan.id], {}, dir)
  const probed = (await runCli(['--state-dir', stateDir, 'probe', data], {}, dir)).json
  assert.equal(probed.status, 'ready')
  assert.equal(probed.capabilities.library.available, true)

  // Restart daemon: old PID exits, new PID takes over, autoStart engine comes back ready.
  const restarted = (await runCli(['--state-dir', stateDir, 'restart'], {}, dir)).json
  assert.equal(restarted.daemon, true)
  assert.equal(restarted.restarted, true)
  assert.notEqual(restarted.pid, started.pid)
  assert.equal(isPidAlive(started.pid), false)
  assert.equal(isPidAlive(restarted.pid), true)

  const statusAfterRestart = (await runCli(['--state-dir', stateDir, 'status'], {}, dir)).json
  assert.equal(statusAfterRestart.running, true)
  assert.equal(statusAfterRestart.engines[0].status, 'ready')

  // Stop daemon: PID exits, lock/pid/discovery files cleaned, data dir preserved, repeat stop fails non-zero.
  const stopped = (await runCli(['--state-dir', stateDir, 'stop'], {}, dir)).json
  assert.equal(stopped.stopped, true)
  assert.equal(isPidAlive(restarted.pid), false)
  assert.equal(existsSync(join(stateDir, 'console.json')), false)
  assert.equal(existsSync(join(stateDir, 'console.pid')), false)
  assert.equal(existsSync(join(stateDir, 'console.lock')), false)
  assert.equal(existsSync(join(stateDir, 'data', data)), true)

  const stoppedStatus = (await runCli(['--state-dir', stateDir, 'status'], {}, dir)).json
  assert.equal(stoppedStatus.running, false)
  assert.equal(stoppedStatus.status, 'stopped')
  await assert.rejects(runCli(['--state-dir', stateDir, 'stop'], {}, dir))
})

test('single-instance lock rejects duplicate/concurrent starts, isolates multiple roots, and cleans only stale records on crash or port conflict', async t => {
  const envA = environment(t)
  const envB = environment(t)
  t.after(async () => {
    for (const dir of [envA.stateDir, envB.stateDir]) {
      try {
        await stopDaemon(dir)
      } catch {
        /* ignore */
      }
    }
  })

  // Concurrent start race on stateDirA: only one succeeds, second gets ALREADY_RUNNING.
  const results = await Promise.allSettled([
    startConsole({ stateDir: envA.stateDir, config: envA.config }),
    startConsole({ stateDir: envA.stateDir, config: envA.config }),
  ])
  const fulfilled = results.filter(r => r.status === 'fulfilled')
  const rejected = results.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason.code, 'ALREADY_RUNNING')
  await fulfilled[0].value.close()

  // Start detached daemon A and daemon B concurrently on isolated state roots.
  const daemonA = await startDaemon({ stateDir: envA.stateDir, configFile: envA.configFile })
  const daemonB = await startDaemon({ stateDir: envB.stateDir, configFile: envB.configFile })
  assert.notEqual(daemonA.pid, daemonB.pid)
  assert.notEqual(daemonA.origin, daemonB.origin)

  // Duplicate start on stateDirA fails without disrupting daemonA.
  await assert.rejects(startDaemon({ stateDir: envA.stateDir, configFile: envA.configFile }), {
    code: 'ALREADY_RUNNING',
  })
  assert.equal((await getDaemonStatus(envA.stateDir)).pid, daemonA.pid)

  // Seed synthetic task data under stateDirA/data/ and crash daemonA with SIGKILL.
  const taskDir = join(envA.stateDir, 'data', data)
  mkdirSync(taskDir, { recursive: true })
  const taskFile = join(taskDir, 'task-receipt.json')
  writeFileSync(taskFile, JSON.stringify({ taskId: 'keep-me' }))

  process.kill(daemonA.pid, 'SIGKILL')
  for (let i = 0; i < 50 && isPidAlive(daemonA.pid); i++) {
    await new Promise(r => setTimeout(r, 20))
  }
  assert.equal(isPidAlive(daemonA.pid), false)
  assert.equal(existsSync(join(envA.stateDir, 'console.lock')), true)
  assert.equal(existsSync(join(envA.stateDir, 'console.json')), true)

  // Checking status on crashed stateDirA cleans only stale files, preserves task data, and leaves daemonB intact.
  const afterCrash = await getDaemonStatus(envA.stateDir)
  assert.equal(afterCrash.running, false)
  assert.equal(afterCrash.staleCleaned, true)
  assert.equal(existsSync(join(envA.stateDir, 'console.lock')), false)
  assert.equal(existsSync(join(envA.stateDir, 'console.json')), false)
  assert.equal(readFileSync(taskFile, 'utf8'), JSON.stringify({ taskId: 'keep-me' }))
  assert.equal((await getDaemonStatus(envB.stateDir)).running, true)

  // Inject expired discovery record with dead PID + dead instance pointer, verify recovery start succeeds.
  const deadPid = 999999
  mkdirSync(join(envA.stateDir, 'instances'), { recursive: true, mode: 0o700 })
  writeFileSync(join(envA.stateDir, 'instances', `${deadPid}.json`), JSON.stringify({ pid: deadPid }), { mode: 0o600 })
  writeFileSync(
    join(envA.stateDir, 'console.json'),
    JSON.stringify({ pid: deadPid, instanceId: 'stale', origin: 'http://127.0.0.1:59998', secret: 'a'.repeat(43) }),
    { mode: 0o600 },
  )
  const recovered = await restartDaemon({ stateDir: envA.stateDir, configFile: envA.configFile })
  assert.equal(recovered.daemon, true)
  assert.equal(existsSync(join(envA.stateDir, 'instances', `${deadPid}.json`)), false)
  assert.equal(readFileSync(taskFile, 'utf8'), JSON.stringify({ taskId: 'keep-me' }))
  await stopDaemon(envA.stateDir)

  // Port conflict (EADDRINUSE): fails cleanly, releases own lock, preserves task data and daemonB.
  const blocker = createServer()
  await new Promise(resolveListen => blocker.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => blocker.close(resolveClose)))
  const occupiedPort = blocker.address().port

  await assert.rejects(startConsole({ stateDir: envA.stateDir, config: envA.config, port: occupiedPort }), {
    code: 'EADDRINUSE',
  })
  assert.equal(existsSync(join(envA.stateDir, 'console.lock')), false)
  assert.equal(existsSync(join(envA.stateDir, 'console.json')), false)
  assert.equal(readFileSync(taskFile, 'utf8'), JSON.stringify({ taskId: 'keep-me' }))
  assert.equal((await getDaemonStatus(envB.stateDir)).running, true)

  // After port conflict cleanup, starting on ephemeral port 0 succeeds cleanly.
  const cleanStart = await startConsole({ stateDir: envA.stateDir, config: envA.config, port: 0 })
  await cleanStart.close()
  assert.equal(readFileSync(taskFile, 'utf8'), JSON.stringify({ taskId: 'keep-me' }))
  await stopDaemon(envB.stateDir)

  // Unsafe permissions on console.json are rejected without deleting anything.
  const openStart = await startConsole({ stateDir: envA.stateDir, config: envA.config })
  chmodSync(join(envA.stateDir, 'console.json'), 0o644)
  await assert.rejects(requestConsole(envA.stateDir, 'status', []), { code: 'UNSAFE_STATE' })
  chmodSync(join(envA.stateDir, 'console.json'), 0o600)
  await openStart.close()

  // Pre-existing 0o755 stateDir is rejected with UNSAFE_STATE by ensurePrivateDir and startConsole.
  if (process.platform !== 'win32') {
    const wideDir = join(envA.dir, 'precreated-0755-state')
    mkdirSync(wideDir, { mode: 0o755 })
    chmodSync(wideDir, 0o755)
    assert.throws(() => ensurePrivateDir(wideDir), { code: 'UNSAFE_STATE' })
    await assert.rejects(startConsole({ stateDir: wideDir, config: envA.config }), { code: 'UNSAFE_STATE' })
  }
})
