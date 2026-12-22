import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SYNTHETIC_NOW_MS, canonicalJson, sha256Hex } from './fixtures.mjs'
import {
  SCENARIO_SPECS,
  TARGET_UPGRADE_VERSION,
  classifyRule,
} from './matrix.mjs'
import { assertOutside, compareStates, inventoryTree } from './verifier.mjs'

function fail(code, message, details = {}) {
  const err = new Error(`${code}: ${message}`)
  err.code = code
  err.details = details
  return err
}

export async function createBaselineBackup(sourceDir, backupDir) {
  const absSource = resolve(sourceDir)
  const sourceInv = await inventoryTree(absSource)
  const sourceReal = await realpath(absSource)

  const absTarget = resolve(backupDir)
  const parentReal = await realpath(dirname(absTarget))
  const targetDir = assertOutside(sourceReal, join(parentReal, basename(absTarget)))

  // Fail closed if backupDir already exists
  await mkdir(targetDir, { mode: 0o700 })
  try {
    const snapshotDir = join(targetDir, 'snapshot')
    await mkdir(snapshotDir, { mode: 0o700 })
    for (const relDir of sourceInv.directories) {
      await mkdir(join(snapshotDir, relDir), { mode: 0o700 })
    }
    for (const f of sourceInv.files) {
      await copyFile(join(sourceReal, f.path), join(snapshotDir, f.path), constants.COPYFILE_EXCL)
    }
    const snapInv = await inventoryTree(snapshotDir)
    const diff = compareStates(sourceInv, snapInv)
    if (!diff.equal) {
      throw fail('BACKUP_MISMATCH', 'Snapshot inventory differs from source directory', diff)
    }
    const manifestBody = {
      version: 1,
      directories: snapInv.directories,
      files: snapInv.files,
    }
    const payloadSha256 = sha256Hex(canonicalJson(manifestBody))
    await writeFile(
      join(targetDir, 'manifest.json'),
      canonicalJson({ ...manifestBody, payloadSha256 }),
      { flag: 'wx', mode: 0o600 },
    )
    return {
      backupDir: targetDir,
      fileCount: snapInv.files.length,
      payloadSha256,
      inventory: snapInv,
    }
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true })
    throw error
  }
}

export async function verifyAndRestoreBackup(backupDir, destinationDir, expectedInventory) {
  const absBackup = resolve(backupDir)
  const stat = await lstat(absBackup).catch(err => {
    if (err?.code === 'ENOENT') throw fail('ENOENT', `Missing backup dir: ${absBackup}`)
    throw err
  })
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw fail('UNSAFE_ENTRY', `Backup path must be a real directory: ${absBackup}`)
  }
  const backupReal = await realpath(absBackup)
  const manifestPath = join(backupReal, 'manifest.json')
  const manifestStat = await lstat(manifestPath)
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
    throw fail('UNSAFE_ENTRY', 'Backup manifest.json must be a regular file')
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const { payloadSha256, ...manifestBody } = manifest
  if (sha256Hex(canonicalJson(manifestBody)) !== payloadSha256) {
    throw fail('BACKUP_MISMATCH', 'Backup manifest payloadSha256 tampered')
  }

  const snapshotDir = join(backupReal, 'snapshot')
  const snapInv = await inventoryTree(snapshotDir)
  if (JSON.stringify(snapInv.files) !== JSON.stringify(manifest.files)) {
    throw fail('BACKUP_MISMATCH', 'Backup snapshot files do not match backup manifest')
  }
  if (expectedInventory) {
    const diff = compareStates(expectedInventory, snapInv)
    if (!diff.equal) {
      throw fail('BASELINE_MISMATCH', 'Backup snapshot does not match expected baseline inventory', diff)
    }
  }

  const absDest = resolve(destinationDir)
  const destParent = await realpath(dirname(absDest))
  const destDir = assertOutside(backupReal, join(destParent, basename(absDest)))

  const existing = await lstat(destDir).catch(() => null)
  if (existing) {
    throw fail('NON_REVERSIBLE_OVERWRITE_REJECTED', `Refusing to overwrite existing destination: ${destDir}`, {
      code: 'EEXIST',
      destination: destDir,
    })
  }

  await mkdir(destDir, { mode: 0o700 })
  try {
    for (const relDir of snapInv.directories) {
      await mkdir(join(destDir, relDir), { mode: 0o700 })
    }
    for (const f of snapInv.files) {
      await copyFile(join(snapshotDir, f.path), join(destDir, f.path), constants.COPYFILE_EXCL)
    }
    const restoredInv = await inventoryTree(destDir)
    const diff = compareStates(snapInv, restoredInv)
    if (!diff.equal) {
      throw fail('RESTORE_MISMATCH', 'Restored directory does not match snapshot', diff)
    }
    return { destinationDir: destDir, inventory: restoredInv }
  } catch (error) {
    await rm(destDir, { recursive: true, force: true })
    throw error
  }
}

export function computeUpgradePlan({
  scenario,
  baselineManifest,
  targetVersion = TARGET_UPGRADE_VERSION,
  splitPackages = [],
  requiresSchemaMigration = false,
  nowMs = DEFAULT_SYNTHETIC_NOW_MS,
}) {
  const spec = SCENARIO_SPECS[scenario]
  if (!spec) throw fail('UNKNOWN_SCENARIO', `Unknown scenario: ${scenario}`)
  const planBody = {
    planId: `plan-${scenario}-${targetVersion}`,
    scenario,
    fromVersion: baselineManifest.baselineTag,
    targetVersion,
    splitPackages: [...splitPackages].sort(),
    requiresSchemaMigration: Boolean(requiresSchemaMigration),
    purgedArtifacts: spec.hasExpiredGrants
      ? [
          'state/sessions/temp-grants.json',
          'state/sessions/session-expired.json',
          'state/sessions/launch-links.json',
          'state/console.json',
          'uni-state/instances/999992.json',
        ]
      : [],
    createdAtMs: nowMs,
  }
  const planDigest = sha256Hex(canonicalJson(planBody))
  return { ...planBody, planDigest }
}

export async function simulateUpgrade({
  baselineBackupDir,
  candidateDir,
  expectedBaselineInventory,
  plan,
  confirmPlanDigest,
  confirmMigration = false,
  attemptInheritExpiredGrants = false,
}) {
  if (!confirmPlanDigest) {
    throw fail('CONFIRMATION_REQUIRED', 'Explicit plan confirmation digest is required before upgrading')
  }
  if (confirmPlanDigest !== plan.planDigest) {
    throw fail('PLAN_CONFLICT', 'Plan confirmation digest mismatch')
  }
  if (plan.requiresSchemaMigration && !confirmMigration) {
    throw fail('MIGRATION_CONFIRMATION_REQUIRED', 'Explicit confirmMigration=true is required for SQLite schema upgrade')
  }
  if (attemptInheritExpiredGrants) {
    const rule = classifyRule('NON_RECOVERABLE_EXPIRED_TEMP_GRANTS')
    throw fail('EXPIRED_GRANT_MUST_NOT_INHERIT', `Rule ${rule.ruleId} forbids inheriting expired temporary grants`)
  }

  const { destinationDir, inventory: initialInv } = await verifyAndRestoreBackup(
    baselineBackupDir,
    candidateDir,
    expectedBaselineInventory,
  )

  const spec = SCENARIO_SPECS[plan.scenario]
  // 1. Purge non-recoverable expired temp grants, sessions, launch links, stale console.json, dead PIDs
  for (const relPath of plan.purgedArtifacts) {
    await rm(join(destinationDir, relPath), { force: true })
  }

  // 2. Upgrade installed engines in installed.sqlite while keeping v2.0.0 slot in `previous` for rollback
  if (spec.engines.length > 0 || spec.views.length > 0) {
    const dbPath = join(destinationDir, 'state/packages/installed.sqlite')
    const db = new DatabaseSync(dbPath)
    try {
      const row = db.prepare('SELECT generation, packages FROM registry WHERE id = 1').get()
      const installed = JSON.parse(row.packages)
      const upgraded = installed.map(entry => {
        if (entry.manifest.kind !== 'runtime') return entry
        const prev = { ...entry, previous: undefined }
        return {
          ...entry,
          manifest: { ...entry.manifest, version: plan.targetVersion },
          previous: prev,
        }
      })
      db.prepare('UPDATE registry SET generation = generation + 1, packages = ? WHERE id = 1')
        .run(JSON.stringify(upgraded))
    } finally {
      db.close()
    }
  }

  // 3. Record optional post-upgrade 2.1 additions (to prove retention during rollback)
  const postNotePath = join(destinationDir, 'post-upgrade-2.1-note.json')
  await writeFile(postNotePath, canonicalJson({
    upgradedFrom: plan.fromVersion,
    upgradedTo: plan.targetVersion,
    planDigest: plan.planDigest,
    splitPackages: plan.splitPackages,
    inheritedShortcuts: spec.hasShortcuts,
    purgedNonRecoverable: plan.purgedArtifacts,
  }), { flag: 'wx', mode: 0o600 })

  const afterInv = await inventoryTree(destinationDir)
  return {
    candidateDir: destinationDir,
    diffFromBaseline: compareStates(initialInv, afterInv),
    inventory: afterInv,
  }
}

export async function preserveAndRollback({
  baselineBackupDir,
  candidateDir,
  retainedBackupDir,
  restoredDir,
  expectedBaselineInventory,
}) {
  // 1. Refuse in-place destructive overwrite of candidateDir or an already-occupied restoredDir
  if (resolve(restoredDir) === resolve(candidateDir)) {
    throw fail('NON_REVERSIBLE_OVERWRITE_REJECTED', 'Cannot restore v2.0.0 baseline directly over active candidateDir')
  }
  const retainedExists = await lstat(resolve(retainedBackupDir)).catch(() => null)
  if (retainedExists) {
    throw fail('NON_REVERSIBLE_OVERWRITE_REJECTED', `retainedBackupDir already exists: ${retainedBackupDir}`, {
      code: 'EEXIST',
    })
  }
  const restoredExists = await lstat(resolve(restoredDir)).catch(() => null)
  if (restoredExists) {
    throw fail('NON_REVERSIBLE_OVERWRITE_REJECTED', `restoredDir already exists: ${restoredDir}`, {
      code: 'EEXIST',
    })
  }

  // 2. Archive post-upgrade candidateDir (including 2.1 additions) BEFORE restoring baseline
  const retained = await createBaselineBackup(candidateDir, retainedBackupDir)

  // 3. Restore verified v2.0.0 baseline into clean restoredDir
  const restored = await verifyAndRestoreBackup(baselineBackupDir, restoredDir, expectedBaselineInventory)
  const baselineCheck = compareStates(expectedBaselineInventory, restored.inventory)
  if (!baselineCheck.equal) {
    throw fail('BASELINE_MISMATCH', 'Restored v2.0.0 state differs from baseline', baselineCheck)
  }

  return {
    retainedBackupDir: retained.backupDir,
    retainedPayloadSha256: retained.payloadSha256,
    retainedFileCount: retained.fileCount,
    restoredDir: restored.destinationDir,
    restoredFileCount: restored.inventory.files.length,
    baselineRestoredByteForByte: true,
  }
}
