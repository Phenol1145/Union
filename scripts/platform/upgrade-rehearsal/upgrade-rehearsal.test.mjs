import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DEFAULT_SYNTHETIC_NOW_MS, buildScenarioFixture, canonicalJson } from './fixtures.mjs'
import { rehearseAll, rehearseScenario } from './index.mjs'
import {
  BASELINE_COMMIT,
  BASELINE_TAG,
  MIGRATION_MATRIX,
  SCENARIO_IDS,
  validateMatrix,
} from './matrix.mjs'
import {
  computeUpgradePlan,
  createBaselineBackup,
  preserveAndRollback,
  simulateUpgrade,
  verifyAndRestoreBackup,
} from './rollback.mjs'
import { compareStates, inventoryTree, verifyFixtureIntegrity } from './verifier.mjs'

const DOC_URL = new URL('../../../docs/guide/upgrade-2.0-samples.md', import.meta.url)
const CLI_PATH = fileURLToPath(new URL('./index.mjs', import.meta.url))

async function makeTempDir(t, prefix = 'union-upgrade-2-test-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return name => join(dir, name)
}

test('positive: machine-readable migration matrix is complete and aligned with docs/guide/upgrade-2.0-samples.md', async () => {
  const summary = validateMatrix()
  assert.equal(summary.totalRules, MIGRATION_MATRIX.length)
  assert.ok(summary.inheritCount >= 5)
  assert.ok(summary.confirmRequiredCount >= 4)
  assert.ok(summary.nonRecoverableCount >= 4)

  const docText = await readFile(DOC_URL, 'utf8')
  assert.match(docText, new RegExp(BASELINE_COMMIT))
  assert.match(docText, new RegExp(BASELINE_TAG))
  for (const rule of MIGRATION_MATRIX) {
    assert.ok(docText.includes(rule.ruleId), `Documentation missing ruleId ${rule.ruleId}`)
    assert.ok(docText.includes(`\`${rule.disposition}\``), `Documentation missing disposition ${rule.disposition}`)
  }
  for (const scenario of SCENARIO_IDS) {
    assert.ok(docText.includes(scenario), `Documentation missing scenario ${scenario}`)
  }
})

test('positive: synthetic v2.0.0 fixture builds are byte-reproducible across all 7 scenarios', async t => {
  const at = await makeTempDir(t)
  for (const scenario of SCENARIO_IDS) {
    const dirA = at(`a-${scenario}`)
    const dirB = at(`b-${scenario}`)
    const manA = buildScenarioFixture({ scenario, outDir: dirA, nowMs: DEFAULT_SYNTHETIC_NOW_MS })
    const manB = buildScenarioFixture({ scenario, outDir: dirB, nowMs: DEFAULT_SYNTHETIC_NOW_MS })

    assert.equal(manA.payloadSha256, manB.payloadSha256, `Non-deterministic manifest for ${scenario}`)
    const invA = await inventoryTree(dirA)
    const invB = await inventoryTree(dirB)
    const diff = compareStates(invA, invB)
    assert.equal(diff.equal, true, `Non-deterministic fixture files for ${scenario}: ${JSON.stringify(diff)}`)

    const verified = await verifyFixtureIntegrity(dirA, { nowMs: DEFAULT_SYNTHETIC_NOW_MS })
    assert.equal(verified.ok, true)
    assert.equal(verified.baselineTag, BASELINE_TAG)
  }
})

test('positive: reversible upgrade and rollback preserve v2.0.0 baseline, task receipts, and 2.1 additions across all scenarios', async t => {
  const at = await makeTempDir(t)
  const outDir = at('rehearsal-all')
  const report = await rehearseAll({ outDir })

  assert.equal(report.status, 'verified')
  assert.equal(report.scenarios.length, SCENARIO_IDS.length)
  assert.doesNotMatch(JSON.stringify(report), /\/Users\/|\/var\/|\/tmp\//)

  for (const entry of report.scenarios) {
    assert.equal(entry.status, 'verified')
    assert.equal(entry.baselineRestoredByteForByte, true)
    assert.equal(entry.files.restored, entry.files.original)
    assert.equal(entry.receipts.restoredData, entry.receipts.data)
    assert.equal(entry.receipts.restoredFlow, entry.receipts.flow)

    // Verify 2.1 post-upgrade artifact is preserved inside retained/snapshot while absent from restored/
    const retainedInv = await inventoryTree(join(outDir, entry.scenario, 'retained', 'snapshot'))
    const restoredInv = await inventoryTree(join(outDir, entry.scenario, 'restored'))
    assert.ok(retainedInv.files.some(f => f.path === 'post-upgrade-2.1-note.json'))
    assert.ok(!restoredInv.files.some(f => f.path === 'post-upgrade-2.1-note.json'))

    if (entry.scenario === 'expired-temp-grants' || entry.scenario === 'existing-workspace-data') {
      assert.ok(entry.files.purgedNonRecoverable >= 5, `Expected expired grants/links/stale pids purged for ${entry.scenario}`)
      assert.ok(!retainedInv.files.some(f => f.path === 'state/sessions/temp-grants.json'))
      assert.ok(!retainedInv.files.some(f => f.path === 'state/sessions/session-expired.json'))
      assert.ok(!retainedInv.files.some(f => f.path === 'state/sessions/launch-links.json'))
      assert.ok(!retainedInv.files.some(f => f.path === 'uni-state/instances/999992.json'))
    }
    if (entry.scenario === 'existing-workspace-data') {
      const origDoc = await readFile(join(outDir, entry.scenario, 'original', 'workspace', 'source.md'), 'utf8')
      const upgradedDoc = await readFile(join(outDir, entry.scenario, 'retained', 'snapshot', 'workspace', 'source.md'), 'utf8')
      const restoredDoc = await readFile(join(outDir, entry.scenario, 'restored', 'workspace', 'source.md'), 'utf8')
      assert.equal(upgradedDoc, origDoc)
      assert.equal(restoredDoc, origDoc)
    }
  }
})

test('positive: CLI entry --out --scenario --json runs cleanly in an isolated temp dir', async t => {
  const at = await makeTempDir(t)
  const outDir = at('cli-single')
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [CLI_PATH, '--out', outDir, '--scenario', 'dual-engine', '--json'],
  )
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.status, 'verified')
  assert.equal(parsed.scenarios.length, 1)
  assert.equal(parsed.scenarios[0].scenario, 'dual-engine')
  assert.equal(parsed.scenarios[0].installedCount, 4)
})

test('negative: tampered package file, SHA256SUMS, and Ed25519 signature are rejected with DIGEST_MISMATCH / BAD_SIGNATURE', async t => {
  const at = await makeTempDir(t)

  // 1. Tamper a packaged slot file
  const slotTamperDir = at('tamper-slot')
  const manifest = buildScenarioFixture({ scenario: 'single-engine-data', outDir: slotTamperDir })
  const slotId = manifest.installedPackages[0].slot
  await writeFile(join(slotTamperDir, 'state/packages/objects', slotId, 'bin/entry.mjs'), '// tampered!\n')
  await assert.rejects(verifyFixtureIntegrity(slotTamperDir), { code: 'DIGEST_MISMATCH' })

  // 2. Tamper release/offline.json signature
  const sigTamperDir = at('tamper-sig')
  buildScenarioFixture({ scenario: 'dual-engine', outDir: sigTamperDir })
  const offlinePath = join(sigTamperDir, 'release/offline.json')
  const offline = JSON.parse(await readFile(offlinePath, 'utf8'))
  offline.catalog.signature = Buffer.from('0'.repeat(64)).toString('base64')
  await writeFile(offlinePath, canonicalJson(offline))
  // Re-sign SHA256SUMS so we hit BAD_SIGNATURE specifically after SHA256SUMS passes
  const sumsPath = join(sigTamperDir, 'release/SHA256SUMS')
  const { createHash } = await import('node:crypto')
  const newOfflineHash = createHash('sha256').update(await readFile(offlinePath)).digest('hex')
  const oldSums = await readFile(sumsPath, 'utf8')
  const updatedSums = oldSums.replace(/^[0-9a-f]{64}  offline\.json$/m, `${newOfflineHash}  offline.json`)
  await writeFile(sumsPath, updatedSums)
  await assert.rejects(verifyFixtureIntegrity(sigTamperDir), { code: 'BAD_SIGNATURE' })

  // 3. Tamper fixture-manifest payloadSha256
  const manifestTamperDir = at('tamper-manifest')
  buildScenarioFixture({ scenario: 'blank-machine', outDir: manifestTamperDir })
  const manPath = join(manifestTamperDir, 'fixture-manifest.json')
  const manObj = JSON.parse(await readFile(manPath, 'utf8'))
  manObj.payloadSha256 = 'f'.repeat(64)
  await writeFile(manPath, canonicalJson(manObj))
  await assert.rejects(verifyFixtureIntegrity(manifestTamperDir), { code: 'DIGEST_MISMATCH' })
})

test('negative: missing or mismatched task receipts are rejected with MISSING_TASK_RECEIPT / RECEIPT_MISMATCH', async t => {
  const at = await makeTempDir(t)

  // 1. Delete storage_resource_receipts row
  const missingDataReceiptDir = at('missing-data-receipt')
  buildScenarioFixture({ scenario: 'single-engine-data', outDir: missingDataReceiptDir })
  const dataDb = new DatabaseSync(join(missingDataReceiptDir, 'state/data/unidataengine/data.sqlite'))
  dataDb.exec('DELETE FROM storage_resource_receipts')
  dataDb.close()
  await assert.rejects(verifyFixtureIntegrity(missingDataReceiptDir), { code: 'MISSING_TASK_RECEIPT' })

  // 2. Corrupt flow_jobs receiptId
  const badFlowReceiptDir = at('bad-flow-receipt')
  buildScenarioFixture({ scenario: 'single-engine-flow', outDir: badFlowReceiptDir })
  const flowDb = new DatabaseSync(join(badFlowReceiptDir, 'state/data/uniflowengine/jobs.sqlite'))
  flowDb.exec("UPDATE flow_jobs SET receiptId = 'wrong-receipt-id' WHERE status = 'committed'")
  flowDb.close()
  await assert.rejects(verifyFixtureIntegrity(badFlowReceiptDir), { code: 'RECEIPT_MISMATCH' })
})

test('negative: non-reversible overwrite attempts, missing confirmation, and unsafe backups are rejected', async t => {
  const at = await makeTempDir(t)
  const origDir = at('orig')
  const backupDir = at('backup')
  const candidateDir = at('candidate')
  const retainedDir = at('retained')
  const occupiedDir = at('occupied')

  const manifest = buildScenarioFixture({ scenario: 'existing-workspace-data', outDir: origDir })
  const origInv = await inventoryTree(origDir)
  const backup = await createBaselineBackup(origDir, backupDir)
  const plan = computeUpgradePlan({
    scenario: 'existing-workspace-data',
    baselineManifest: manifest,
    requiresSchemaMigration: true,
  })

  // 1. Missing or wrong confirmation digest
  await assert.rejects(
    simulateUpgrade({ baselineBackupDir: backup.backupDir, candidateDir, expectedBaselineInventory: origInv, plan }),
    { code: 'CONFIRMATION_REQUIRED' },
  )
  await assert.rejects(
    simulateUpgrade({
      baselineBackupDir: backup.backupDir,
      candidateDir,
      expectedBaselineInventory: origInv,
      plan,
      confirmPlanDigest: '0'.repeat(64),
    }),
    { code: 'PLAN_CONFLICT' },
  )

  // 2. Schema migration requested without confirmMigration
  await assert.rejects(
    simulateUpgrade({
      baselineBackupDir: backup.backupDir,
      candidateDir,
      expectedBaselineInventory: origInv,
      plan,
      confirmPlanDigest: plan.planDigest,
      confirmMigration: false,
    }),
    { code: 'MIGRATION_CONFIRMATION_REQUIRED' },
  )

  // 3. Attempting to inherit expired temp grants
  await assert.rejects(
    simulateUpgrade({
      baselineBackupDir: backup.backupDir,
      candidateDir,
      expectedBaselineInventory: origInv,
      plan,
      confirmPlanDigest: plan.planDigest,
      confirmMigration: true,
      attemptInheritExpiredGrants: true,
    }),
    { code: 'EXPIRED_GRANT_MUST_NOT_INHERIT' },
  )

  // Perform valid upgrade
  await simulateUpgrade({
    baselineBackupDir: backup.backupDir,
    candidateDir,
    expectedBaselineInventory: origInv,
    plan,
    confirmPlanDigest: plan.planDigest,
    confirmMigration: true,
  })

  // 4. Non-reversible overwrite attempt: restoring directly over candidateDir
  await assert.rejects(
    preserveAndRollback({
      baselineBackupDir: backup.backupDir,
      candidateDir,
      retainedBackupDir: retainedDir,
      restoredDir: candidateDir,
      expectedBaselineInventory: origInv,
    }),
    { code: 'NON_REVERSIBLE_OVERWRITE_REJECTED' },
  )

  // 5. Non-reversible overwrite attempt: restoring onto occupied destination leaves existing file intact
  await mkdir(occupiedDir)
  await writeFile(join(occupiedDir, 'keep.txt'), 'do-not-clobber')
  await assert.rejects(
    preserveAndRollback({
      baselineBackupDir: backup.backupDir,
      candidateDir,
      retainedBackupDir: retainedDir,
      restoredDir: occupiedDir,
      expectedBaselineInventory: origInv,
    }),
    { code: 'NON_REVERSIBLE_OVERWRITE_REJECTED' },
  )
  assert.equal(await readFile(join(occupiedDir, 'keep.txt'), 'utf8'), 'do-not-clobber')

  // 6. SQLite WAL sidecar and symlink rejection
  const walDir = at('with-wal')
  buildScenarioFixture({ scenario: 'single-engine-data', outDir: walDir })
  await writeFile(join(walDir, 'state/data/unidataengine/data.sqlite-wal'), 'uncommitted')
  await assert.rejects(createBaselineBackup(walDir, at('wal-backup')), { code: 'DATABASE_SIDECAR' })

  const linkPath = at('symlink-backup')
  await symlink(backup.backupDir, linkPath, 'dir')
  await assert.rejects(verifyAndRestoreBackup(linkPath, at('from-link'), origInv), { code: 'UNSAFE_ENTRY' })
})

test('negative: CLI shortcut collision injection is rejected with CLI_SHORTCUT_CONFLICT', async t => {
  const at = await makeTempDir(t)
  const dir = at('shortcut-collision')
  buildScenarioFixture({ scenario: 'legacy-shortcuts', outDir: dir })

  const regPath = join(dir, 'shortcuts/registry.json')
  const reg = JSON.parse(await readFile(regPath, 'utf8'))
  reg.entries.find(e => e.command === 'uni').owner = 'unigateway'
  await writeFile(regPath, canonicalJson(reg))

  await assert.rejects(verifyFixtureIntegrity(dir), { code: 'CLI_SHORTCUT_CONFLICT' })
})
