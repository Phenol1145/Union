import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  assertCiResultSemantics,
  classifyCiCapability,
  validatePlatformPath,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { createPackageManager } from '../../../../packages/gateway-packages/src/index.mjs'
import { beginUpdate, recoverLocal } from '../../../../packages/gateway-packages/src/recover.mjs'
import {
  assertMacosUserPathAndPermissions,
  createIsolatedMacosInstall,
  extractThinMachOSlice,
  inspectMachOBinary,
  inspectMacosSigningAndGatekeeper,
  probeMacosHost,
  probeMacosRuntimeArch,
  rehearseArchMatrixAndRosetta,
  rehearseDualInstanceAndCrashRecovery,
  rehearseInterruptedUpgradeAndRollback,
  rehearseNoLeanDegradation,
  rehearseSleepWakeReconnect,
  rehearseUserInstallAndNoTerminalReopen,
  runMacosFullRehearsal,
  verifyMacosBinaryProvenance,
} from './index.mjs'

const IS_MACOS = process.platform === 'darwin'

function tempDir(t, prefix = 'union-macos-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('macos host probe, Mach-O provenance, signing status, and honest arm64/x64 reporting', { skip: IS_MACOS ? false : 'macOS-only check' }, async t => {
  const root = tempDir(t)
  const result = await rehearseArchMatrixAndRosetta({ rootDir: root })

  assert.equal(result.host.os, 'darwin')
  assert.equal(result.host.nodeMajor, 24)
  assert.equal(result.arm64.status, 'real-tested')
  assert.equal(result.arm64.nativeHardware, true)
  assert.equal(result.arm64.observed.arch, 'arm64')

  // Negative check: spoofing arm64 thin binary as macos-x64 MUST fail with ARCH_MISMATCH.
  assert.equal(result.spoofRejectedCode, 'ARCH_MISMATCH')

  // Critical honesty rule: on Apple Silicon host, native Intel hardware MUST remain explicitly unverified.
  if (result.host.arch === 'arm64') {
    assert.equal(result.x64.daemon.nativeIntelHardware, 'unverified')
    if (result.host.rosetta2Available && inspectMachOBinary(process.execPath).hasX64) {
      assert.equal(result.x64.daemon.executed, true)
      assert.equal(result.x64.daemon.status, 'rosetta2-translated')
      assert.equal(result.x64.daemon.machFormat, 'Mach-O-x86_64')
      assert.equal(result.x64.daemon.stopped, true)
    } else {
      assert.equal(result.x64.probe.status, 'not-run')
    }
  }

  // Code-signing / notarization inspection runs without disabling Gatekeeper or using release keys.
  assert.equal(typeof result.signingInfo.codeSigned, 'boolean')
  assert.equal(typeof result.signingInfo.notarized, 'boolean')

  // Synthetic unsigned shell wrapper inspection must truthfully report codeSigned: false, notarized: false.
  const unsignedWrapper = join(root, 'unsigned.command')
  writeFileSync(unsignedWrapper, '#!/bin/sh\necho ok\n', { mode: 0o755 })
  const wrapperSign = inspectMacosSigningAndGatekeeper(unsignedWrapper)
  assert.equal(wrapperSign.codeSigned, false)
  assert.equal(wrapperSign.notarized, false)
})

test('macOS path encoding (Chinese/spaces), APFS case-collision, POSIX perms, and false-green guards', { skip: IS_MACOS ? false : 'macOS-only check' }, t => {
  const root = tempDir(t)
  const validChineseSpace = join(root, '测试 目录', '工作区', 'Union 数据.sqlite')
  const checked = assertMacosUserPathAndPermissions({
    platformId: 'macos-arm64',
    userPath: validChineseSpace,
    dirMode: 0o700,
    fileMode: 0o600,
    execMode: 0o755,
  })
  assert.equal(checked.validatedPath, validChineseSpace)
  assert.equal(checked.dirPerm.status, 'passed')
  assert.equal(checked.filePerm.status, 'passed')
  assert.equal(checked.execPerm.status, 'passed')

  // Negative: APFS case-insensitive collision must reject.
  assert.throws(
    () => validatePlatformPath('macos-arm64', '测试 目录/WorkSpace/Doc.um', {
      kind: 'relative-artifact',
      existingPaths: ['测试 目录/workspace/doc.um'],
    }),
    { code: 'CASE_COLLISION' },
  )

  // Negative: 0o644 private file or Windows ACL on macOS must reject.
  assert.throws(
    () => assertMacosUserPathAndPermissions({
      platformId: 'macos-arm64',
      userPath: validChineseSpace,
      fileMode: 0o644,
    }),
    { code: 'INSECURE_PERMISSIONS' },
  )

  // Negative: marking unverified/skipped macos-x64 check as passed=true must throw FALSE_GREEN_STATUS.
  assert.throws(
    () => assertCiResultSemantics({
      capabilityId: 'native-runtime-provenance-check',
      environmentId: 'macos-x64:desktop',
      status: 'skipped',
      passed: true,
      reason: 'invalid false green',
    }),
    { code: 'FALSE_GREEN_STATUS' },
  )

  const x64Class = classifyCiCapability('gui-open-handler-and-desktop-entry', 'macos-x64:desktop')
  assert.equal(x64Class.status, 'required')
})

test('user-dir install in Chinese/space path, no-terminal UniGateway.command reopen, and open fallback', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 30000 }, async t => {
  const root = tempDir(t)
  const res = await rehearseUserInstallAndNoTerminalReopen({ rootDir: root, arch: 'arm64' })
  assert.equal(res.passed, true)
  assert.equal(res.reopenedSameInstance, true)
  assert.equal(res.openFallback, 'print-loopback-json-url')
  assert.equal(res.stoppedCleanly, true)
})

test('dual-instance single-root lock, multi-root isolation, SIGKILL stale cleanup, and 0644 refusal', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 30000 }, async t => {
  const root = tempDir(t)
  const res = await rehearseDualInstanceAndCrashRecovery({ rootDir: root })
  assert.equal(res.passed, true)
  assert.equal(res.concurrentAlreadyRunningRejected, true)
  assert.equal(res.duplicateAlreadyRunningRejected, true)
  assert.equal(res.staleCleanedPreservedData, true)
  assert.equal(res.unsafePermissionsCode, 'UNSAFE_STATE')
})

test('sleep/wake reconnect (SIGSTOP/SIGCONT + endpoint bounce self-heal discovery)', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 30000 }, async t => {
  const root = tempDir(t)
  const res = await rehearseSleepWakeReconnect({ rootDir: root })
  assert.equal(res.passed, true)
  assert.equal(res.recoveredSamePid, true)
  assert.equal(res.discoveryHealed, true)
})

test('no-Lean degradation: clear diagnostic without crashing core storage/gateway', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 30000 }, async t => {
  const root = tempDir(t)
  const res = await rehearseNoLeanDegradation({ rootDir: root })
  assert.equal(res.passed, true)
  assert.equal(res.libraryAvailable, true)
  assert.equal(res.leanAvailable, false)
  assert.match(res.leanRecovery, /Lean/)
  assert.equal(res.healthStatus, 'degraded')
  assert.equal(res.torsionRejectedCode, 'NOT_FOUND')
})

test('interrupted upgrade recovery, tampered backup rejection, and v2->v1 rollback', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 40000 }, async t => {
  const root = tempDir(t)
  const res = await rehearseInterruptedUpgradeAndRollback({ rootDir: root })
  assert.equal(res.passed, true)
  assert.equal(res.interruptedRecoveryRestored, true)
  assert.equal(res.interruptedCopyPreserved, true)
  assert.equal(res.baselineDbSha256, res.restoredDbSha256)
  assert.equal(res.initialNoPreviousCode, 'NO_PREVIOUS')

  // Negative tamper check: modifying backup snapshot before recoverLocal must fail with BACKUP_CHANGED.
  const tamperRoot = join(root, 'tamper')
  const pkgRoot = join(tamperRoot, 'packages')
  const dbPath = join(tamperRoot, 'data.sqlite')
  mkdirSync(pkgRoot, { recursive: true, mode: 0o700 })
  const tamperDb = new DatabaseSync(dbPath)
  tamperDb.exec("CREATE TABLE t(x TEXT); INSERT INTO t VALUES ('v1');")
  tamperDb.close()

  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const entry = Buffer.from('export function createPlugins(){return []}\nexport function probe(){return {library:true}}')
  const sha256 = createHash('sha256').update(entry).digest('hex')
  const packages = ['1.0.0', '2.0.0'].map(version => ({
    manifest: { schemaVersion: 1, id: 'unidataengine', host: 'unidataengine', kind: 'runtime', version, platforms: ['*'], operations: [], dependencies: {}, conflicts: [] },
    files: [{ path: 'bin/entry.mjs', size: entry.length, sha256, executable: true }],
  }))
  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const bundle = Buffer.from(JSON.stringify({ catalog: { publisher: 't', payload, signature }, files: { [sha256]: entry.toString('base64') } }))

  const mgr = createPackageManager({ root: pkgRoot, keys: { t: publicKey.export({ type: 'spki', format: 'pem' }) } })
  const cat = await mgr.catalog(bundle)
  const p1 = mgr.plan(cat, [{ id: 'unidataengine', version: '1.0.0' }])
  await mgr.apply(p1, { confirm: p1.id })

  const p2 = mgr.plan(cat, [{ id: 'unidataengine', version: '2.0.0' }])
  const dl2 = await mgr.download(p2, { confirm: p2.id })
  const staged2 = mgr.stage(mgr.verify(dl2))
  const journal = beginUpdate(pkgRoot, p2, staged2.slots)
  journal.backup(dbPath)
  journal.close()

  assert.throws(() => recoverLocal(pkgRoot), { code: 'BUSY' })
  writeFileSync(join(pkgRoot, 'recovery', p2.id, 'before.sqlite'), 'TAMPERED_BACKUP')
  assert.throws(() => recoverLocal(pkgRoot, p2.id), { code: 'BACKUP_CHANGED' })
  mgr.discard(staged2)
  mgr.close()
})

test('full macOS target rehearsal report emits honest platform summary', { skip: IS_MACOS ? false : 'macOS-only check', timeout: 60000 }, async t => {
  const root = tempDir(t)
  const report = await runMacosFullRehearsal({ outDir: join(root, 'report-out') })
  assert.equal(report.issue, 142)
  assert.equal(report.reviewIssue, 116)
  assert.equal(report.platformSummary['macos-arm64'].status, 'real-tested')
  assert.equal(report.platformSummary['macos-x64'].nativeIntelHardware, 'unverified')
  assert.equal(report.signingAndNotarization.unionReleaseBundle.codeSigned, false)
  assert.equal(report.signingAndNotarization.unionReleaseBundle.notarized, false)
  const rawReport = readFileSync(join(root, 'report-out', 'macos-rehearsal-report.json'), 'utf8')
  assert.doesNotMatch(rawReport, /"secret"|"token":/)
})
