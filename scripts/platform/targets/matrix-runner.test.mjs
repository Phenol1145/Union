import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  PlatformContractError,
  assertCiResultSemantics,
  validatePlatformTarget,
  validateRuntimeProvenance,
} from '../../../packages/platform-contracts/dist/platformMatrix.js'
import {
  buildV2UpgradeApplicabilityTable,
  runPlatformCandidateMatrix,
  validateMatrixReportSemantics,
} from './matrix-runner.mjs'

function makeValidBaselineReport() {
  const candidateSha = '9'.repeat(40)
  const sha = 'a'.repeat(64)
  return {
    schemaVersion: 1,
    candidateSha,
    artifacts: {
      'unigateway-cli': { candidateSha, archiveSha256: sha },
      'unigateway-ui': { candidateSha, archiveSha256: sha },
      'union-workbench': { candidateSha, archiveSha256: sha },
    },
    ciResults: [
      assertCiResultSemantics({
        capabilityId: 'platform-contracts',
        environmentId: 'macos-arm64:desktop',
        status: 'passed',
        passed: true,
      }),
      assertCiResultSemantics({
        capabilityId: 'windows-nonposix-process-lifecycle',
        environmentId: 'windows-x64:desktop',
        status: 'skipped',
        passed: false,
        reason: 'requires windows-latest CI or Windows x64 hardware',
      }),
    ],
    targets: {
      'macos-arm64:desktop': {
        environmentId: 'macos-arm64:desktop',
        coverageClassification: 'tested',
        status: 'passed',
        passed: true,
        observedHost: { os: 'darwin', arch: 'arm64' },
        provenance: { executableFormat: 'Mach-O-arm64' },
      },
      'macos-x64:desktop': {
        environmentId: 'macos-x64:desktop',
        coverageClassification: 'uncovered',
        status: 'skipped',
        passed: false,
        rosetta2Status: 'rosetta2-translated',
        nativeIntelHardware: 'unverified-native-intel',
        observedHost: { os: 'darwin', arch: 'arm64' },
        provenance: { executableFormat: 'Mach-O-x86_64' },
      },
      'windows-x64:desktop': {
        environmentId: 'windows-x64:desktop',
        coverageClassification: 'uncovered',
        status: 'skipped',
        passed: false,
        observedHost: { os: 'darwin', arch: 'arm64' },
        provenance: { executableFormat: 'PE32+-x86_64' },
      },
      'linux-x64:desktop': {
        environmentId: 'linux-x64:desktop',
        coverageClassification: 'uncovered',
        status: 'skipped',
        passed: false,
        desktopGuiVerified: false,
        desktopGuiStatus: 'unverified-linux-desktop-gui',
        observedHost: { os: 'linux', arch: 'x64' },
        provenance: { executableFormat: 'ELF64-x86_64' },
      },
      'linux-x64:headless': {
        environmentId: 'linux-x64:headless',
        coverageClassification: 'container-tested',
        status: 'passed',
        passed: true,
        observedHost: { os: 'linux', arch: 'x64' },
        provenance: { executableFormat: 'ELF64-x86_64' },
      },
    },
  }
}

test('negative anti-false-green tests: rejects skipped/not_applicable/unsupported with passed=true and missing reasons', () => {
  assert.throws(
    () =>
      assertCiResultSemantics({
        capabilityId: 'windows-acl-credential-isolation',
        environmentId: 'windows-x64:desktop',
        status: 'skipped',
        passed: true,
        reason: 'must reject skipped+passed=true',
      }),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  assert.throws(
    () =>
      assertCiResultSemantics({
        capabilityId: 'engine-host-posix-signals',
        environmentId: 'windows-x64:desktop',
        status: 'not_applicable',
        passed: true,
        reason: 'must reject not_applicable+passed=true',
      }),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  assert.throws(
    () =>
      assertCiResultSemantics({
        capabilityId: 'platform-contracts',
        environmentId: 'linux-arm64',
        status: 'unsupported',
        passed: true,
        reason: 'must reject unsupported+passed=true',
      }),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  assert.throws(
    () =>
      assertCiResultSemantics({
        capabilityId: 'windows-nonposix-process-lifecycle',
        environmentId: 'windows-x64:desktop',
        status: 'skipped',
        passed: false,
      }),
    err => err instanceof PlatformContractError && err.code === 'INVALID_PLATFORM_CONTRACT',
  )
})

test('negative anti-spoofing tests: rejects spoofing macos-arm64 as macos-x64, fake green linux desktop, and mixed SHA', () => {
  // 1. Contract-level Mach-O-arm64 / arm64 spoofing as macos-x64 must fail ARCH_MISMATCH
  assert.throws(
    () =>
      validatePlatformTarget({
        os: 'darwin',
        arch: 'x64',
        nodeMajor: 24,
        binaryArch: 'arm64',
      }),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  assert.throws(
    () =>
      validateRuntimeProvenance({
        platformId: 'macos-x64',
        executableFormat: 'Mach-O-arm64',
        binaryArch: 'x64',
        nodeVersion: '24.14.1',
        distributionMode: 'portable-bundled-node24',
        sha256: 'b'.repeat(64),
        signatureVerified: true,
        nodeLicensePresent: true,
      }),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  // 2. Matrix report: spoofing macos-x64 with Mach-O-arm64 or marking macos-x64 passed on arm64 host must reject
  const spoofFormatReport = makeValidBaselineReport()
  spoofFormatReport.targets['macos-x64:desktop'].provenance.executableFormat = 'Mach-O-arm64'
  assert.throws(
    () => validateMatrixReportSemantics(spoofFormatReport),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  const spoofPassReport = makeValidBaselineReport()
  spoofPassReport.targets['macos-x64:desktop'].status = 'passed'
  spoofPassReport.targets['macos-x64:desktop'].passed = true
  assert.throws(
    () => validateMatrixReportSemantics(spoofPassReport),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  // 2b. Gate 2 regression: arm64 host claiming nativeIntelHardware='real-tested' to pass macos-x64 must reject
  const spoofArm64RealTested = makeValidBaselineReport()
  spoofArm64RealTested.targets['macos-x64:desktop'] = {
    ...spoofArm64RealTested.targets['macos-x64:desktop'],
    status: 'passed',
    passed: true,
    nativeIntelHardware: 'real-tested',
    observedHost: { os: 'darwin', arch: 'arm64' },
    provenance: { executableFormat: 'Mach-O-x86_64' },
  }
  assert.throws(
    () => validateMatrixReportSemantics(spoofArm64RealTested),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  // 2c. Non-darwin host or missing Mach-O-x86_64 provenance when macos-x64 claims passed must reject; real darwin x64 passes
  const spoofLinuxAsMacX64 = makeValidBaselineReport()
  spoofLinuxAsMacX64.targets['macos-x64:desktop'] = {
    ...spoofLinuxAsMacX64.targets['macos-x64:desktop'],
    status: 'passed',
    passed: true,
    nativeIntelHardware: 'real-tested',
    observedHost: { os: 'linux', arch: 'x64' },
    provenance: { executableFormat: 'Mach-O-x86_64' },
  }
  assert.throws(
    () => validateMatrixReportSemantics(spoofLinuxAsMacX64),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  const missingProvenanceMacX64 = makeValidBaselineReport()
  missingProvenanceMacX64.targets['macos-x64:desktop'] = {
    ...missingProvenanceMacX64.targets['macos-x64:desktop'],
    status: 'passed',
    passed: true,
    nativeIntelHardware: 'real-tested',
    observedHost: { os: 'darwin', arch: 'x64' },
    provenance: {},
  }
  assert.throws(
    () => validateMatrixReportSemantics(missingProvenanceMacX64),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  const realIntelPass = makeValidBaselineReport()
  realIntelPass.targets['macos-x64:desktop'] = {
    ...realIntelPass.targets['macos-x64:desktop'],
    coverageClassification: 'tested',
    status: 'passed',
    passed: true,
    nativeIntelHardware: 'real-tested',
    observedHost: { os: 'darwin', arch: 'x64' },
    provenance: { executableFormat: 'Mach-O-x86_64' },
  }
  assert.equal(validateMatrixReportSemantics(realIntelPass).candidateSha, '9'.repeat(40))

  // 3. Matrix report: unverified linux-x64:desktop marked passed=true must reject
  const fakeLinuxDesktop = makeValidBaselineReport()
  fakeLinuxDesktop.targets['linux-x64:desktop'].status = 'passed'
  fakeLinuxDesktop.targets['linux-x64:desktop'].passed = true
  assert.throws(
    () => validateMatrixReportSemantics(fakeLinuxDesktop),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  // 4. Matrix report: windows-x64:desktop marked passed=true on non-win32 host must reject
  const fakeWin = makeValidBaselineReport()
  fakeWin.targets['windows-x64:desktop'].status = 'passed'
  fakeWin.targets['windows-x64:desktop'].passed = true
  assert.throws(
    () => validateMatrixReportSemantics(fakeWin),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )

  // 5. Matrix report: mixed candidateSha across artifacts must reject
  const mixedShaReport = makeValidBaselineReport()
  mixedShaReport.artifacts['unigateway-ui'].candidateSha = '0'.repeat(40)
  assert.throws(
    () => validateMatrixReportSemantics(mixedShaReport),
    err => err instanceof PlatformContractError && err.code === 'INVALID_PLATFORM_CONTRACT',
  )

  // Valid baseline passes cleanly
  assert.equal(validateMatrixReportSemantics(makeValidBaselineReport()).candidateSha, '9'.repeat(40))
})

test('v2.0.0 upgrade applicability table separates compatibleDataImport from nativeInPlaceUpgrade', () => {
  const table = buildV2UpgradeApplicabilityTable()
  assert.equal(table['macos-arm64:desktop'].v2NativeReleaseAvailable, true)
  assert.equal(table['macos-arm64:desktop'].compatibleDataImport.status, 'applicable')
  assert.equal(table['macos-arm64:desktop'].nativeInPlaceUpgrade.status, 'applicable')

  assert.equal(table['windows-x64:desktop'].v2NativeReleaseAvailable, false)
  assert.equal(table['windows-x64:desktop'].compatibleDataImport.status, 'applicable')
  assert.equal(table['windows-x64:desktop'].nativeInPlaceUpgrade.status, 'not_applicable')

  assert.equal(table['linux-x64:headless'].v2NativeReleaseAvailable, false)
  assert.equal(table['linux-x64:headless'].compatibleDataImport.status, 'applicable')
  assert.equal(table['linux-x64:headless'].nativeInPlaceUpgrade.status, 'not_applicable')

  assert.equal(table['macos-x64:desktop'].nativeInPlaceUpgrade.status, 'unverified')
  assert.equal(table['linux-x64:desktop'].nativeInPlaceUpgrade.status, 'partial')
})

test('real cross-platform candidate matrix verifies macos-arm64, Docker linux-x64 headless, windows cross-platform logic, and honest uncovered targets', { timeout: 480_000 }, async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'union-matrix-145-test-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const reportPath = join(outDir, 'report.json')

  const { report, outPath, reportSha256 } = await runPlatformCandidateMatrix({
    out: reportPath,
    withDocker: true,
    withPlaywright: false,
  })

  assert.equal(outPath, reportPath)
  assert.equal(existsSync(reportPath), true)
  assert.match(reportSha256, /^[0-9a-f]{64}$/)
  assert.equal(
    createHash('sha256').update(readFileSync(reportPath)).digest('hex'),
    reportSha256,
  )

  assert.match(report.candidateSha, /^[0-9a-f]{40}$/)
  for (const name of ['unigateway-cli', 'unigateway-ui', 'union-workbench']) {
    assert.equal(report.artifacts[name].candidateSha, report.candidateSha)
    assert.match(report.artifacts[name].archiveSha256, /^[0-9a-f]{64}$/)
  }

  // linux-x64:headless verified inside real linux/amd64 Docker container
  const linuxHeadless = report.targets['linux-x64:headless']
  assert.equal(linuxHeadless.coverageClassification, 'container-tested')
  assert.equal(linuxHeadless.status, 'passed')
  assert.equal(linuxHeadless.passed, true)
  assert.equal(linuxHeadless.observedHost.os, 'linux')
  assert.equal(linuxHeadless.observedHost.arch, 'x64')
  assert.equal(linuxHeadless.containerChecks.linuxTest.exitCode, 0)
  assert.equal(linuxHeadless.containerChecks.onboardingTest.exitCode, 0)
  assert.equal(linuxHeadless.containerChecks.lifecyclePassed, true)
  assert.equal(linuxHeadless.containerChecks.splitVerifyPassed, true)
  assert.equal(linuxHeadless.containerChecks.headlessCliQuickstartUpgrade.passed, true)

  // windows-x64:desktop runs cross-platform logic locally and skips native win32 honestly
  const win = report.targets['windows-x64:desktop']
  assert.equal(win.coverageClassification, 'uncovered')
  assert.equal(win.status, 'skipped')
  assert.equal(win.passed, false)
  assert.equal(win.crossPlatformUnitSuite.passed, true)
  assert.ok(win.crossPlatformUnitSuite.pass >= 7)
  assert.ok(win.crossPlatformUnitSuite.skipped >= 3)
  assert.equal(win.nativeWin32Checks.cmdExe.status, 'skipped')
  assert.equal(win.nativeWin32Checks.cmdExe.passed, false)
  assert.equal(win.nativeWin32Checks.icaclsExe.status, 'skipped')
  assert.equal(win.nativeWin32Checks.taskkillExe.status, 'skipped')

  // macos-x64:desktop & linux-x64:desktop stay truthfully uncovered / not passed
  const macX64 = report.targets['macos-x64:desktop']
  assert.equal(macX64.coverageClassification, 'uncovered')
  assert.equal(macX64.status, 'skipped')
  assert.equal(macX64.passed, false)
  assert.equal(macX64.nativeIntelHardware, 'unverified-native-intel')

  const linuxDesktop = report.targets['linux-x64:desktop']
  assert.equal(linuxDesktop.coverageClassification, 'uncovered')
  assert.equal(linuxDesktop.status, 'skipped')
  assert.equal(linuxDesktop.passed, false)
  assert.equal(linuxDesktop.desktopGuiStatus, 'unverified-linux-desktop-gui')

  // macos-arm64:desktop real local checks
  const macArm = report.targets['macos-arm64:desktop']
  assert.equal(macArm.coverageClassification, 'tested')
  assert.equal(macArm.checks.combosMatrix.cellsPassed, 8)
  assert.equal(macArm.checks.onboarding.passed, true)
  assert.equal(macArm.checks.onboarding.gui.workbenchAvailable, true)
  assert.equal(macArm.checks.onboarding.gui.combination, 'cli-plus-ui-workbench')
  assert.equal(macArm.checks.splitPackagesHostTest.exitCode, 0)
  assert.equal(macArm.passed, true, `macos-arm64:desktop failed: ${macArm.reason}`)
})
