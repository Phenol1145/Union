import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { inspectSingleHostVsix } from '../../../vscode-union/scripts/build-vsix.mjs'
import { loadV2Inventory, detectUpgradeConflicts, scanExtensionsEnvironment } from '../single-host/migration-detector.mjs'
import { exportMigrationBundle, MockCredentialService, previewStateMigration } from '../single-host/state-migration.mjs'
import {
  DEFAULT_CANDIDATE_VSIX_PATH,
  PROFILE_KINDS,
  loadSingleHostKernelClass,
  rehearseDualEngineBidirectionalAndDisconnect,
  rehearseProfileLifecycle,
  runIsolatedSystemRehearsal,
  seedProfileConfiguration,
  verifyAndUnpackCandidateVsix,
} from './isolated-system.mjs'
import { restoreBaseline } from './index.mjs'
import { backupLegacy, inventoryFiles } from '../../workflow/inspect-legacy-copy.mjs'

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('1. candidate VSIX archive hygiene, SHA-256 checksums, and 18-module single-host unpack verification', (t) => {
  const root = makeTempDir(t, 'union-97-vsix-')
  const info = verifyAndUnpackCandidateVsix(DEFAULT_CANDIDATE_VSIX_PATH, join(root, 'unpacked'))
  assert.equal(info.vsixBytes > 0, true)
  assert.match(info.vsixSha256, /^[0-9a-f]{64}$/)
  assert.equal(info.inspection.moduleCount, 18)
  assert.equal(info.inspection.commands, 352)
  assert.equal(info.inspection.customEditors, 8)
  assert.equal(info.inspection.views, 33)
  assert.equal(info.inspection.noticesCount, 10)
  assert.equal(info.packageManifest.unionHost.kind, 'single-host')
  assert.equal(info.packageManifest.extensionPack, undefined)
  assert.equal(existsSync(join(root, 'unpacked', 'dist', 'extension.js')), true)
  assert.equal(existsSync(join(root, 'unpacked', 'dist', 'builtins', 'unimap.js')), true)
  assert.equal(existsSync(join(root, 'unpacked', 'notices', 'highlightjs-LICENSE.txt')), true)

  // Negative: inspecting a non-existent or tampered VSIX must fail closed
  const badVsix = join(root, 'missing.vsix')
  assert.throws(() => inspectSingleHostVsix(badVsix, '2.1.0'))
})

test('2. negative controls: reject tampered backup, symlinks, plaintext secret bundle, and EEXIST overwrite', async (t) => {
  const root = makeTempDir(t, 'union-97-neg-')
  const src = join(root, 'src')
  const validBackup = join(root, 'valid-backup')
  const tamperedBackup = join(root, 'tampered-backup')
  const restored = join(root, 'restored')

  await seedProfileConfiguration(src, 'v2-legacy-minimal')
  const expected = await inventoryFiles(src)
  await backupLegacy(src, validBackup)
  await restoreBaseline(validBackup, restored, expected)
  await assert.rejects(restoreBaseline(validBackup, restored, expected), { code: 'EEXIST' })

  cpSync(validBackup, tamperedBackup, { recursive: true })
  writeFileSync(join(tamperedBackup, 'snapshot', 'workspace', 'source.md'), 'CORRUPTED_BY_TAMPER', 'utf8')
  await assert.rejects(restoreBaseline(tamperedBackup, join(root, 'never-restored'), expected), /BASELINE_MISMATCH/)
  assert.equal(existsSync(join(root, 'never-restored')), false)

  const linkBackup = join(root, 'symlink-backup')
  symlinkSync(validBackup, linkBackup, 'dir')
  await assert.rejects(restoreBaseline(linkBackup, join(root, 'never-link'), expected), /UNSAFE_ENTRY/)

  // Negative: plaintext secret inside explicit export bundle must be rejected
  assert.throws(
    () =>
      previewStateMigration({
        userId: 'u-neg',
        workspaceId: 'ws-neg',
        targetStateRoot: join(root, 'state-neg'),
        explicitExportBundle: {
          mementos: [{ moduleId: 'uniagents', stateKind: 'globalState', key: 'bad', value: 'sk-plaintext-leak-9797' }],
        },
      }),
    { code: 'PLAINTEXT_SECRET_FORBIDDEN' },
  )

  // Verify exportMigrationBundle redacts secrets and never leaks them
  const credSvc = new MockCredentialService()
  credSvc.storeSecret({ userId: 'u-neg', workspaceId: 'ws-neg', moduleId: 'uniagents' }, 'uniagents.apiKey.x', 'sk-secret-97-abc')
  const safeBundle = exportMigrationBundle({
    userId: 'u-neg',
    workspaceId: 'ws-neg',
    credentialService: credSvc,
    settings: { 'unimap.serverToken': 'Bearer secret-token-97', 'unimap.theme': 'dark' },
  })
  assert.equal(safeBundle.exportedPlaintextSecrets, false)
  assert.equal(JSON.stringify(safeBundle).includes('sk-secret-97-abc'), false)
  assert.equal(JSON.stringify(safeBundle).includes('secret-token-97'), false)
})

for (const profileKind of PROFILE_KINDS) {
  test(`3. isolated lifecycle (${profileKind}): interrupt, retry, upgrade, full rollback & re-upgrade`, { timeout: 60000 }, async (t) => {
    const root = makeTempDir(t, `union-97-prof-${profileKind}-`)
    const vsixInfo = verifyAndUnpackCandidateVsix(DEFAULT_CANDIDATE_VSIX_PATH, join(root, 'vsix-unpacked'))
    const KernelClass = await loadSingleHostKernelClass(root)
    const inventory = loadV2Inventory()

    const result = await rehearseProfileLifecycle(profileKind, {
      outDir: join(root, 'run'),
      vsixInfo,
      KernelClass,
      inventory,
    })

    assert.equal(result.topologyAfterUpgrade, 'single-host-clean')
    assert.equal(result.topologyAfterReUpgrade, 'single-host-clean')
    assert.equal(result.baselineRestoredByteForByte, true)
    assert.equal(result.tamperedBackupRejected, true)
    assert.equal(result.interruptedAndRecovered, true)
    assert.equal(result.kernelCheck.startupLoadedCount, 0)
    assert.equal(result.kernelCheck.startupSecretProbeCount, 0)
    assert.equal(result.kernelCheck.registeredModules, 18)
    assert.equal(result.kernelReCheck.startupLoadedCount, 0)
    assert.ok(result.retainedPostUpgradeFileCount > result.restoredBaselineFileCount)

    if (profileKind !== 'blank-fresh') {
      assert.ok(result.coexistenceCheck.unguardedCollisions > 0)
      assert.equal(result.coexistenceCheck.guardedOk, true)
    }

    // Verify candidate vs v2.0.0 extension count contrast
    assert.equal(result.contrastExtensionCount.v210SingleHost, 1)
    if (profileKind === 'v2-legacy-full-18') {
      assert.equal(result.contrastExtensionCount.v2LegacyInstalled, 18)
    } else if (profileKind === 'v2-legacy-minimal') {
      assert.equal(result.contrastExtensionCount.v2LegacyInstalled, 13)
    } else if (profileKind === 'v2-legacy-custom-partial') {
      assert.equal(result.contrastExtensionCount.v2LegacyInstalled, 17)
      // Confirm custom-partial preserved unichem & unidata disabled across upgrade & re-upgrade
      const finalScan = await scanExtensionsEnvironment({
        extensionsDir: join(root, 'run', 'reupgraded', 'extensions'),
        userDataDir: join(root, 'run', 'reupgraded', 'user-data'),
        workspaceStorageDir: join(root, 'run', 'reupgraded', 'user-data', 'User', 'workspaceStorage', 'ws-isolated'),
        inventory,
      })
      const finalPlan = detectUpgradeConflicts(finalScan, { inventory })
      assert.equal(finalPlan.moduleChoices.unichem.enabled, false)
      assert.equal(finalPlan.moduleChoices.unidata.enabled, false)
    }
  })
}

test('4. dual-engine bidirectional transfer, preview/cancel, redelivery, 409/CONFLICT, and mid-flight disconnect reconciliation', { timeout: 60000 }, async (t) => {
  const root = makeTempDir(t, 'union-97-bidir-')
  const res = await rehearseDualEngineBidirectionalAndDisconnect({ outDir: root })
  assert.equal(res.status, 'verified')
  assert.equal(res.selectionVerified, true)
  assert.equal(res.standaloneArtifactOfflineVerified, true)
  assert.equal(res.previewCancelZeroWrites, true)
  assert.equal(res.redeliveryIdempotent, true)
  assert.equal(res.conflict409Verified, true)
  assert.equal(res.disconnectDataEngineConverged, true)
  assert.equal(res.disconnectFlowEngineConverged, true)
  assert.equal(res.receiptsPersisted, 3)
  assert.equal(res.auditSanitized, true)
})

test('5. end-to-end runIsolatedSystemRehearsal CLI report generation & sanitization', { timeout: 90000 }, async (t) => {
  const root = makeTempDir(t, 'union-97-full-')
  const outDir = join(root, 'rehearsal-out')
  const { report } = await runIsolatedSystemRehearsal({ outDir })
  assert.equal(report.status, 'verified')
  assert.equal(report.profiles.length, 4)
  assert.equal(report.bidirectional.status, 'verified')
  const written = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'))
  assert.deepEqual(written, report)
  // Verify no personal tokens or keys leak in report
  assert.doesNotMatch(JSON.stringify(written), /sk-legacy|sk-secret|ghp_/)
})
