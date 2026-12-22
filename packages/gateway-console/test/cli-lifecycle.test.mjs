import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { build } from 'esbuild'
import {
  RESERVED_DATA_ENGINE_COMMANDS,
  assertNoCliNameConflict,
} from '@uni/platform-contracts'
import { createGateway, serveGateway } from '@uni/unigateway'
import { stopDaemon } from '@uni/gateway-console'
import { data, deployment, environment, flow } from './fixture.mjs'

const execFileAsync = promisify(execFile)
const bin = fileURLToPath(new URL('../bin/console.mjs', import.meta.url))
const pkgJsonPath = fileURLToPath(new URL('../package.json', import.meta.url))

async function runCli(args, { cwd = tmpdir(), env = {}, stdin, entrypoint = bin } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [entrypoint, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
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
      let json = null
      let errorJson = null
      try {
        if (stdout.trim()) json = JSON.parse(stdout.trim())
      } catch {
        /* non-JSON text output */
      }
      try {
        if (stderr.trim()) {
          const lines = stderr.trim().split('\n')
          errorJson = JSON.parse(lines[lines.length - 1])
        }
      } catch {
        /* non-JSON diagnostic */
      }
      resolveRun({ code, stdout: stdout.trim(), stderr: stderr.trim(), json, errorJson })
    })
    if (stdin !== undefined) {
      child.stdin.end(stdin)
    } else {
      child.stdin.end()
    }
  })
}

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
    bundle: Buffer.from(JSON.stringify({ catalog: { publisher: 'test', payload, signature }, files: { [sha256]: bytes.toString('base64') } })),
    catalogEnvelope: { publisher: 'test', payload, signature },
  }
}

test('CLI help, version, unknown command handling, and #104 reserved command guard', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-cli-meta-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Package bin manifest passes #104 reserved command name check.
  const consolePkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
  assertNoCliNameConflict(consolePkg.bin)

  // Help & version in text and --json modes.
  const helpText = await runCli(['help'], { cwd: dir })
  assert.equal(helpText.code, 0)
  assert.match(helpText.stdout, /unigateway-console/)
  assert.match(helpText.stdout, /quickstart/)

  const helpJson = await runCli(['help', '--json'], { cwd: dir })
  assert.equal(helpJson.code, 0)
  assert.equal(helpJson.json.managementApiVersion, 1)
  assert.deepEqual(helpJson.json.reservedDataEngineCommands, [...RESERVED_DATA_ENGINE_COMMANDS])
  assert.ok(helpJson.json.commands.quickstart)
  assert.ok(helpJson.json.exitCodes.PLAN_ERROR)

  const helpSub = await runCli(['help', 'upgrade', '--json'], { cwd: dir })
  assert.equal(helpSub.code, 0)
  assert.equal(helpSub.json.command, 'upgrade')

  const helpUnknown = await runCli(['help', 'not-a-cmd', '--json'], { cwd: dir })
  assert.equal(helpUnknown.code, 2)
  assert.equal(helpUnknown.errorJson.error, 'UNKNOWN_COMMAND')

  const verText = await runCli(['--version'], { cwd: dir })
  assert.equal(verText.code, 0)
  assert.match(verText.stdout, /unigateway/)

  const verJson = await runCli(['version', '--json'], { cwd: dir })
  assert.equal(verJson.code, 0)
  assert.equal(verJson.json.name, 'unigateway')
  assert.equal(verJson.json.managementApiVersion, 1)
  assert.deepEqual(verJson.json.reservedDataEngineCommands, [...RESERVED_DATA_ENGINE_COMMANDS])

  // Negative CLI syntax / unknown command / invalid port fail deterministically with exit code 2.
  const unknownCmd = await runCli(['frobnicate'], { cwd: dir })
  assert.equal(unknownCmd.code, 2)
  assert.equal(unknownCmd.errorJson.error, 'UNKNOWN_COMMAND')

  const badFlag = await runCli(['status', '--bogus-flag'], { cwd: dir })
  assert.equal(badFlag.code, 2)
  assert.equal(badFlag.errorJson.error, 'INVALID_REQUEST')

  const badPort = await runCli(['serve', '--port', 'not-a-number'], { cwd: dir })
  assert.equal(badPort.code, 2)
  assert.equal(badPort.errorJson.error, 'INVALID_REQUEST')

  // Invoking console.mjs via a reserved UniDataEngine command symlink fails with CONFLICT (exit 4).
  for (const reserved of ['uni', 'UE']) {
    const aliasPath = join(dir, reserved)
    symlinkSync(bin, aliasPath)
    const res = await runCli(['--version'], { cwd: dir, entrypoint: aliasPath })
    assert.equal(res.code, 4, `expected exit 4 when invoked as ${reserved}`)
    assert.equal(res.errorJson.error, 'CONFLICT')
  }
})

test('quickstart, offline import, online refresh, upgrade, expired/replayed/cancelled plans, repair, rollback, and remove', async t => {
  const env = environment(t)
  const { dir, stateDir, configFile, config } = env
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // Start from config WITHOUT pre-loaded offline bundle so we exercise quickstart + import + refresh explicitly.
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const v1 = makeSignedArtifact({
    id: data,
    version: '1.0.0',
    privateKey,
    codeBody:
      'export function createPlugins({approved,options}){if(!options.dataRoot)throw Error("missing");' +
      'return approved.map(m=>({manifest:m,setup:()=>()=>"1.0.0"}))}\n' +
      'export function probe(){return {library:true,lean:false}}',
  })
  const v2 = makeSignedArtifact({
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

  const v1BundlePath = join(dir, 'v1-bundle.json')
  writeFileSync(v1BundlePath, v1.bundle)

  // Local loopback HTTP release server for `refresh` + `upgrade` to v2.0.0.
  let serveBadCatalog = false
  const repoServer = createServer((req, res) => {
    if (serveBadCatalog) {
      res.writeHead(500)
      res.end('unavailable')
      return
    }
    if (req.url === '/catalog.json') {
      const payload = JSON.stringify({ version: 1, packages: [v1.pkg, v2.pkg, flowV1.pkg] })
      const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ publisher: 'test', payload, signature }))
      return
    }
    if (req.url === `/files/${v1.sha256}`) {
      res.writeHead(200, { 'content-length': String(v1.bytes.length) })
      res.end(v1.bytes)
      return
    }
    if (req.url === `/files/${v2.sha256}`) {
      res.writeHead(200, { 'content-length': String(v2.bytes.length) })
      res.end(v2.bytes)
      return
    }
    if (req.url === `/files/${flowV1.sha256}`) {
      res.writeHead(200, { 'content-length': String(flowV1.bytes.length) })
      res.end(flowV1.bytes)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolveListen => repoServer.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => repoServer.close(resolveClose)))
  const sourceUrl = `http://127.0.0.1:${repoServer.address().port}`

  const dataDep = deployment(data)
  dataDep.optionalCapabilities = ['lean']
  dataDep.capabilityMap = { 'edit.v1': ['library', 'lean'] }
  const customConfigPath = join(dir, 'custom-config.json')
  writeFileSync(
    customConfigPath,
    JSON.stringify({
      keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
      source: sourceUrl,
      engines: [dataDep, deployment(flow)],
    }),
  )

  const cli = (args, opts = {}) => runCli(['--state-dir', stateDir, ...args], { cwd: dir, ...opts })

  // 1) Non-interactive quickstart without --yes MUST NOT hang and MUST exit 6 without starting daemon.
  const qNoYes = await cli(['quickstart', '--config', customConfigPath, '--profile', 'knowledge', '--json'])
  assert.equal(qNoYes.code, 6)
  assert.equal(qNoYes.errorJson.error, 'CONFIRMATION_REQUIRED')
  assert.equal((await cli(['status'])).json.running, false)

  // 2) User cancel (`--no`) exits 6 without mutating.
  const qCancel = await cli(['quickstart', '--config', customConfigPath, '--profile', 'knowledge', '--no', '--json'])
  assert.equal(qCancel.code, 6)
  assert.equal(qCancel.errorJson.error, 'CANCELLED')
  assert.equal((await cli(['status'])).json.running, false)

  // 3) Dry-run previews without starting daemon or applying changes.
  const qDry = await cli(['quickstart', '--config', customConfigPath, '--profile', 'knowledge', '--dry-run', '--json'])
  assert.equal(qDry.code, 0)
  assert.equal(qDry.json.dryRun, true)
  assert.equal(qDry.json.applied, false)
  assert.equal((await cli(['status'])).json.running, false)

  // 4) Quickstart with offline bundle + --yes starts headless daemon, imports bundle, installs & probes v1.0.0.
  const qOk = await cli([
    'quickstart',
    '--config',
    customConfigPath,
    '--bundle',
    v1BundlePath,
    '--profile',
    'knowledge',
    '--yes',
    '--json',
  ])
  assert.equal(qOk.code, 0, qOk.stderr)
  assert.equal(qOk.json.ok, true)
  assert.equal(qOk.json.applied, true)
  assert.equal(qOk.json.daemon.mode, 'headless')
  assert.equal(qOk.json.status.installed[0].version, '1.0.0')

  // 5) Distinguish serviceOnline vs engine degraded (missing optional `lean`) vs uniflowengine not-installed.
  // Also verify rollback when no previous slot exists fails cleanly with NO_PREVIOUS (exit 9).
  const noPrev = await cli(['rollback', data, '--yes'])
  assert.equal(noPrev.code, 9)
  assert.equal(noPrev.errorJson.error, 'NO_PREVIOUS')

  const probeAllDegraded = await cli(['probe'])
  assert.equal(probeAllDegraded.code, 0)
  assert.equal(probeAllDegraded.json.serviceOnline, true)
  assert.equal(probeAllDegraded.json.enginesReady, false)
  assert.equal(probeAllDegraded.json.requiredCapabilitiesMissing.length, 0)
  assert.ok(
    probeAllDegraded.json.optionalCapabilitiesMissing.some(
      item => item.target === data && item.capability === 'lean' && item.required === false,
    ),
  )

  const probeStrict = await cli(['probe', data, '--strict'])
  assert.equal(probeStrict.code, 12)
  assert.equal(probeStrict.json.status, 'degraded')
  assert.equal(probeStrict.json.capabilities.library.available, true)
  assert.equal(probeStrict.json.capabilities.lean.available, false)

  // 6) Refresh from loopback release source (fails cleanly on HTTP 500, succeeds when healthy).
  serveBadCatalog = true
  const refreshFail = await cli(['refresh'])
  assert.equal(refreshFail.code, 12)
  assert.equal(refreshFail.errorJson.error, 'SOURCE_FAILED')
  assert.equal((await cli(['status'])).json.installed[0].version, '1.0.0')

  serveBadCatalog = false
  const refreshOk = await cli(['refresh'])
  assert.equal(refreshOk.code, 0)
  assert.ok(refreshOk.json.catalog.some(p => p.id === data && p.version === '2.0.0'))

  const pkgsRes = await cli(['packages'])
  assert.equal(pkgsRes.code, 0)
  assert.equal(pkgsRes.json.installed[0].version, '1.0.0')

  const capsRes = await cli(['capabilities'])
  assert.equal(capsRes.code, 0)
  assert.equal(capsRes.json.apiVersion, 1)

  const enginesRes = await cli(['engines'])
  assert.equal(enginesRes.code, 0)
  assert.equal(enginesRes.json.length, 2)

  // 7) Upgrade negative checks (no --yes, --cancel, --dry-run) make zero changes; --yes upgrades to 2.0.0.
  assert.equal((await cli(['upgrade', data])).code, 6)
  assert.equal((await cli(['upgrade', data, '--cancel'])).code, 6)
  const upDry = await cli(['upgrade', data, '--dry-run'])
  assert.equal(upDry.code, 0)
  assert.equal(upDry.json.applied, false)
  assert.equal((await cli(['status'])).json.installed[0].version, '1.0.0')

  const upOk = await cli(['upgrade', data, '--yes'])
  assert.equal(upOk.code, 0, upOk.stderr)
  assert.equal(upOk.json.applied, true)
  assert.equal((await cli(['status'])).json.installed[0].version, '2.0.0')

  // Now lean=true on v2.0.0 -> `probe unidataengine --strict` passes!
  const probeStrictOk = await cli(['probe', data, '--strict'])
  assert.equal(probeStrictOk.code, 0)
  assert.equal(probeStrictOk.json.status, 'ready')

  // 8) Plan expiry (`--ttl-ms 0`), wrong plan ID, digest mismatch, and replay prevention.
  const expiredPlan = await cli(['plan', 'rollback', data, '--ttl-ms', '0'])
  assert.equal(expiredPlan.code, 0)
  assert.ok(expiredPlan.json.planDigest)
  const applyExpired = await cli(['apply', expiredPlan.json.id])
  assert.equal(applyExpired.code, 7)
  assert.equal(applyExpired.errorJson.error, 'PLAN_EXPIRED')
  assert.equal((await cli(['status'])).json.installed[0].version, '2.0.0')

  const wrongIdApply = await cli(['apply', 'nonexistent-plan-id'])
  assert.equal(wrongIdApply.code, 6)
  assert.equal(wrongIdApply.errorJson.error, 'CONFIRMATION_REQUIRED')

  const validRollbackPlan = await cli(['plan', 'rollback', data])
  assert.equal(validRollbackPlan.code, 0)
  const badDigestApply = await cli(['apply', validRollbackPlan.json.id, '--plan-digest', '0'.repeat(64)])
  assert.equal(badDigestApply.code, 7)
  assert.equal(badDigestApply.errorJson.error, 'PLAN_CONFLICT')

  const cancelApply = await cli(['apply', validRollbackPlan.json.id, '--cancel'])
  assert.equal(cancelApply.code, 6)
  assert.equal(cancelApply.errorJson.error, 'CANCELLED')

  const rollbackApplied = await cli(['apply', validRollbackPlan.json.id])
  assert.equal(rollbackApplied.code, 0)
  assert.equal((await cli(['status'])).json.installed[0].version, '1.0.0')

  // Replay same plan ID MUST fail deterministically without re-applying.
  const replayApply = await cli(['apply', validRollbackPlan.json.id])
  assert.equal(replayApply.code, 7)
  assert.equal(replayApply.errorJson.error, 'PLAN_CONFLICT')

  // 9) Tamper installed entry, detect DIGEST_MISMATCH on restart, and recover via `repair`.
  // Re-import v1 bundle first so `repair` has signed source for v1.0.0, then tamper file.
  assert.equal((await cli(['import', v1BundlePath])).code, 0)
  const objectsDir = join(stateDir, 'packages', 'objects')
  for (const slot of readdirSync(objectsDir)) {
    const entry = join(objectsDir, slot, 'bin', 'entry.mjs')
    if (existsSync(entry) && readFileSync(entry, 'utf8').includes('1.0.0')) {
      writeFileSync(entry, 'throw Error("tampered")')
    }
  }
  assert.equal((await cli(['restart'])).code, 0)
  const afterTamper = (await cli(['status'])).json
  assert.equal(afterTamper.engines[0].lastError, 'DIGEST_MISMATCH')
  assert.equal(afterTamper.engines[0].alive, false)

  const repaired = await cli(['repair', data, '--yes'])
  assert.equal(repaired.code, 0, repaired.stderr)
  const afterRepairEngine = (await cli(['status'])).json.engines[0]
  assert.equal(afterRepairEngine.alive, true)
  assert.equal(afterRepairEngine.status, 'degraded')
  assert.equal(afterRepairEngine.lastError, undefined)
  assert.equal(afterRepairEngine.capabilities.library.available, true)

  // Single-engine stop / start / restart lifecycle without stopping daemon.
  const engStop = await cli(['stop', data])
  assert.equal(engStop.code, 0)
  assert.equal(engStop.json.forced, false)
  assert.equal((await cli(['status'])).json.engines[0].status, 'stopped')

  const engStart = await cli(['start', data])
  assert.equal(engStart.code, 0)
  assert.equal(engStart.json.alive, true)

  const engRestart = await cli(['restart', data])
  assert.equal(engRestart.code, 0)
  assert.equal(engRestart.json.alive, true)

  // 10) Remove package without `--yes` fails safely; with `--yes` removes package & preserves data dir.
  assert.equal((await cli(['remove', data])).code, 6)
  assert.equal((await cli(['status'])).json.installed.length, 1)

  const removed = await cli(['remove', data, '--yes'])
  assert.equal(removed.code, 0)
  assert.equal((await cli(['status'])).json.installed.length, 0)
  assert.equal(existsSync(join(stateDir, 'data', data)), true)

  // Negative import test: corrupted bundle rejected with exit 10.
  const badBundle = join(dir, 'bad-bundle.json')
  writeFileSync(badBundle, '{"not":"valid"}')
  const badImport = await cli(['import', badBundle])
  assert.equal(badImport.code, 10)
  assert.equal(badImport.errorJson.error, 'INVALID_RELEASE')
})

test('remote connect/disconnect, grant/revoke, 0600 client files without silent overwrite, logs redaction, and trace', async t => {
  const { dir, stateDir, configFile, config } = environment(t)
  const remoteCaller = { userId: 'remote-ada', workspaceId: 'ws-remote', taskId: 'task-42', entry: 'workflow' }
  const { approved } = deployment(flow)
  const remoteGw = createGateway({ approved })
  const remoteGrant = {
    id: 'remote-run',
    operationId: 'run.v1',
    permissions: ['read'],
    userId: remoteCaller.userId,
    workspaceId: remoteCaller.workspaceId,
    taskId: remoteCaller.taskId,
  }
  remoteGw.grant(remoteGrant)
  remoteGw.register(approved[0], () => 'remote-ok')
  const remoteServer = await serveGateway({ gateway: remoteGw, port: 0 })
  t.after(async () => {
    await remoteServer.close()
    remoteGw.close()
  })
  const remoteToken = remoteServer.connect(remoteCaller).token

  const fullConfigFile = join(dir, 'full-config.json')
  writeFileSync(
    fullConfigFile,
    JSON.stringify({
      ...config,
      remote: [{ id: 'lab-remote', url: remoteServer.url, token: remoteToken, caller: remoteCaller, approved }],
    }),
  )
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  const cli = (args, opts = {}) => runCli(['--state-dir', stateDir, ...args], { cwd: dir, ...opts })

  assert.equal((await cli(['start', '--config', fullConfigFile])).code, 0)
  const plan = (await cli(['plan', 'install', data + '@1.0.0'])).json
  assert.equal((await cli(['apply', plan.id])).code, 0)

  // Connect & disconnect remote.
  assert.equal((await cli(['connect', 'unknown-remote'])).code, 2)
  const conn = await cli(['connect', 'lab-remote'])
  assert.equal(conn.code, 0)
  assert.equal(conn.json.connected, true)

  // Routes include local and remote operations.
  const routesRes = await cli(['routes'])
  assert.equal(routesRes.code, 0)
  assert.ok(routesRes.json.routes.some(r => r.id === 'edit.v1'))
  assert.ok(routesRes.json.routes.some(r => r.id === 'run.v1'))

  // Grant with JSON & flags; reject local-admin escalation (exit 5).
  const badGrant = await cli([
    'grant',
    JSON.stringify({ id: 'bad', operationId: 'edit.v1', permissions: ['local-admin'], ...remoteCaller }),
  ])
  assert.equal(badGrant.code, 5)
  assert.equal(badGrant.errorJson.error, 'FORBIDDEN')

  assert.equal(
    (await cli([
      'grant',
      '--id',
      'g-edit',
      '--operation',
      'edit.v1',
      '--permissions',
      'read',
      '--user',
      remoteCaller.userId,
      '--workspace',
      remoteCaller.workspaceId,
      '--task',
      remoteCaller.taskId,
    ])).code,
    0,
  )
  assert.equal((await cli(['grant', JSON.stringify(remoteGrant)])).code, 0)

  const grantsList = await cli(['grants'])
  assert.equal(grantsList.code, 0)
  assert.equal(grantsList.json.length, 2)

  // Client credential file: requires --output, 0600 mode, refuses silent overwrite without --force, allows --force.
  const missingOut = await cli(['client', JSON.stringify(remoteCaller)])
  assert.equal(missingOut.code, 2)

  const credFile = join(dir, 'client-cred.json')
  const issued1 = await cli(['client', JSON.stringify(remoteCaller), '--output', credFile])
  assert.equal(issued1.code, 0)
  assert.equal(statSync(credFile).mode & 0o077, 0)
  const cred1 = JSON.parse(readFileSync(credFile, 'utf8'))
  assert.ok(cred1.token && !issued1.stdout.includes(cred1.token))

  // Refuses silent overwrite and preserves original credential content!
  const noOverwrite = await cli(['client', JSON.stringify(remoteCaller), '--output', credFile])
  assert.equal(noOverwrite.code, 11)
  assert.equal(noOverwrite.errorJson.error, 'FILE_EXISTS')
  assert.equal(readFileSync(credFile, 'utf8'), JSON.stringify(cred1))

  // Symlink target rejected with UNSAFE_STATE (exit 10).
  const symlinkCred = join(dir, 'symlink-cred.json')
  symlinkSync(credFile, symlinkCred)
  const symRes = await cli(['client', JSON.stringify(remoteCaller), '--output', symlinkCred, '--force'])
  assert.equal(symRes.code, 10)
  assert.equal(symRes.errorJson.error, 'UNSAFE_STATE')

  // Explicit --force overwrites atomically while maintaining 0600 permissions.
  const issued2 = await cli(['client', JSON.stringify(remoteCaller), '--output', credFile, '--force'])
  assert.equal(issued2.code, 0)
  assert.equal(statSync(credFile).mode & 0o077, 0)
  const cred2 = JSON.parse(readFileSync(credFile, 'utf8'))
  assert.notEqual(cred2.token, cred1.token)

  // Perform a real business RPC call to populate trace, then test revoke & disconnect.
  const rpcOk = await fetch(cred2.url + '/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cred2.token },
    body: JSON.stringify({
      ns: 'demo',
      method: 'edit',
      params: {},
      traceId: 'trace-cli-test',
      auth: { token: cred2.token },
    }),
  })
  assert.equal((await rpcOk.json()).ok, true)

  // Trace query via stdin AND via --scope; negative empty stdin never hangs.
  const scopeObj = {
    userId: remoteCaller.userId,
    workspaceId: remoteCaller.workspaceId,
    taskId: remoteCaller.taskId,
    traceId: 'trace-cli-test',
  }
  const traceStdin = await cli(['trace'], { stdin: JSON.stringify(scopeObj) })
  assert.equal(traceStdin.code, 0)
  assert.equal(traceStdin.json.length, 1)
  assert.equal(traceStdin.json[0].operationId, 'edit.v1')

  const traceFlag = await cli(['trace', '--scope', JSON.stringify(scopeObj)])
  assert.equal(traceFlag.code, 0)
  assert.equal(traceFlag.json.length, 1)

  const traceEmpty = await cli(['trace'], { stdin: '' })
  assert.equal(traceEmpty.code, 2)
  assert.equal(traceEmpty.errorJson.error, 'INVALID_REQUEST')

  // Revoke single grant blocks further RPC; revoke --all requires --yes.
  assert.equal((await cli(['revoke', 'g-edit'])).code, 0)
  const rpcDenied = await fetch(cred2.url + '/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cred2.token },
    body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: cred2.token } }),
  })
  assert.equal((await rpcDenied.json()).error.code, 'FORBIDDEN')

  assert.equal((await cli(['revoke', '--all'])).code, 6)
  const revokedAll = await cli(['revoke', '--all', '--yes'])
  assert.equal(revokedAll.code, 0)
  assert.equal(revokedAll.json.revokedCount, 1)

  // Disconnect remote without stopping local engine.
  assert.equal((await cli(['disconnect', 'lab-remote'])).code, 0)
  assert.equal((await cli(['disconnect', 'lab-remote'])).code, 9)
  assert.equal((await cli(['status'])).json.engines[0].status, 'ready')

  // Logs export: 0600, no silent overwrite, --force works, zero secret/token/remoteToken/login-URL leakage.
  const logsFile = join(dir, 'logs.json')
  const logsExport = await cli(['logs', '--output', logsFile, '--limit', '10'])
  assert.equal(logsExport.code, 0)
  assert.equal(statSync(logsFile).mode & 0o077, 0)
  assert.equal((await cli(['logs', '--output', logsFile])).code, 11)
  assert.equal((await cli(['logs', '--output', logsFile, '--force'])).code, 0)

  const consoleSecret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret
  const exportedLogsText = readFileSync(logsFile, 'utf8')
  const daemonLogText = readFileSync(join(stateDir, 'logs', 'console.log'), 'utf8')
  for (const text of [exportedLogsText, daemonLogText]) {
    assert.ok(!text.includes(consoleSecret))
    assert.ok(!text.includes(cred1.token))
    assert.ok(!text.includes(cred2.token))
    assert.ok(!text.includes(remoteToken))
    assert.ok(!/#[A-Za-z0-9_-]{20,}/.test(text))
  }
})

test('missing optional UI provides clear actionable instructions, blocks --with-ui/--open/link, and allows headless CLI lifecycle', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-cli-no-ui-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Bundle ONLY CLI + supervisor worker into an isolated directory without public/ or dist-ui/.
  const bundleBin = join(root, 'bin', 'console.mjs')
  const bundleWorker = join(root, 'bin', 'worker.mjs')
  const workerEntry = fileURLToPath(new URL('../../gateway-supervisor/src/worker.mjs', import.meta.url))
  for (const [entryPoint, outfile] of [
    [bin, bundleBin],
    [workerEntry, bundleWorker],
  ]) {
    await build({
      entryPoints: [entryPoint],
      platform: 'node',
      target: 'node24',
      format: 'esm',
      bundle: true,
      outfile,
      define: { 'import.meta.main': 'false' },
      banner: {
        js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
      },
    })
  }
  assert.deepEqual(readdirSync(root), ['bin'])

  const stateDir = join(root, 'state')
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  const env = environment(t)
  const isolatedEnv = { HOME: root, TMPDIR: root, PATH: join(root, 'no-browser') }
  const runBundled = args => runCli(['--state-dir', stateDir, ...args], { cwd: root, env: isolatedEnv, entrypoint: bundleBin })

  // help & status report optionalUi.installed === false with installHint.
  const helpRes = await runBundled(['help', '--json'])
  assert.equal(helpRes.code, 0)
  assert.equal(helpRes.json.optionalUi.installed, false)
  assert.match(helpRes.json.optionalUi.installHint, /dist-ui|public|Management UI/)

  // Opting into --with-ui or --open when UI is missing fails deterministically (exit 8) with instructions.
  const serveUi = await runBundled(['serve', '--with-ui'])
  assert.equal(serveUi.code, 8)
  assert.equal(serveUi.errorJson.error, 'UI_ASSETS_MISSING')
  assert.match(serveUi.errorJson.recovery, /headless|dist-ui|public/)

  const startUi = await runBundled(['start', '--with-ui'])
  assert.equal(startUi.code, 8)
  assert.equal(startUi.errorJson.error, 'UI_ASSETS_MISSING')

  const quickstartUi = await runBundled(['quickstart', '--config', env.configFile, '--with-ui', '--yes', '--json'])
  assert.equal(quickstartUi.code, 8)
  assert.equal(quickstartUi.errorJson.error, 'UI_ASSETS_MISSING')
  assert.equal((await runBundled(['status'])).json.running, false)

  const serveOpen = await runBundled(['serve', '--open'])
  assert.equal(serveOpen.code, 8)
  assert.equal(serveOpen.errorJson.error, 'UI_NOT_ATTACHED')

  // Headless quickstart succeeds without UI files, and `link` cleanly reports UI_NOT_ATTACHED (exit 8).
  const quickHeadless = await runBundled(['quickstart', '--config', env.configFile, '--profile', 'knowledge', '--yes', '--json'])
  assert.equal(quickHeadless.code, 0, quickHeadless.stderr)
  assert.equal(quickHeadless.json.optionalUi.installed, false)
  assert.equal(quickHeadless.json.daemon.mode, 'headless')

  const linkRes = await runBundled(['link'])
  assert.equal(linkRes.code, 8)
  assert.equal(linkRes.errorJson.error, 'UI_NOT_ATTACHED')
  assert.match(linkRes.errorJson.recovery, /--with-ui/)

  assert.equal((await runBundled(['stop'])).code, 0)
})
