import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_SYNTHETIC_NOW_MS, buildScenarioFixture, canonicalJson } from './fixtures.mjs'
import {
  BASELINE_COMMIT,
  BASELINE_TAG,
  MIGRATION_MATRIX,
  SCENARIO_IDS,
  TARGET_UPGRADE_VERSION,
  validateMatrix,
} from './matrix.mjs'
import {
  computeUpgradePlan,
  createBaselineBackup,
  preserveAndRollback,
  simulateUpgrade,
} from './rollback.mjs'
import { inventoryTree, verifyFixtureIntegrity } from './verifier.mjs'

export async function rehearseScenario({
  scenario,
  outDir,
  nowMs = DEFAULT_SYNTHETIC_NOW_MS,
}) {
  await mkdir(outDir, { mode: 0o700 })
  const root = await realpath(outDir)
  const originalDir = join(root, 'original')
  const baselineDir = join(root, 'baseline')
  const candidateDir = join(root, 'candidate')
  const retainedDir = join(root, 'retained')
  const restoredDir = join(root, 'restored')

  const manifest = buildScenarioFixture({ scenario, outDir: originalDir, nowMs })
  const verifiedOriginal = await verifyFixtureIntegrity(originalDir, { nowMs })
  const originalInventory = await inventoryTree(originalDir)
  const backup = await createBaselineBackup(originalDir, baselineDir)

  const plan = computeUpgradePlan({
    scenario,
    baselineManifest: manifest,
    targetVersion: TARGET_UPGRADE_VERSION,
    splitPackages: ['unigateway-ui', 'union-workbench'],
    nowMs,
  })
  const upgraded = await simulateUpgrade({
    baselineBackupDir: backup.backupDir,
    candidateDir,
    expectedBaselineInventory: originalInventory,
    plan,
    confirmPlanDigest: plan.planDigest,
  })

  const rollback = await preserveAndRollback({
    baselineBackupDir: backup.backupDir,
    candidateDir: upgraded.candidateDir,
    retainedBackupDir: retainedDir,
    restoredDir,
    expectedBaselineInventory: originalInventory,
  })

  const verifiedRestored = await verifyFixtureIntegrity(restoredDir, { nowMs })

  return {
    scenario,
    status: 'verified',
    baselineTag: BASELINE_TAG,
    baselineCommit: BASELINE_COMMIT,
    targetVersion: TARGET_UPGRADE_VERSION,
    fixturePayloadSha256: manifest.payloadSha256,
    baselineBackupSha256: backup.payloadSha256,
    retainedPayloadSha256: rollback.retainedPayloadSha256,
    files: {
      original: originalInventory.files.length,
      candidate: upgraded.inventory.files.length,
      restored: rollback.restoredFileCount,
      addedOnUpgrade: upgraded.diffFromBaseline.added.length,
      purgedNonRecoverable: upgraded.diffFromBaseline.removed.length,
    },
    receipts: {
      data: verifiedOriginal.verifiedDataReceipts,
      flow: verifiedOriginal.verifiedFlowReceipts,
      restoredData: verifiedRestored.verifiedDataReceipts,
      restoredFlow: verifiedRestored.verifiedFlowReceipts,
    },
    installedCount: verifiedOriginal.installedCount,
    shortcutsVerified: verifiedOriginal.shortcutCount,
    expiredNonRecoverableCount: verifiedOriginal.expiredGrantCount + verifiedOriginal.expiredLinkCount,
    baselineRestoredByteForByte: rollback.baselineRestoredByteForByte,
  }
}

export async function rehearseAll({
  outDir,
  scenarios = SCENARIO_IDS,
  nowMs = DEFAULT_SYNTHETIC_NOW_MS,
} = {}) {
  const matrixSummary = validateMatrix()
  await mkdir(outDir, { mode: 0o700 })
  const root = await realpath(outDir)
  const results = []
  for (const scenario of scenarios) {
    results.push(await rehearseScenario({
      scenario,
      outDir: join(root, scenario),
      nowMs,
    }))
  }
  const report = {
    status: 'verified',
    baselineTag: BASELINE_TAG,
    baselineCommit: BASELINE_COMMIT,
    targetVersion: TARGET_UPGRADE_VERSION,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    matrix: matrixSummary,
    ruleIds: MIGRATION_MATRIX.map(r => r.ruleId),
    scenarios: results,
  }
  await writeFile(join(root, 'report.json'), canonicalJson(report), { flag: 'wx', mode: 0o600 })
  return report
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      scenario: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  const scenarios = values.scenario ? [values.scenario] : SCENARIO_IDS
  const outDir = resolve(values.out ?? join(tmpdir(), `union-upgrade-2-rehearsal-${randomUUID()}`))
  const report = await rehearseAll({ outDir, scenarios })
  if (values.json) {
    console.log(canonicalJson(report).trimEnd())
  } else {
    console.log(`Verified ${report.scenarios.length} v2.0.0 upgrade-rehearsal scenario(s) in ${outDir}`)
  }
}
