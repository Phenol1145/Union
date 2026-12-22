import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PLATFORM_MATRIX_SCHEMA_VERSION,
  SUPPORTED_PLATFORM_IDS,
  PLATFORM_ENVIRONMENT_IDS,
  PLATFORM_TARGETS,
  PLATFORM_ENVIRONMENT_PROFILES,
  UNSUPPORTED_PLATFORM_CATALOG,
  CI_CAPABILITY_MATRIX,
  PlatformContractError,
  isSupportedPlatformId,
  isSupportedEnvironmentId,
  getPlatformTarget,
  getEnvironmentProfile,
  validatePlatformTarget,
  validateRuntimeProvenance,
  validatePlatformPath,
  validatePermissionAssertion,
  classifyCiCapability,
  assertCiResultSemantics,
  buildCiGroupsPlatformMatrix,
} from '../dist/platformMatrix.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const readJson = rel => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'))

test('platform matrix freezes all 4 targets, 5 environment profiles, and explicit unsupported catalog', () => {
  assert.equal(PLATFORM_MATRIX_SCHEMA_VERSION, 1)
  assert.deepEqual([...SUPPORTED_PLATFORM_IDS], [
    'macos-arm64',
    'macos-x64',
    'windows-x64',
    'linux-x64',
  ])
  assert.deepEqual([...PLATFORM_ENVIRONMENT_IDS], [
    'macos-arm64:desktop',
    'macos-x64:desktop',
    'windows-x64:desktop',
    'linux-x64:desktop',
    'linux-x64:headless',
  ])

  assert.equal(Object.isFrozen(PLATFORM_TARGETS), true)
  assert.equal(Object.isFrozen(PLATFORM_ENVIRONMENT_PROFILES), true)
  assert.equal(Object.isFrozen(UNSUPPORTED_PLATFORM_CATALOG), true)
  assert.equal(Object.isFrozen(CI_CAPABILITY_MATRIX), true)

  for (const id of SUPPORTED_PLATFORM_IDS) {
    assert.equal(isSupportedPlatformId(id), true)
    const target = getPlatformTarget(id)
    assert.equal(target.platformId, id)
    assert(target.displayModes.length >= 1)
  }

  for (const envId of PLATFORM_ENVIRONMENT_IDS) {
    assert.equal(isSupportedEnvironmentId(envId), true)
    const profile = getEnvironmentProfile(envId)
    assert.equal(profile.environmentId, envId)
    assert.equal(profile.minEnvironment.requiredNodeMajor, 24)
    assert.equal(profile.runtimeProvenance.archMatchRequired, true)
    assert.equal(profile.runtimeProvenance.allowBinaryRenameSpoof, false)
    assert.equal(profile.lifecycle.headlessDaemonSupported, true)
    assert.equal(profile.permissionsContract.keychainDependency, 'never-required')
    assert.equal(profile.rollbackContract.registryDatabase, 'installed.sqlite')
  }

  // macos-x64 must stay marked as unverified in default CI until Intel runner / host evidence exists
  const macX64 = getPlatformTarget('macos-x64')
  assert.equal(macX64.supportTier, 'secondary-unverified-ci')
  assert.equal(macX64.ciRunner, null)
  assert.equal(macX64.ciIncludedInDefaultMatrix, false)
})

test('validatePlatformTarget accepts valid targets and distinguishes linux desktop vs headless', () => {
  const macArm = validatePlatformTarget({
    os: 'darwin',
    arch: 'arm64',
    displayMode: 'desktop',
    osVersion: '14.5.0',
    nodeMajor: 24,
    binaryArch: 'arm64',
  })
  assert.equal(macArm.environmentId, 'macos-arm64:desktop')
  assert.equal(macArm.openHandler.urlOpenCommand, '/usr/bin/open')
  assert.equal(macArm.permissionsContract.model, 'posix-mode')

  const macIntel = validatePlatformTarget({
    os: 'macos',
    arch: 'x64',
    osVersion: '13.6',
    nodeMajor: 24,
    binaryArch: 'x64',
  })
  assert.equal(macIntel.environmentId, 'macos-x64:desktop')
  assert.equal(macIntel.runtimeProvenance.executableFormat, 'Mach-O-x86_64')

  const win = validatePlatformTarget({
    os: 'win32',
    arch: 'x64',
    osVersion: '10.0.22631',
    nodeMajor: 24,
    binaryArch: 'x64',
  })
  assert.equal(win.environmentId, 'windows-x64:desktop')
  assert.equal(win.lifecycle.posixShellAvailable, false)
  assert.equal(win.lifecycle.nonPosixWrapperRequired, true)
  assert.equal(win.permissionsContract.model, 'windows-acl')
  assert.equal(win.permissionsContract.posixMaskAssertionApplicable, false)
  assert.equal(win.rollbackContract.readOnlyFdFsyncSupported, false)

  const linuxHeadless = validatePlatformTarget({
    os: 'linux',
    arch: 'x64',
    displayMode: 'headless',
    osVersion: '6.8.0',
    nodeMajor: 24,
    binaryArch: 'x64',
  })
  assert.equal(linuxHeadless.environmentId, 'linux-x64:headless')
  assert.equal(linuxHeadless.openHandler.supported, false)
  assert.equal(linuxHeadless.openHandler.urlOpenCommand, null)
  assert.equal(linuxHeadless.directories.desktopEntryDir, null)

  const linuxDesktop = validatePlatformTarget({
    os: 'linux',
    arch: 'x64',
    displayMode: 'desktop',
    osVersion: '5.15.0',
    nodeMajor: 24,
    binaryArch: 'x64',
  })
  assert.equal(linuxDesktop.environmentId, 'linux-x64:desktop')
  assert.equal(linuxDesktop.openHandler.supported, true)
  assert.equal(linuxDesktop.openHandler.urlOpenCommand, 'xdg-open')
})

test('negative: rejects unsupported architectures, OSes, arch spoofing, low OS version, and missing Node 24', () => {
  for (const badTarget of [
    { os: 'linux', arch: 'arm64' },
    { os: 'win32', arch: 'arm64' },
    { os: 'darwin', arch: 'ia32' },
    { os: 'linux', arch: 'riscv64' },
  ]) {
    assert.throws(
      () => validatePlatformTarget(badTarget),
      err => err instanceof PlatformContractError && err.code === 'UNSUPPORTED_ARCHITECTURE',
    )
  }

  assert.throws(
    () => validatePlatformTarget({ os: 'freebsd', arch: 'x64' }),
    err => err instanceof PlatformContractError && err.code === 'UNSUPPORTED_PLATFORM',
  )

  // Anti-rename-spoof: never allow arm64 binary to masquerade as macos-x64
  assert.throws(
    () => validatePlatformTarget({ os: 'darwin', arch: 'x64', binaryArch: 'arm64', nodeMajor: 24 }),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  // Below minimum OS version
  assert.throws(
    () => validatePlatformTarget({ os: 'darwin', arch: 'arm64', osVersion: '12.7.0', nodeMajor: 24 }),
    err => err instanceof PlatformContractError && err.code === 'MIN_OS_VERSION_NOT_MET',
  )
  assert.throws(
    () => validatePlatformTarget({ os: 'win32', arch: 'x64', osVersion: '10.0.17763', nodeMajor: 24 }),
    err => err instanceof PlatformContractError && err.code === 'MIN_OS_VERSION_NOT_MET',
  )

  // Missing / wrong Node runtime
  assert.throws(
    () => validatePlatformTarget({ os: 'linux', arch: 'x64', nodeMajor: 20 }),
    err => err instanceof PlatformContractError && err.code === 'MISSING_RUNTIME',
  )

  // Unsupported display mode
  assert.throws(
    () => validatePlatformTarget({ os: 'win32', arch: 'x64', displayMode: 'headless' }),
    err => err instanceof PlatformContractError && err.code === 'UNSUPPORTED_DISPLAY_MODE',
  )
})

test('validateRuntimeProvenance enforces native binary format, sha256, signature, and Node license', () => {
  const validDigest = 'a'.repeat(64)
  const verified = validateRuntimeProvenance({
    platformId: 'macos-arm64',
    executableFormat: 'Mach-O-arm64',
    binaryArch: 'arm64',
    nodeVersion: '24.14.1',
    distributionMode: 'portable-bundled-node24',
    sha256: validDigest,
    signatureVerified: true,
    nodeLicensePresent: true,
  })
  assert.equal(verified.platformId, 'macos-arm64')

  assert.throws(
    () => validateRuntimeProvenance({
      platformId: 'macos-x64',
      executableFormat: 'Mach-O-arm64',
      binaryArch: 'x64',
      nodeVersion: '24.14.1',
      distributionMode: 'portable-bundled-node24',
      sha256: validDigest,
      signatureVerified: true,
      nodeLicensePresent: true,
    }),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  assert.throws(
    () => validateRuntimeProvenance({
      platformId: 'windows-x64',
      executableFormat: 'PE32+-x86_64',
      binaryArch: 'x64',
      nodeVersion: '22.14.0',
      distributionMode: 'portable-bundled-node24',
      sha256: validDigest,
      signatureVerified: true,
      nodeLicensePresent: true,
    }),
    err => err instanceof PlatformContractError && err.code === 'MISSING_RUNTIME',
  )

  assert.throws(
    () => validateRuntimeProvenance({
      platformId: 'linux-x64',
      executableFormat: 'ELF64-x86_64',
      binaryArch: 'x64',
      nodeVersion: '24.14.1',
      distributionMode: 'portable-bundled-node24',
      sha256: validDigest,
      signatureVerified: false,
      nodeLicensePresent: true,
    }),
    err => err instanceof PlatformContractError && err.code === 'INVALID_RUNTIME_PROVENANCE',
  )

  assert.throws(
    () => validateRuntimeProvenance({
      platformId: 'linux-x64',
      executableFormat: 'ELF64-x86_64',
      binaryArch: 'x64',
      nodeVersion: '24.14.1',
      distributionMode: 'portable-bundled-node24',
      sha256: validDigest,
      signatureVerified: true,
      nodeLicensePresent: false,
    }),
    err => err instanceof PlatformContractError && err.code === 'INVALID_RUNTIME_PROVENANCE',
  )
})

test('validatePlatformPath allows non-ASCII/space user dirs while rejecting traversal, reserved names, bad UTF-16, and case collisions', () => {
  // Positive: spaces & non-ASCII across all platforms
  assert.equal(
    validatePlatformPath('macos-arm64', '/tmp/Union 测试目录/with space/.union', { kind: 'user-path' }),
    '/tmp/Union 测试目录/with space/.union',
  )
  assert.equal(
    validatePlatformPath('windows-x64', 'C:\\Users\\测试 用户\\AppData\\Local\\Union', { kind: 'user-path' }),
    'C:\\Users\\测试 用户\\AppData\\Local\\Union',
  )
  assert.equal(
    validatePlatformPath('linux-x64', 'bin/entry.mjs', { kind: 'relative-artifact', existingPaths: ['bin/worker.mjs'] }),
    'bin/entry.mjs',
  )

  // Negative: traversal, NUL, lone surrogate, Windows reserved device names, trailing dot, case collision
  for (const [platformId, badPath, kind, expectedCode] of [
    ['linux-x64', '../etc/passwd', 'relative-artifact', 'INVALID_PATH'],
    ['macos-arm64', '/abs/path.js', 'relative-artifact', 'INVALID_PATH'],
    ['linux-x64', 'bin/CON.mjs', 'relative-artifact', 'INVALID_PATH'],
    ['windows-x64', 'C:\\tmp\\nul.txt', 'user-path', 'INVALID_PATH'],
    ['macos-arm64', 'bin/bad.\0js', 'relative-artifact', 'INVALID_PATH'],
    ['linux-x64', 'bin/bad\uD800.js', 'relative-artifact', 'INVALID_PATH'],
    ['macos-arm64', 'bin/file.', 'relative-artifact', 'INVALID_PATH'],
  ]) {
    assert.throws(
      () => validatePlatformPath(platformId, badPath, { kind }),
      err => err instanceof PlatformContractError && err.code === expectedCode,
    )
  }

  assert.throws(
    () => validatePlatformPath('linux-x64', 'Bin/Entry.mjs', {
      kind: 'relative-artifact',
      existingPaths: ['bin/entry.mjs'],
    }),
    err => err instanceof PlatformContractError && err.code === 'CASE_COLLISION',
  )
})

test('validatePermissionAssertion enforces POSIX modes on macOS/Linux and ACLs on Windows', () => {
  assert.deepEqual(
    validatePermissionAssertion('macos-arm64', { kind: 'posix-mode', mode: 0o100600, role: 'private-file' }),
    { status: 'passed', model: 'posix-mode' },
  )
  assert.deepEqual(
    validatePermissionAssertion('linux-x64', { kind: 'posix-mode', mode: 0o40700, role: 'private-dir' }),
    { status: 'passed', model: 'posix-mode' },
  )
  assert.deepEqual(
    validatePermissionAssertion('windows-x64', {
      kind: 'windows-acl',
      ownerMatchesCurrentUser: true,
      inheritanceDisabled: true,
      foreignPrincipalsCount: 0,
    }),
    { status: 'passed', model: 'windows-acl' },
  )

  // Negative: POSIX chmod assertion on Windows is NOT_APPLICABLE_ASSERTION (must not silently pass!)
  assert.throws(
    () => validatePermissionAssertion('windows-x64', { kind: 'posix-mode', mode: 0o600, role: 'private-file' }),
    err =>
      err instanceof PlatformContractError &&
      err.code === 'NOT_APPLICABLE_ASSERTION' &&
      err.details.applicabilityStatus === 'not_applicable',
  )

  // Negative: Windows ACL assertion on Linux is NOT_APPLICABLE_ASSERTION
  assert.throws(
    () => validatePermissionAssertion('linux-x64', {
      kind: 'windows-acl',
      ownerMatchesCurrentUser: true,
      inheritanceDisabled: true,
      foreignPrincipalsCount: 0,
    }),
    err => err instanceof PlatformContractError && err.code === 'NOT_APPLICABLE_ASSERTION',
  )

  // Negative: insecure POSIX mode or insecure Windows ACL
  assert.throws(
    () => validatePermissionAssertion('macos-arm64', { kind: 'posix-mode', mode: 0o644, role: 'private-file' }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
  assert.throws(
    () => validatePermissionAssertion('windows-x64', {
      kind: 'windows-acl',
      ownerMatchesCurrentUser: true,
      inheritanceDisabled: false,
      foreignPrincipalsCount: 0,
    }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
  assert.throws(
    () => validatePermissionAssertion('windows-x64', {
      kind: 'windows-acl',
      ownerMatchesCurrentUser: true,
      inheritanceDisabled: true,
      foreignPrincipalsCount: 2,
    }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
})

test('CI capability matrix separates required vs not_applicable vs unsupported and blocks false greens', () => {
  const matrix = buildCiGroupsPlatformMatrix()
  assert.equal(matrix.schemaVersion, 1)
  assert.equal(matrix.supportedPlatforms.length, 4)
  assert.equal(matrix.environments.length, 5)

  // Headless Linux GUI checks are not_applicable, while headless daemon is required
  const headlessGui = classifyCiCapability('gui-open-handler-and-desktop-entry', 'linux-x64:headless')
  assert.equal(headlessGui.status, 'not_applicable')
  const headlessWindow = classifyCiCapability('desktop-workbench-gui-window', 'linux-x64:headless')
  assert.equal(headlessWindow.status, 'not_applicable')
  const headlessDaemon = classifyCiCapability('unigateway-headless-daemon', 'linux-x64:headless')
  assert.equal(headlessDaemon.status, 'required')

  // Desktop Linux GUI checks are required
  assert.equal(classifyCiCapability('gui-open-handler-and-desktop-entry', 'linux-x64:desktop').status, 'required')

  // Windows POSIX checks are not_applicable with explicit replacement capabilities
  const winSignals = classifyCiCapability('engine-host-posix-signals', 'windows-x64:desktop')
  assert.equal(winSignals.status, 'not_applicable')
  assert.equal(winSignals.replacementCapabilityId, 'windows-nonposix-process-lifecycle')
  assert.equal(classifyCiCapability('windows-nonposix-process-lifecycle', 'windows-x64:desktop').status, 'required')

  // Unsupported architecture returns unsupported
  const armLinux = classifyCiCapability('platform-contracts', 'linux-arm64')
  assert.equal(armLinux.status, 'unsupported')

  // Positive CI result semantics
  assert.deepEqual(
    assertCiResultSemantics({
      capabilityId: 'gui-open-handler-and-desktop-entry',
      environmentId: 'linux-x64:headless',
      status: 'not_applicable',
      passed: false,
      reason: 'Headless Linux has no DISPLAY',
    }),
    {
      capabilityId: 'gui-open-handler-and-desktop-entry',
      environmentId: 'linux-x64:headless',
      status: 'not_applicable',
      passed: false,
      reason: 'Headless Linux has no DISPLAY',
    },
  )

  // Negative: not_applicable / unsupported / skipped / pending / failed with passed=true MUST fail
  for (const badStatus of ['not_applicable', 'unsupported', 'pending', 'skipped', 'cancelled', 'failed']) {
    assert.throws(
      () => assertCiResultSemantics({
        capabilityId: 'gui-open-handler-and-desktop-entry',
        environmentId: 'linux-x64:headless',
        status: badStatus,
        passed: true,
        reason: 'synthetic false green',
      }),
      err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
    )
  }

  assert.throws(
    () => assertCiResultSemantics({
      capabilityId: 'platform-contracts',
      environmentId: 'linux-arm64',
      status: 'passed',
      passed: true,
    }),
    err => err instanceof PlatformContractError && err.code === 'UNSUPPORTED_PLATFORM',
  )
})

test('live repo consistency: scripts/ci/groups.json aligns with platform matrix targets and notApplicableReasons', () => {
  const groupsManifest = readJson('scripts/ci/groups.json')
  for (const [id, ciPlat] of Object.entries(groupsManifest.platforms)) {
    const target = getPlatformTarget(id)
    assert.equal(ciPlat.os, target.os)
    assert.equal(ciPlat.arch, target.arch)
    assert.equal(ciPlat.runner, target.ciRunner)
    assert.equal(target.ciIncludedInDefaultMatrix, true)
    const profile = getEnvironmentProfile(target.defaultEnvironmentId)
    assert.equal(ciPlat.posix, profile.lifecycle.posixShellAvailable)
  }

  // macos-x64 is intentionally NOT in groupsManifest.platforms yet until Intel runner/host is available
  assert.equal(Object.hasOwn(groupsManifest.platforms, 'macos-x64'), false)

  // Check alignment on shared POSIX-restricted checks in groups.json
  const coreChecks = new Map(groupsManifest.groups['basic/core'].checks.map(c => [c.id, c]))
  const pluginChecks = new Map(groupsManifest.groups['basic/plugins'].checks.map(c => [c.id, c]))

  for (const checkId of [
    'engine-host-posix-signals',
    'gateway-packages-posix-recovery',
  ]) {
    const ciCheck = coreChecks.get(checkId)
    assert(ciCheck, `missing ${checkId} in scripts/ci/groups.json`)
    assert.equal(ciCheck.platforms.includes('windows-x64'), false)
    assert.equal(typeof ciCheck.notApplicableReasons['windows-x64'], 'string')
    assert.equal(classifyCiCapability(checkId, 'windows-x64:desktop').status, 'not_applicable')
  }

  const standalonePosix = pluginChecks.get('operation-entries-standalone-posix')
  assert(standalonePosix)
  assert.equal(standalonePosix.platforms.includes('windows-x64'), false)
  assert.equal(classifyCiCapability('operation-entries-standalone-posix', 'windows-x64:desktop').status, 'not_applicable')
})
