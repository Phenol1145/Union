import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  PlatformContractError,
  assertCiResultSemantics,
  classifyCiCapability,
  getEnvironmentProfile,
  validatePermissionAssertion,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import {
  getDaemonStatus,
  startConsole,
  stopDaemon,
} from '../../../../packages/gateway-console/src/index.mjs'
import { createPackageManager } from '../../../../packages/gateway-packages/src/index.mjs'
import { beginUpdate } from '../../../../packages/gateway-packages/src/recover.mjs'
import { install, offline, release, sandbox } from '../../../../packages/gateway-packages/test/fixtures.mjs'
import {
  PE_MACHINE_ARM64,
  PE_MACHINE_I386,
  WINDOWS_ENVIRONMENT_ID,
  WINDOWS_PLATFORM_ID,
  WindowsAclError,
  WindowsPathError,
  WindowsRecoveryError,
  assertCaseInsensitiveUniquePaths,
  assertWindowsAclCompliant,
  auditNonPosixScript,
  buildIcaclsLockdownArgs,
  buildTaskkillArgs,
  buildWindowsWorkerEnv,
  checkIsolatedAccountAccess,
  checkWindowsPathLength,
  createMockWindowsAclRunner,
  createSyntheticPeX64Header,
  durableCopyWindowsSafe,
  generateWindowsCmdLauncher,
  generateWindowsPs1Launcher,
  getCurrentWindowsIdentity,
  inspectPeBinaryFormat,
  inspectWindowsAcl,
  isWindowsPidAlive,
  lockDownWindowsPath,
  normalizeWindowsPathForComparison,
  openWindowsUrlOrFallback,
  parseIcaclsOutput,
  parseWhoamiCsvOutput,
  protectCredentialFileWindows,
  pruneRetiredSlotWindowsSafe,
  recoverWindowsWorkspace,
  resolveWindowsDirectories,
  restartWindowsDaemon,
  snapshotSqliteWindowsSafe,
  spawnDetachedWindowsDaemon,
  stopWindowsDaemon,
  terminateWindowsProcessTree,
  toExtendedLengthWindowsPath,
  validateWindowsPath,
  verifyWindowsRuntimeProvenance,
  writeWindowsLaunchers,
} from './index.mjs'

const IS_WIN32 = process.platform === 'win32'
const WIN32_ONLY_SKIP = IS_WIN32
  ? false
  : `Requires native Windows x64 (win32 / windows-latest CI); current host is ${process.platform}-${process.arch}`

const consoleBin = fileURLToPath(new URL('../../../../packages/gateway-console/bin/console.mjs', import.meta.url))

test('Windows platform contract alignment & CI anti-false-green classification', () => {
  const winProfile = getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID)
  assert.equal(winProfile.platformId, WINDOWS_PLATFORM_ID)
  assert.equal(winProfile.lifecycle.posixShellAvailable, false)
  assert.equal(winProfile.lifecycle.nonPosixWrapperRequired, true)
  assert.deepEqual([...winProfile.lifecycle.workerForkRequiredEnvVars], ['PATH', 'SystemRoot', 'COMSPEC', 'WINDIR'])
  assert.equal(winProfile.permissionsContract.model, 'windows-acl')
  assert.equal(winProfile.permissionsContract.posixMaskAssertionApplicable, false)
  assert.equal(winProfile.rollbackContract.readOnlyFdFsyncSupported, false)

  for (const winCap of [
    'windows-nonposix-process-lifecycle',
    'windows-acl-credential-isolation',
    'windows-locked-file-recovery',
  ]) {
    assert.equal(classifyCiCapability(winCap, 'windows-x64:desktop').status, 'required')
    assert.equal(classifyCiCapability(winCap, 'macos-arm64:desktop').status, 'not_applicable')
    assert.equal(classifyCiCapability(winCap, 'linux-x64:headless').status, 'not_applicable')
  }

  for (const posixCap of [
    'engine-host-posix-signals',
    'gateway-packages-posix-recovery',
    'gateway-console-posix-mode-bits',
  ]) {
    assert.equal(classifyCiCapability(posixCap, 'windows-x64:desktop').status, 'not_applicable')
  }

  assert.equal(classifyCiCapability('windows-nonposix-process-lifecycle', 'windows-arm64').status, 'unsupported')
  assert.equal(classifyCiCapability('windows-nonposix-process-lifecycle', 'windows-ia32').status, 'unsupported')

  // Negative: claiming POSIX mode bits suffice on Windows MUST throw NOT_APPLICABLE_ASSERTION
  assert.throws(
    () => validatePermissionAssertion('windows-x64', { kind: 'posix-mode', mode: 0o600, role: 'private-file' }),
    err => err instanceof PlatformContractError && err.code === 'NOT_APPLICABLE_ASSERTION',
  )

  // Negative: marking skipped/not_applicable Windows check as passed=true MUST throw FALSE_GREEN_STATUS
  assert.throws(
    () =>
      assertCiResultSemantics({
        capabilityId: 'windows-acl-credential-isolation',
        environmentId: 'windows-x64:desktop',
        status: 'skipped',
        passed: true,
        reason: 'must never fake pass on macOS',
      }),
    err => err instanceof PlatformContractError && err.code === 'FALSE_GREEN_STATUS',
  )
})

test('non-POSIX .cmd/.ps1 launchers contain zero POSIX shell dependencies and audit rejects /bin/sh, chmod, kill -9', t => {
  const base = mkdtempSync(join(tmpdir(), 'union-win-launcher 测试目录-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const written = writeWindowsLaunchers(base)
  assert.equal(written.length, 4)
  assert.equal(new Set(written.map(file => file.toLowerCase())).size, 4, 'launcher names collide on NTFS')
  for (const ext of ['cmd', 'ps1']) {
    assert.doesNotMatch(readFileSync(join(base, 'unigateway.' + ext), 'utf8'), /--with-ui/)
    assert.match(readFileSync(join(base, 'UniGateway-UI.' + ext), 'utf8'), /--with-ui/)
  }
  for (const file of written) {
    assert.equal(existsSync(file), true)
    const content = readFileSync(file, 'utf8')
    assert.equal(content.includes('\r\n'), true, `${file} must use CRLF line endings`)
    const kind = file.endsWith('.ps1') ? 'ps1' : 'cmd'
    const audit = auditNonPosixScript(content, kind)
    assert.equal(audit.ok, true, `${file} failed audit: ${audit.violations.join(', ')}`)
  }

  // Negative: --open without --with-ui rejected
  assert.throws(() => generateWindowsCmdLauncher({ withUi: false, open: true }), { code: 'UI_NOT_ATTACHED' })
  assert.throws(() => generateWindowsPs1Launcher({ withUi: false, open: true }), { code: 'UI_NOT_ATTACHED' })

  // Negative: POSIX markers must fail audit
  for (const badScript of [
    '#!/bin/sh\nexec "$ROOT/runtime/node" "$ROOT/bin/console.mjs" "$@"',
    '@echo off\r\nchmod 600 console.json\r\n"%~dp0\\runtime\\node.exe"',
    '@echo off\r\nkill -9 1234\r\n"%~dp0\\runtime\\node.exe"',
    '@echo off\r\n/usr/bin/open http://127.0.0.1:8080',
  ]) {
    const res = auditNonPosixScript(badScript, 'cmd')
    assert.equal(res.ok, false)
    assert.ok(res.violations.length > 0)
  }
})

test('Windows runtime PE32+ x64 provenance, worker env sanitization, and open handler fallback', async () => {
  const validPe = createSyntheticPeX64Header()
  const digest = createHash('sha256').update(validPe).digest('hex')
  const verified = verifyWindowsRuntimeProvenance({
    binaryBufferOrPath: validPe,
    nodeVersion: '24.14.1',
    distributionMode: 'portable-bundled-node24',
    sha256: digest,
    signatureVerified: true,
    nodeLicensePresent: true,
  })
  assert.equal(verified.platformId, 'windows-x64')
  assert.equal(verified.executableFormat, 'PE32+-x86_64')

  // Negative: anti-rename-spoof rejects Mach-O, ELF, ARM64 PE, and 32-bit x86 PE
  const macho = Buffer.alloc(128)
  macho.writeUInt32BE(0xcffaedfe, 0)
  const elf = Buffer.alloc(128)
  elf.writeUInt32BE(0x7f454c46, 0)
  for (const badBin of [
    macho,
    elf,
    createSyntheticPeX64Header(PE_MACHINE_ARM64),
    createSyntheticPeX64Header(PE_MACHINE_I386),
  ]) {
    assert.equal(inspectPeBinaryFormat(badBin).valid, false)
    assert.throws(
      () =>
        verifyWindowsRuntimeProvenance({
          binaryBufferOrPath: badBin,
          nodeVersion: '24.14.1',
          sha256: digest,
          signatureVerified: true,
          nodeLicensePresent: true,
        }),
      err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
    )
  }

  // Worker env preserves Winsock/cmd vars and strips secrets/NODE_OPTIONS
  const workerEnv = buildWindowsWorkerEnv({
    PATH: 'C:\\Windows\\System32',
    SystemRoot: 'C:\\Windows',
    COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
    WINDIR: 'C:\\Windows',
    TEMP: 'C:\\Temp',
    TMP: 'C:\\Temp',
    GH_TOKEN: 'secret-gh-token',
    NODE_OPTIONS: '--inspect',
    UNI_ADMIN_SECRET: 'should-be-stripped',
  })
  assert.equal(workerEnv.SystemRoot, 'C:\\Windows')
  assert.equal(workerEnv.COMSPEC, 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(workerEnv.WINDIR, 'C:\\Windows')
  assert.equal(workerEnv.PATH, 'C:\\Windows\\System32')
  assert.equal(workerEnv.GH_TOKEN, undefined)
  assert.equal(workerEnv.NODE_OPTIONS, undefined)
  assert.equal(workerEnv.UNI_ADMIN_SECRET, undefined)

  // Open handler: fallback on non-win32/headless, mocked win32 execution, and command-injection URL rejection
  const fallbackRes = await openWindowsUrlOrFallback('http://127.0.0.1:43210/#nonce123', { platform: 'darwin' })
  assert.equal(fallbackRes.opened, false)
  assert.equal(fallbackRes.fallback, 'print-loopback-json-url')

  const invoked = []
  const winOpenRes = await openWindowsUrlOrFallback('http://127.0.0.1:43210/#nonce123', {
    platform: 'win32',
    execFileImpl: async (bin, args) => {
      invoked.push([bin, args])
      return { stdout: '', stderr: '' }
    },
  })
  assert.equal(winOpenRes.opened, true)
  assert.deepEqual(invoked, [['cmd.exe', ['/d', '/c', 'start', '""', 'http://127.0.0.1:43210/#nonce123']]])

  await assert.rejects(
    openWindowsUrlOrFallback('http://127.0.0.1:43210/&calc.exe', { platform: 'win32' }),
    { code: 'INVALID_URL' },
  )
  await assert.rejects(
    openWindowsUrlOrFallback('https://evil.example/steal', { platform: 'win32' }),
    { code: 'INVALID_URL' },
  )
})

test('Windows path handling: case-insensitive collisions, spaces/non-ASCII, reserved names, and long paths', () => {
  // Positive: spaces, Chinese characters, UNC paths, and directory resolution
  assert.equal(
    validateWindowsPath('C:\\Users\\测试 用户\\AppData\\Local\\Union', { kind: 'user-path' }),
    'C:\\Users\\测试 用户\\AppData\\Local\\Union',
  )
  assert.equal(
    validateWindowsPath('\\\\fileserver\\union share\\工作区 2026\\console', { kind: 'user-path' }),
    '\\\\fileserver\\union share\\工作区 2026\\console',
  )

  const dirs = resolveWindowsDirectories({
    USERPROFILE: 'C:\\Users\\测试 用户',
    LOCALAPPDATA: 'C:\\Users\\测试 用户\\AppData\\Local',
    APPDATA: 'C:\\Users\\测试 用户\\AppData\\Roaming',
    TEMP: 'C:\\Users\\测试 用户\\AppData\\Local\\Temp',
  })
  assert.equal(dirs.consoleStateDir, join('C:\\Users\\测试 用户', '.union', 'console'))
  assert.equal(dirs.workbenchUserDataDir, join('C:\\Users\\测试 用户\\AppData\\Local', 'Union'))

  // Case-insensitive normalization & collision rejection
  assert.equal(
    normalizeWindowsPathForComparison('c:/Users/Alice/Union/Config.JSON'),
    normalizeWindowsPathForComparison('C:\\users\\alice\\union\\config.json'),
  )
  assert.throws(
    () =>
      validateWindowsPath('C:\\Users\\Alice\\Console.JSON', {
        kind: 'user-path',
        existingPaths: ['c:\\users\\alice\\console.json'],
      }),
    err => err instanceof PlatformContractError && err.code === 'CASE_COLLISION',
  )
  assert.throws(
    () => assertCaseInsensitiveUniquePaths(['bin/Entry.mjs', 'BIN/entry.mjs']),
    err => err instanceof PlatformContractError && err.code === 'CASE_COLLISION',
  )

  // Negative: reserved device names, trailing dots/spaces, illegal chars, traversal
  for (const bad of [
    'C:\\Users\\alice\\CON',
    'C:\\Users\\alice\\nul.json',
    'C:\\Users\\alice\\LPT1.log',
    'C:\\Users\\alice\\PRN',
    'C:\\Users\\alice\\bad.',
    'C:\\Users\\alice\\bad ',
    'C:\\Users\\alice\\bad<name>',
    'C:\\Users\\alice\\..\\secret',
  ]) {
    assert.throws(
      () => validateWindowsPath(bad, { kind: 'user-path' }),
      err => err instanceof WindowsPathError || err instanceof PlatformContractError,
      `Expected rejection for ${bad}`,
    )
  }

  // Long paths: > 259 without \\?\ fails; with \\?\ extended prefix passes; .. with \\?\ rejected
  const deepPath = `C:\\Users\\测试 用户\\${'a\\'.repeat(130)}state.json`
  assert.ok(deepPath.length > 260)
  assert.equal(checkWindowsPathLength(deepPath).ok, false)
  assert.throws(() => validateWindowsPath(deepPath, { kind: 'user-path' }), {
    code: 'PATH_TOO_LONG_WITHOUT_EXTENDED_PREFIX',
  })
  const extended = toExtendedLengthWindowsPath(deepPath)
  assert.equal(extended.startsWith('\\\\?\\C:\\'), true)
  assert.equal(validateWindowsPath(extended, { kind: 'user-path' }), extended)
  assert.equal(
    toExtendedLengthWindowsPath('\\\\fileserver\\share\\deep\\file.txt'),
    '\\\\?\\UNC\\fileserver\\share\\deep\\file.txt',
  )
  assert.throws(() => toExtendedLengthWindowsPath('C:\\Users\\alice\\..\\bob'), { code: 'INVALID_PATH' })
})

test('Windows ACL protection model: mocked icacls lockdown, isolated account denial, and negative rejection', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-win-acl 测试空间-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const currentUser = { account: 'WIN-TEST\\alice', sid: 'S-1-5-21-1111-2222-3333-1001' }
  const mock = createMockWindowsAclRunner({ currentUser })
  const secretPath = join(dir, 'console.json')

  const identity = await getCurrentWindowsIdentity({
    platform: 'win32', systemRoot: 'D:\\Windows',
    execFileImpl: async (file, args) => {
      assert.equal(file, 'D:\\Windows\\System32\\whoami.exe')
      assert.deepEqual(args, ['/user', '/fo', 'csv', '/nh'])
      return mock.execFileMock('whoami.exe', args)
    },
  })
  assert.equal(identity.sid, currentUser.sid)

  const protectedRes = await protectCredentialFileWindows(secretPath, JSON.stringify({ secret: 'ephemeral-test-only' }), {
    platform: 'win32-mock',
    execFileImpl: mock.execFileMock,
    identity: await getCurrentWindowsIdentity({ mockIdentity: currentUser }),
  })
  assert.equal(protectedRes.status, 'passed')
  assert.equal(protectedRes.model, 'windows-acl')
  assert.equal(protectedRes.executionMode, 'mocked-non-windows')
  assert.equal(protectedRes.inheritanceDisabled, true)
  assert.equal(protectedRes.foreignPrincipalsCount, 0)

  // Never publish the replacement or write its bytes before ACL verification.
  const before = readFileSync(secretPath)
  let checkedEmpty = false
  await assert.rejects(protectCredentialFileWindows(secretPath, 'replacement', {
    platform: 'win32-mock',
    identity: currentUser,
    execFileImpl: async (_, args) => {
      checkedEmpty = readFileSync(args[0]).length === 0
      throw new Error('mock lockdown failure')
    },
  }), /mock lockdown failure/)
  assert.equal(checkedEmpty, true)
  assert.deepEqual(readFileSync(secretPath), before)

  // Isolated foreign user & BUILTIN\Users MUST be denied
  const bobCheck = checkIsolatedAccountAccess({
    accessorAccount: 'WIN-TEST\\bob',
    accessorSid: 'S-1-5-21-1111-2222-3333-1002',
    aclReport: protectedRes,
  })
  assert.deepEqual(bobCheck, {
    allowed: false,
    code: 'ACCESS_DENIED',
    reason: 'ISOLATED_ACCOUNT_BLOCKED_BY_ACL',
  })

  const usersGroupCheck = checkIsolatedAccountAccess({
    accessorAccount: 'BUILTIN\\Users',
    accessorSid: 'S-1-5-32-545',
    aclReport: protectedRes,
  })
  assert.equal(usersGroupCheck.allowed, false)

  // Owner is allowed
  const ownerCheck = checkIsolatedAccountAccess({
    accessorAccount: currentUser.account,
    accessorSid: currentUser.sid,
    aclReport: protectedRes,
  })
  assert.equal(ownerCheck.allowed, true)

  // Negative: inherited ACL (I) or foreign principal MUST fail assertion
  const inheritedPath = join(dir, 'insecure-inherited.json')
  writeFileSync(inheritedPath, '{}')
  mock.seedInsecureAcl(inheritedPath, [
    { principal: currentUser.account, flags: '(I)(F)', inherited: true },
    { principal: 'BUILTIN\\Users', flags: '(I)(RX)', inherited: true },
  ])
  const insecureReport = await inspectWindowsAcl(inheritedPath, {
    platform: 'win32-mock',
    execFileImpl: mock.execFileMock,
    identity: currentUser,
  })
  assert.equal(insecureReport.inheritanceDisabled, false)
  assert.equal(insecureReport.foreignPrincipalsCount, 1)
  assert.throws(
    () => assertWindowsAclCompliant(insecureReport),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
  assert.equal(
    checkIsolatedAccountAccess({
      accessorAccount: 'WIN-TEST\\bob',
      accessorSid: 'S-1-5-21-1111-2222-3333-1002',
      aclReport: insecureReport,
    }).allowed,
    true,
  )

  // Negative: owner mismatch MUST fail
  assert.throws(
    () =>
      assertWindowsAclCompliant({
        ...protectedRes,
        ownerMatchesCurrentUser: false,
      }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )

  // Parsing real Windows whoami & icacls output formats
  assert.deepEqual(parseWhoamiCsvOutput('"WIN11-CI\\runneradmin","S-1-5-21-99-88-77-1001"\r\n'), {
    account: 'WIN11-CI\\runneradmin',
    sid: 'S-1-5-21-99-88-77-1001',
  })
  const parsedSample = parseIcaclsOutput(
    'C:\\Temp\\console.json WIN11-CI\\runneradmin:(F)\r\n' +
      '                      BUILTIN\\Users:(I)(RX)\r\n\r\n' +
      'Successfully processed 1 files; Failed processing 0 files\r\n',
    {
      targetPath: 'C:\\Temp\\console.json',
      currentAccount: 'WIN11-CI\\runneradmin',
      currentUserSid: 'S-1-5-21-99-88-77-1001',
    },
  )
  assert.equal(parsedSample.inheritanceDisabled, false)
  assert.equal(parsedSample.foreignPrincipalsCount, 1)
  assert.deepEqual(
    buildIcaclsLockdownArgs('C:\\Temp\\console.json', '*S-1-5-21-99-88-77-1001', {
      removePrincipals: ['BUILTIN\\Users'],
    }),
    ['C:\\Temp\\console.json', '/inheritance:r', '/grant:r', '*S-1-5-21-99-88-77-1001:F', '/remove', 'BUILTIN\\Users'],
  )

  // Negative: attempting native ACL inspection on non-win32 without mock throws NATIVE_WINDOWS_REQUIRED
  if (!IS_WIN32) {
    await assert.rejects(inspectWindowsAcl(secretPath), err => err instanceof WindowsAclError && err.code === 'NATIVE_WINDOWS_REQUIRED')
  }
})

test('Windows detached daemon lifecycle, non-ASCII/space state dir, duplicate lock, and process-tree cleanup', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-win-daemon 测试 状态-'))
  const stateDir = join(root, '状态 根目录', 'console')
  const taskDir = join(stateDir, 'data', 'unidataengine')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  chmodSync(stateDir, 0o700)
  mkdirSync(taskDir, { recursive: true, mode: 0o700 })
  const taskMarker = join(taskDir, 'keep.json')
  writeFileSync(taskMarker, JSON.stringify({ ok: true }), { mode: 0o600 })

  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* already stopped */
    }
    rmSync(root, { recursive: true, force: true })
  })

  // Start detached daemon in space + Chinese stateDir
  const started = await spawnDetachedWindowsDaemon({
    stateDir,
    entrypoint: consoleBin,
    env: {
      ...process.env,
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
      WINDIR: process.env.WINDIR || 'C:\\Windows',
    },
  })
  assert.equal(started.daemon, true)
  assert.equal(started.windowsHide, true)
  assert.equal(started.mode, 'headless')
  assert.equal(isWindowsPidAlive(started.pid), true)

  // Duplicate start on same stateDir MUST fail with ALREADY_RUNNING
  await assert.rejects(
    spawnDetachedWindowsDaemon({ stateDir, entrypoint: consoleBin }),
    { code: 'ALREADY_RUNNING' },
  )

  // Reconnect & query status
  const status = await getDaemonStatus(stateDir)
  assert.equal(status.running, true)
  assert.equal(status.pid, started.pid)

  // Restart replaces PID cleanly
  const restarted = await restartWindowsDaemon({ stateDir, entrypoint: consoleBin })
  assert.equal(restarted.restarted, true)
  assert.notEqual(restarted.pid, started.pid)
  assert.equal(isWindowsPidAlive(started.pid), false)
  assert.equal(isWindowsPidAlive(restarted.pid), true)
  assert.equal(restarted.verifiedStatus, 'ready')

  // Graceful stop cleans lock/pid/discovery and preserves data/
  const stopped = await stopWindowsDaemon(stateDir)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.method, 'ipc-daemon-stop')
  assert.equal(isWindowsPidAlive(restarted.pid), false)
  assert.equal(existsSync(join(stateDir, 'console.lock')), false)
  assert.equal(readFileSync(taskMarker, 'utf8'), JSON.stringify({ ok: true }))

  // Repeat stop fails non-zero (NOT_RUNNING)
  await assert.rejects(stopWindowsDaemon(stateDir), { code: 'NOT_RUNNING' })

  // Process-tree fallback test: taskkill /PID <pid> /T and /F invocation args (mocked on non-win32)
  assert.deepEqual(buildTaskkillArgs(4321, { tree: true, force: false }), ['/PID', '4321', '/T'])
  assert.deepEqual(buildTaskkillArgs(4321, { tree: true, force: true }), ['/PID', '4321', '/T', '/F'])

  const taskkillCalls = []
  let fakeAlive = true
  const treeResult = await terminateWindowsProcessTree(987654, {
    platform: 'win32',
    timeoutMs: 120,
    isPidAliveImpl: () => fakeAlive,
    execFileImpl: async (bin, args) => {
      taskkillCalls.push([bin, args])
      if (args.includes('/F')) fakeAlive = false
      return { stdout: '', stderr: '' }
    },
  })
  assert.equal(treeResult.stopped, true)
  assert.equal(treeResult.forced, true)
  assert.equal(treeResult.method, 'taskkill-tree-force')
  assert.deepEqual(taskkillCalls, [
    ['taskkill.exe', ['/PID', '987654', '/T']],
    ['taskkill.exe', ['/PID', '987654', '/T', '/F']],
  ])

  // Real uncooperative child process cleanup on host OS (proves timeout -> forced cleanup works)
  const stubbornChild = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { stdio: 'ignore' },
  )
  await new Promise(r => setTimeout(r, 80))
  assert.equal(isWindowsPidAlive(stubbornChild.pid), true)
  const killedReal = await terminateWindowsProcessTree(stubbornChild.pid, { timeoutMs: 150 })
  assert.equal(killedReal.stopped, true)
  assert.equal(killedReal.forced, true)
  assert.equal(isWindowsPidAlive(stubbornChild.pid), false)
})

test('Windows locked-file & unreleased SQLite WAL recovery fails closed on BUSY, preserves new data, and recovers on restart', async t => {
  const { root, directory, open, pack } = sandbox(t)
  const manager = open()
  t.after(() => manager.close())

  const pkg = v =>
    release('gateway', v, { host: 'unigateway' }, 'bin/unigateway.mjs', `console.log("win-gateway-${v}")`)
  await install(manager, pack(pkg('1.0.0')), 'gateway')
  const bundle = offline(pack(pkg('2.0.0')))
  const plan = manager.plan(await manager.catalog(bundle), [{ id: 'gateway' }])
  const candidate = manager.stage(manager.verify(await manager.download(plan, { confirm: plan.id })))

  // Create workspace SQLite database in space + Chinese directory with WAL mode enabled
  const wsDir = join(directory, '工作区 恢复测试')
  mkdirSync(wsDir, { recursive: true })
  const dbPath = join(wsDir, 'workspace.sqlite')
  {
    const db = new DatabaseSync(dbPath)
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1;
      CREATE TABLE records(kind TEXT PRIMARY KEY, body TEXT);
      INSERT INTO records VALUES ('revision','rev1'),('draft','旧草稿')`)
    db.close()
  }

  // Test durableCopyWindowsSafe (does not call fsyncSync on read-only fd)
  const copyTestPath = join(wsDir, 'durable-test.sqlite')
  durableCopyWindowsSafe(dbPath, copyTestPath)
  assert.equal(readFileSync(copyTestPath).length, readFileSync(dbPath).length)

  // Begin update & take backup snapshot, then simulate post-backup new data + interrupted upgrade
  const journal = beginUpdate(root, plan, candidate.slots)
  journal.backup(dbPath)
  journal.allowSwitch()
  manager.activate(candidate)
  journal.close()

  // Simulate post-upgrade write + UNRELEASED SQLite exclusive lock (like an open worker handle on Windows)
  const holderDb = new DatabaseSync(dbPath)
  holderDb.exec('BEGIN EXCLUSIVE')
  holderDb.exec('PRAGMA user_version=2')
  holderDb.exec("INSERT INTO records(kind,body) VALUES ('new-draft','保留我-Win')")
  // Keep exclusive transaction open (unreleased handle!)
  // NOTE: holderDb intentionally not committed/closed yet

  // 1) Recovery while handle is held MUST fail closed with BUSY and preserve BOTH before.sqlite & new data
  await assert.rejects(
    recoverWindowsWorkspace({ root, ownerPlan: plan.id, retryAttempts: 2, retryDelayMs: 20 }),
    err => err instanceof WindowsRecoveryError && err.code === 'BUSY',
  )
  // Verify pending_update is still present and before.sqlite was NOT removed
  assert.equal(existsSync(join(root, 'recovery', plan.id, 'before.sqlite')), true)

  // Close/commit the holder handle (simulating process exit before restart recovery)
  holderDb.exec('COMMIT')
  holderDb.close()

  // 2) Simulated Windows mandatory file lock (EBUSY) on workspace.sqlite MUST also fail closed with BUSY
  await assert.rejects(
    recoverWindowsWorkspace({
      root,
      ownerPlan: plan.id,
      isFileLocked: target => target === dbPath,
    }),
    err => err instanceof WindowsRecoveryError && err.code === 'BUSY',
  )

  // 3) Restart recovery after handle release succeeds, preserves new data in interrupted-*.sqlite, restores v1
  const recovered = await recoverWindowsWorkspace({
    root,
    ownerPlan: plan.id,
    drainWriters: async () => {},
  })
  assert.equal(recovered.restored, true)
  assert.ok(recovered.retained && existsSync(recovered.retained))

  // Verify live workspace.sqlite is cleanly back at v1
  {
    const restoredDb = new DatabaseSync(dbPath, { readOnly: true })
    assert.equal(restoredDb.prepare('PRAGMA user_version').get().user_version, 1)
    const rows = Object.fromEntries(restoredDb.prepare('SELECT * FROM records').all().map(r => [r.kind, r.body]))
    assert.deepEqual(rows, { revision: 'rev1', draft: '旧草稿' })
    restoredDb.close()
  }

  // Verify interrupted snapshot preserved v2 + '保留我-Win' (zero new-data loss!)
  {
    const preservedDb = new DatabaseSync(recovered.retained, { readOnly: true })
    assert.equal(preservedDb.prepare('PRAGMA user_version').get().user_version, 2)
    const rows = Object.fromEntries(preservedDb.prepare('SELECT * FROM records').all().map(r => [r.kind, r.body]))
    assert.deepEqual(rows, { revision: 'rev1', draft: '旧草稿', 'new-draft': '保留我-Win' })
    preservedDb.close()
  }

  // Registry rolled back to 1.0.0
  assert.equal(manager.list()[0].manifest.version, '1.0.0')

  // 4) Idempotent re-run returns { restored: false }
  const secondRun = await recoverWindowsWorkspace({ root, ownerPlan: plan.id })
  assert.equal(secondRun.restored, false)

  // 5) Locked retired slot cleanup retains EBUSY file safely and cleans once released
  const retiredDir = join(wsDir, 'retired-slot')
  mkdirSync(join(retiredDir, 'bin'), { recursive: true })
  const retiredFile = join(retiredDir, 'bin', 'entry.mjs')
  writeFileSync(retiredFile, 'old')
  const pruneLocked = pruneRetiredSlotWindowsSafe(
    retiredDir,
    [{ path: 'bin/entry.mjs' }],
    { isFileLocked: p => p === retiredFile },
  )
  assert.equal(pruneLocked.cleaned, false)
  assert.deepEqual(pruneLocked.retainedFiles, ['bin/entry.mjs'])
  assert.equal(existsSync(retiredFile), true)

  const pruneClean = pruneRetiredSlotWindowsSafe(retiredDir, [{ path: 'bin/entry.mjs' }])
  assert.equal(pruneClean.cleaned, true)
  assert.equal(existsSync(retiredDir), false)

  // snapshotSqliteWindowsSafe refuses missing/corrupt files cleanly
  assert.throws(
    () => snapshotSqliteWindowsSafe(join(wsDir, 'missing.sqlite'), join(wsDir, 'out.sqlite')),
    err => err instanceof WindowsRecoveryError && err.code === 'RECOVERY_INVALID',
  )
})

// ---------- Native Windows x64 OS Verification (Executed ONLY on win32 / windows-latest CI) ----------

test('native win32: cmd.exe executes non-POSIX unigateway.cmd without /bin/sh', { skip: WIN32_ONLY_SKIP }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'union-win32-cmd 测试-'))
  try {
    mkdirSync(join(dir, 'runtime'), { recursive: true })
    mkdirSync(join(dir, 'bin'), { recursive: true })
    copyFileSync(process.execPath, join(dir, 'runtime', 'node.exe'))
    writeFileSync(join(dir, 'bin', 'console.mjs'), 'console.log(JSON.stringify({ ok: true, argv: process.argv.slice(2) }))\n')
    writeWindowsLaunchers(dir)

    const res = spawnSync('cmd.exe', ['/d', '/c', join(dir, 'unigateway.cmd'), '--probe-win'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(res.status, 0, res.stderr)
    const parsed = JSON.parse(res.stdout.trim())
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.argv, ['--probe-win'])
    for (const file of ['unigateway.ps1', 'UniGateway-UI.ps1']) {
      const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', join(dir, file), 'hello world'], {
        cwd: dir, encoding: 'utf8', windowsHide: true,
      })
      assert.equal(ps.status, 0, ps.stderr)
      const args = file.startsWith('UniGateway-UI') ? ['serve', '--with-ui', '--open', 'hello world'] : ['hello world']
      assert.deepEqual(JSON.parse(ps.stdout.trim()).argv, args)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native win32: icacls.exe locks down credential file to current user SID with inheritance disabled', { skip: WIN32_ONLY_SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'union-win32-acl 测试-'))
  try {
    const secretFile = join(dir, 'console.json')
    const result = await protectCredentialFileWindows(secretFile, JSON.stringify({ secret: 'win32-test-only' }))
    assert.equal(result.executionMode, 'native-win32')
    assert.equal(result.status, 'passed')
    assert.equal(result.inheritanceDisabled, true)
    assert.equal(result.foreignPrincipalsCount, 0)
    assert.equal(
      checkIsolatedAccountAccess({
        accessorAccount: 'BUILTIN\\Users',
        accessorSid: 'S-1-5-32-545',
        aclReport: result,
      }).allowed,
      false,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native win32: taskkill.exe /T /F terminates parent + grandchild process tree', { skip: WIN32_ONLY_SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'union-win32-tree-'))
  const childPidFile = join(dir, 'grandchild.pid')
  try {
    const parentScript = `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(childPidFile)}, String(gc.pid));
      setInterval(() => {}, 1000);
    `
    const parent = spawn(process.execPath, ['--input-type=module', '-e', parentScript], {
      stdio: 'ignore',
      windowsHide: true,
    })
    for (let i = 0; i < 40 && !existsSync(childPidFile); i++) {
      await new Promise(r => setTimeout(r, 50))
    }
    const grandchildPid = Number(readFileSync(childPidFile, 'utf8').trim())
    assert.equal(isWindowsPidAlive(parent.pid), true)
    assert.equal(isWindowsPidAlive(grandchildPid), true)

    const res = await terminateWindowsProcessTree(parent.pid, { timeoutMs: 200 })
    assert.equal(res.stopped, true)
    assert.equal(isWindowsPidAlive(parent.pid), false)
    assert.equal(isWindowsPidAlive(grandchildPid), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


