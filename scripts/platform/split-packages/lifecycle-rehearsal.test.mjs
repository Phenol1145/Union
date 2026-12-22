import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
  inspectUiInstallation,
  installUi,
  rollbackUi,
} from '../../../packages/gateway-packages/src/uiInstall.mjs'
import {
  requestConsole,
  startConsole,
} from '../../../packages/gateway-console/src/server.mjs'
import { environment as consoleFixtureEnv, data as dataEngineId } from '../../../packages/gateway-console/test/fixture.mjs'
import {
  DEFAULT_DIST_UI_DIR,
  packSplitRelease,
} from './pack-split.mjs'
import {
  LIVE_CONSOLE_BIN,
  buildManagementUiUpgradeSource,
  buildWorkbenchUpgradeArtifact,
  fetchNoKeepAlive,
  inspectWorkbenchInstallation,
  installWorkbench,
  planWorkbenchInstall,
  recoverWorkbench,
  removeWorkbench,
  rollbackWorkbench,
  runSplitUiWorkbenchLifecycleRehearsal,
  startWorkbenchStaticServer,
  workbenchStatePaths,
} from './lifecycle-rehearsal.mjs'
import { extractAndVerifySplitArchive } from './verify-split.mjs'

const execFileAsync = promisify(execFile)

async function runLiveConsoleCli(args, { cwd, env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [LIVE_CONSOLE_BIN, ...args], {
      cwd,
      env: { ...process.env, ...env },
    })
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim(), json: stdout.trim() ? JSON.parse(stdout.trim()) : null }
  } catch (error) {
    let errorJson = null
    try {
      if (error.stderr?.trim()) errorJson = JSON.parse(error.stderr.trim().split('\n').at(-1))
    } catch {
      /* ignore */
    }
    return { code: error.code ?? 1, stdout: error.stdout?.trim() ?? '', stderr: error.stderr?.trim() ?? '', errorJson }
  }
}

test('live server.mjs + bin/console.mjs + uiInstall.mjs: independent Management UI upgrade, backup-corruption guard, rollback, and revoked-grant invariant', async t => {
  const { dir, stateDir, config } = consoleFixtureEnv(t)
  const uiV211Dir = join(dir, 'ui-2.1.1')
  buildManagementUiUpgradeSource(uiV211Dir, { version: '2.1.1' })

  const daemon = await startConsole({ stateDir, config })
  t.after(async () => {
    try {
      await daemon.close()
    } catch {
      /* ignore */
    }
  })

  // Install engine + issue two grants, then REVOKE g-revoked before any UI operation
  const engPlan = await requestConsole(stateDir, 'plan', ['install', `${dataEngineId}@1.0.0`])
  await requestConsole(stateDir, 'apply', [engPlan.id])
  await requestConsole(stateDir, 'grant', [
    { id: 'g-keep', operationId: 'edit.v1', permissions: ['read'], userId: 'alice', workspaceId: 'ws1' },
  ])
  await requestConsole(stateDir, 'grant', [
    { id: 'g-revoked', operationId: 'edit.v1', permissions: ['read'], userId: 'eve', workspaceId: 'ws1' },
  ])
  const revoked = await requestConsole(stateDir, 'revoke', ['g-revoked'])
  assert.equal(revoked.revoked, true)

  const aliceClient = daemon.connect({ userId: 'alice', workspaceId: 'ws1', entry: 'workflow' })
  const eveClient = daemon.connect({ userId: 'eve', workspaceId: 'ws1', entry: 'workflow' })

  const callEdit = async tok =>
    (
      await fetchNoKeepAlive(daemon.rpcUrl + '/rpc', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' },
        body: JSON.stringify({ ns: 'demo', method: 'edit', params: {}, auth: { token: tok } }),
      })
    ).json()

  assert.equal((await callEdit(aliceClient.token)).result, '1.0.0')
  assert.equal((await callEdit(eveClient.token)).error.code, 'FORBIDDEN')

  // Install v2.1.0 via live bin/console.mjs against running server.mjs
  const cliInstallV210 = await runLiveConsoleCli(['--state-dir', stateDir, 'ui', 'install', DEFAULT_DIST_UI_DIR, '--yes'], { cwd: dir })
  assert.equal(cliInstallV210.code, 0, cliInstallV210.stderr)
  assert.equal(cliInstallV210.json.version, '2.1.0')
  assert.equal(daemon.uiAttached, true)

  const link210 = await requestConsole(stateDir, 'link.issue', [])
  const unusedLink210 = await requestConsole(stateDir, 'link.issue', [])
  const { token: sess210 } = await (
    await fetchNoKeepAlive(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(link210.url).hash.slice(1), origin: daemon.origin },
    })
  ).json()

  // Upgrade to v2.1.1 -> old session & unused nonce invalidated, grants invariant preserved
  const cliUpgradeV211 = await runLiveConsoleCli(['--state-dir', stateDir, 'ui', 'install', uiV211Dir, '--yes'], { cwd: dir })
  assert.equal(cliUpgradeV211.code, 0, cliUpgradeV211.stderr)
  assert.equal(cliUpgradeV211.json.version, '2.1.1')
  assert.equal(cliUpgradeV211.json.invalidatedSessions, 1)

  assert.equal(
    (await fetchNoKeepAlive(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + sess210, origin: daemon.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )
  assert.equal(
    (await fetchNoKeepAlive(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(unusedLink210.url).hash.slice(1), origin: daemon.origin },
    })).status,
    401,
  )

  // Rollback from v2.1.1 -> v2.1.0 must invalidate v2.1.1 session and NEVER restore g-revoked
  const link211 = await requestConsole(stateDir, 'link.issue', [])
  const { token: sess211 } = await (
    await fetchNoKeepAlive(daemon.origin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(link211.url).hash.slice(1), origin: daemon.origin },
    })
  ).json()

  const cliRollback = await runLiveConsoleCli(['--state-dir', stateDir, 'ui', 'rollback', '--yes'], { cwd: dir })
  assert.equal(cliRollback.code, 0, cliRollback.stderr)
  assert.equal(cliRollback.json.version, '2.1.0')
  assert.equal(cliRollback.json.invalidatedSessions, 1)

  assert.equal(
    (await fetchNoKeepAlive(daemon.origin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + sess211, origin: daemon.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })).status,
    401,
  )

  const grantsAfter = await requestConsole(stateDir, 'grants.list', [])
  assert.deepEqual(grantsAfter.map(g => g.id), ['g-keep'])
  assert.equal((await callEdit(aliceClient.token)).result, '1.0.0')
  assert.equal((await callEdit(eveClient.token)).error.code, 'FORBIDDEN')

  // Negative: if previous slot is corrupted on disk, rollbackUi rejects with DIGEST_MISMATCH and keeps active v2.1.1 intact
  await requestConsole(stateDir, 'ui.install', [{ sourceDir: uiV211Dir, confirm: true }])
  const stateJson = JSON.parse(readFileSync(join(stateDir, 'ui/state.json'), 'utf8'))
  writeFileSync(join(stateDir, 'ui/slots', stateJson.previous.slot, 'app.js'), '// corrupted previous slot\n')
  assert.throws(() => rollbackUi({ stateDir }), { code: 'DIGEST_MISMATCH' })
  assert.equal(inspectUiInstallation(stateDir, { verify: true }).version, '2.1.1')

  // Confirm installUi itself rejects non-management UI (e.g. missing required assets) cleanly
  assert.throws(() => installUi({ stateDir, sourceDir: join(dir, 'nonexistent') }), { code: 'UI_ASSETS_MISSING' })
})

test('independent Union Workbench lifecycle: install, v2.1.0->v2.1.1 upgrade, fault/incompat/escalation rejections, interrupted recovery, rollback & removal', async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-wb-lifecycle-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const trustedKey = generateKeyPairSync('ed25519')
  const attackerKey = generateKeyPairSync('ed25519')
  const keys = { union: trustedKey.publicKey }
  const hostCompat = { hostVersion: '2.1.0', supportedBusinessRpcVersions: [1] }

  const releaseDir = join(work, 'release')
  await packSplitRelease({ outDir: releaseDir, candidateSha: 'b'.repeat(40), signingKey: trustedKey })

  const wb210Extract = join(work, 'wb-210')
  extractAndVerifySplitArchive(join(releaseDir, 'union-workbench.tar.gz'), wb210Extract, { keys, hostCompat })

  const wb211Out = join(work, 'wb-211')
  const wb211 = await buildWorkbenchUpgradeArtifact(wb211Out, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.1.1',
    signingKey: trustedKey,
  })

  const stateDir = join(work, 'state')
  // Seed unrelated Management UI marker to prove Workbench operations never touch <stateDir>/ui/
  mkdirSync(join(stateDir, 'ui'), { recursive: true, mode: 0o700 })
  writeFileSync(join(stateDir, 'ui/sentinel.txt'), 'keep-management-ui-intact', { mode: 0o600 })

  const wbServer = await startWorkbenchStaticServer({ stateDir, hostCompat })
  t.after(() => wbServer.close())

  // 1. Before install -> 404 WORKBENCH_NOT_INSTALLED
  assert.equal((await fetchNoKeepAlive(wbServer.origin + '/index.html')).status, 404)

  // 2. Install v2.1.0 + write user workspace data
  const plan210 = planWorkbenchInstall({ stateDir, artifactDir: wb210Extract, keys, hostCompat })
  const inst210 = installWorkbench({ stateDir, artifactDir: wb210Extract, keys, hostCompat, plan: plan210, confirm: plan210.planId })
  assert.equal(inst210.version, '2.1.0')
  writeFileSync(join(workbenchStatePaths(stateDir).dataDir, 'doc-1.json'), '{"title":"v210"}', { mode: 0o600 })

  const res210 = await fetchNoKeepAlive(wbServer.origin + '/index.html')
  assert.equal(res210.status, 200)
  assert.doesNotMatch(await res210.text(), /name="workbench-version"/)

  // 3. Upgrade to v2.1.1 + add new data
  const inst211 = installWorkbench({ stateDir, artifactDir: wb211.artifactDir, keys, hostCompat })
  assert.equal(inst211.version, '2.1.1')
  assert.equal(inst211.previous.version, '2.1.0')
  writeFileSync(join(workbenchStatePaths(stateDir).dataDir, 'doc-2.json'), '{"title":"v211"}', { mode: 0o600 })

  const res211 = await fetchNoKeepAlive(wbServer.origin + '/index.html')
  assert.equal(res211.status, 200)
  assert.match(await res211.text(), /content="2\.1\.1"/)

  // 4. Negative checks: tampered payload, forged signature, incompatible RPC/host, privilege escalation
  const tamperedArtifact = join(work, 'wb-tampered')
  cpSync(wb211.artifactDir, tamperedArtifact, { recursive: true })
  writeFileSync(join(tamperedArtifact, 'payload/index.html'), '<html>tampered</html>')
  assert.throws(() => installWorkbench({ stateDir, artifactDir: tamperedArtifact, keys, hostCompat }), { code: 'DIGEST_MISMATCH' })

  const forgedOut = join(work, 'wb-forged')
  await buildWorkbenchUpgradeArtifact(forgedOut, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.1.9',
    signingKey: attackerKey,
  })
  assert.throws(() => installWorkbench({ stateDir, artifactDir: join(forgedOut, 'union-workbench'), keys, hostCompat }), { code: 'BAD_SIGNATURE' })

  const incompatOut = join(work, 'wb-incompat')
  await buildWorkbenchUpgradeArtifact(incompatOut, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.2.0',
    signingKey: trustedKey,
    businessRpcVersions: [2],
  })
  assert.throws(() => installWorkbench({ stateDir, artifactDir: join(incompatOut, 'union-workbench'), keys, hostCompat }), { code: 'UNSUPPORTED_API_VERSION' })

  const hostIncompatOut = join(work, 'wb-host-incompat')
  await buildWorkbenchUpgradeArtifact(hostIncompatOut, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '3.0.0',
    signingKey: trustedKey,
    minHostVersion: '3.0.0',
    maxHostVersion: '3.9.9',
  })
  assert.throws(() => installWorkbench({ stateDir, artifactDir: join(hostIncompatOut, 'union-workbench'), keys, hostCompat }), { code: 'INCOMPATIBLE_HOST_VERSION' })

  const privOut = join(work, 'wb-priv')
  await buildWorkbenchUpgradeArtifact(privOut, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.1.5',
    signingKey: trustedKey,
    permissions: ['read', 'write', 'local-admin'],
    forbidsManagementPrivileges: false,
  })
  assert.throws(() => installWorkbench({ stateDir, artifactDir: join(privOut, 'union-workbench'), keys, hostCompat }), { code: 'OWNERSHIP_VIOLATION' })

  // 5. Interrupted upgrade recovery
  assert.throws(
    () => installWorkbench({ stateDir, artifactDir: wb211.artifactDir, keys, hostCompat, fault: 'interrupt-after-stage' }),
    { code: 'INSTALL_INTERRUPTED' },
  )
  assert.throws(() => rollbackWorkbench({ stateDir, hostCompat }), { code: 'BUSY' })
  const recovered = recoverWorkbench(stateDir, { hostCompat })
  assert.equal(recovered.hadInterruptedJournal, true)
  assert.equal(recovered.cleanedOrphans.length, 1)
  assert.equal(recovered.state.version, '2.1.1')

  // 6. Active slot corruption returns 403 DIGEST_MISMATCH, then rollback recovers v2.1.0 cleanly
  writeFileSync(join(inspectWorkbenchInstallation(stateDir).slotDir, 'index.html'), 'corrupted')
  const corruptHttp = await fetchNoKeepAlive(wbServer.origin + '/index.html')
  assert.equal(corruptHttp.status, 403)
  assert.equal((await corruptHttp.json()).error, 'DIGEST_MISMATCH')

  const rb = rollbackWorkbench({ stateDir, hostCompat })
  assert.equal(rb.version, '2.1.0')
  assert.equal((await fetchNoKeepAlive(wbServer.origin + '/index.html')).status, 200)

  // 7. Remove & reinstall preserves both doc-1 and doc-2 and never touches ui/sentinel.txt
  const rm = removeWorkbench({ stateDir })
  assert.equal(rm.installed, false)
  assert.equal(rm.dataDirPreserved, true)
  assert.equal((await fetchNoKeepAlive(wbServer.origin + '/index.html')).status, 404)

  installWorkbench({ stateDir, artifactDir: wb210Extract, keys, hostCompat })
  assert.equal(readFileSync(join(workbenchStatePaths(stateDir).dataDir, 'doc-1.json'), 'utf8'), '{"title":"v210"}')
  assert.equal(readFileSync(join(workbenchStatePaths(stateDir).dataDir, 'doc-2.json'), 'utf8'), '{"title":"v211"}')
  assert.equal(readFileSync(join(stateDir, 'ui/sentinel.txt'), 'utf8'), 'keep-management-ui-intact')
  assert.equal(existsSync(join(stateDir, 'ui/sentinel.txt')), true)
})

test('full end-to-end split UI & Workbench lifecycle rehearsal with live unigateway-cli, dual engines, and real headless Playwright verification', { timeout: 180_000 }, async () => {
  const report = await runSplitUiWorkbenchLifecycleRehearsal({ withPlaywright: true })
  assert.equal(report.ok, true)
  assert.equal(report.invariants.revokedGrantNeverRestored, true)
  assert.equal(report.invariants.invalidatedSessionsStayRejected, true)
  assert.equal(report.invariants.enginesAndCliUninterrupted, true)
  assert.equal(report.invariants.workspaceDataPreservedAcrossRemovals, true)
  assert.equal(report.playwright.enabled, true)
  assert.equal(report.playwright.checks.mgmtCorruptedFallback.corruptedAssetStatus, 403)
  assert.equal(report.playwright.checks.mgmtCorruptedFallback.corruptedAssetError, 'DIGEST_MISMATCH')
  assert.equal(report.playwright.checks.mgmtRecoveredV210.revokedOpAbsent, 'storage.resources.snapshot')
  assert.equal(report.playwright.checks.workbenchCorrupted.status, 403)
  assert.equal(report.playwright.checks.workbenchCorrupted.body.error, 'DIGEST_MISMATCH')
  assert.deepEqual(report.playwright.checks.workbenchRecoveredAfterRollback.tabsRecovered, [
    'table:union-sample-table',
    'literature:union-sample-literature',
  ])
  assert.deepEqual(report.playwright.checks.workbenchRecoveredAfterReinstall.tabsRecovered, [
    'table:union-sample-table',
    'literature:union-sample-literature',
  ])
})
