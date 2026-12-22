import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { promisify } from 'node:util'
import {
  PlatformContractError,
  compareVersions,
  validatePlatformTarget,
  validateRuntimeProvenance,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { validateManagementStatusPayload } from '../../../../packages/platform-contracts/dist/index.js'
import {
  checkHealth,
  getDaemonStatus,
  requestConsole,
  startDaemon,
  stopDaemon,
} from '../../../../packages/gateway-console/src/index.mjs'
import { createPackageManager } from '../../../../packages/gateway-packages/src/index.mjs'
import { beginUpdate, recoverLocal } from '../../../../packages/gateway-packages/src/recover.mjs'
import {
  LinuxTargetError,
  buildDesktopEntryContent,
  createSyntheticSignedBundle,
  detectLinuxDisplayEnvironment,
  installDesktopEntry,
  launchOrReuseDaemon,
  openDesktopUrl,
  parseDesktopExecLine,
  parseExecutableBinaryHeader,
  parseGlibcVersion,
  parseOsRelease,
  probeLinuxRuntime,
  resolveLinuxUserDirs,
  rollbackDesktopInstall,
  validateDesktopEntry,
  verifyLinuxTarget,
  verifyLinuxUserDirReuse,
} from './index.mjs'

const execFileAsync = promisify(execFile)
const CONSOLE_BIN = fileURLToPath(new URL('../../../../packages/gateway-console/bin/console.mjs', import.meta.url))

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'ESRCH' ? false : err?.code === 'EPERM'
  }
}

function makeSyntheticElfHeader(eMachine) {
  const buf = Buffer.alloc(64)
  buf[0] = 0x7f
  buf[1] = 0x45
  buf[2] = 0x4c
  buf[3] = 0x46
  buf[4] = 2 // ELF64
  buf[5] = 1 // little endian
  buf[6] = 1 // EI_VERSION
  buf.writeUInt16LE(eMachine, 18)
  return buf
}

test('runtime & ELF64 provenance: validates linux-x64 ELF64, rejects arch spoofing, and reports host truthfully', () => {
  // Synthetic binary header parser (positive + anti-spoof negatives)
  const elfX64 = parseExecutableBinaryHeader(makeSyntheticElfHeader(0x3e))
  assert.deepEqual(elfX64, { format: 'ELF64-x86_64', arch: 'x64', os: 'linux' })

  const validProv = validateRuntimeProvenance({
    platformId: 'linux-x64',
    executableFormat: elfX64.format,
    binaryArch: elfX64.arch,
    nodeVersion: '24.14.1',
    distributionMode: 'portable-bundled-node24',
    sha256: 'b'.repeat(64),
    signatureVerified: true,
    nodeLicensePresent: true,
  })
  assert.equal(validProv.platformId, 'linux-x64')

  // Anti-rename spoof: ELF64-aarch64 or Mach-O pretending to be linux-x64
  const elfArm64 = parseExecutableBinaryHeader(makeSyntheticElfHeader(0xb7))
  assert.deepEqual(elfArm64, { format: 'ELF64-aarch64', arch: 'arm64', os: 'linux' })
  assert.throws(
    () =>
      validateRuntimeProvenance({
        platformId: 'linux-x64',
        executableFormat: elfArm64.format,
        binaryArch: elfArm64.arch,
        nodeVersion: '24.14.1',
        distributionMode: 'portable-bundled-node24',
        sha256: 'b'.repeat(64),
        signatureVerified: true,
        nodeLicensePresent: true,
      }),
    err => err instanceof PlatformContractError && err.code === 'ARCH_MISMATCH',
  )

  const machoArm64Buf = Buffer.alloc(64)
  machoArm64Buf.writeUInt32LE(0xfeedfacf, 0)
  machoArm64Buf.writeInt32LE(0x0100000c, 4)
  assert.equal(parseExecutableBinaryHeader(machoArm64Buf).format, 'Mach-O-arm64')

  // Unsupported Linux architectures
  for (const arch of ['arm64', 'ia32', 'riscv64']) {
    assert.throws(
      () => validatePlatformTarget({ os: 'linux', arch }),
      err => err instanceof PlatformContractError && err.code === 'UNSUPPORTED_ARCHITECTURE',
    )
  }

  // Distro /etc/os-release & glibc parser
  const parsedOs = parseOsRelease('PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian\nVERSION_ID="12"\n')
  assert.equal(parsedOs.ID, 'debian')
  assert.equal(parsedOs.VERSION_ID, '12')
  assert.equal(parseGlibcVersion('ldd (Debian GLIBC 2.36-9+deb12u13) 2.36'), '2.36')
  assert.ok(compareVersions('2.36', '2.31') >= 0)
  assert.ok(compareVersions('2.27', '2.31') < 0)

  // Real host runtime probe: truthful on Linux x64 vs non-Linux host
  const probe = probeLinuxRuntime({ env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } })
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.equal(probe.applicable, true)
    assert.equal(probe.status, 'passed')
    assert.equal(probe.passed, true)
    assert.equal(probe.executableFormat, 'ELF64-x86_64')
    assert.equal(probe.environmentId, 'linux-x64:headless')
    assert.ok(compareVersions(probe.kernelVersion, '5.4.0') >= 0)
    assert.equal(probe.libcStatus, 'ok')
    assert.ok(compareVersions(probe.glibcVersion, '2.31') >= 0)
  } else {
    assert.equal(probe.applicable, false)
    assert.equal(probe.passed, false)
    assert.equal(probe.status, process.platform === 'linux' ? 'unsupported' : 'not_applicable')
  }
})

test('XDG & user-dir reuse: supports spaces/non-ASCII, enforces 0700/0600, and rejects unsafe/root overrides', t => {
  const root = mkdtempSync(join(tmpdir(), 'union-xdg-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const home = join(root, '用户 目录 home')
  const env = {
    HOME: home,
    XDG_DATA_HOME: join(home, 'xdg data 资料'),
    XDG_CONFIG_HOME: join(home, 'xdg config'),
    XDG_STATE_HOME: join(home, 'xdg state'),
    XDG_CACHE_HOME: join(home, 'xdg cache'),
  }

  const headlessDirs = resolveLinuxUserDirs({ env, displayMode: 'headless', create: true })
  assert.equal(headlessDirs.desktopEntryDir, null)
  assert.equal(headlessDirs.workbenchUserDataDir, join(env.XDG_DATA_HOME, 'union'))
  assert.equal(headlessDirs.consoleStateDir, join(home, '.union', 'console'))
  assert.equal(statSync(headlessDirs.consoleStateDir).mode & 0o077, 0)
  assert.equal(statSync(headlessDirs.workbenchUserDataDir).mode & 0o077, 0)

  const reuse = verifyLinuxUserDirReuse({ env, displayMode: 'headless' })
  assert.equal(reuse.reused, true)
  assert.equal(reuse.consoleStateDir, headlessDirs.consoleStateDir)
  assert.equal(reuse.workbenchUserDataDir, headlessDirs.workbenchUserDataDir)
  assert.equal(statSync(join(headlessDirs.workbenchStateDir, 'user-dir-reuse.json')).mode & 0o077, 0)

  // Negative: relative XDG path, traversal, root-only system path, symlinked state dir, loose perms
  assert.throws(
    () => resolveLinuxUserDirs({ env: { HOME: home, XDG_DATA_HOME: 'relative/share' } }),
    err => err instanceof LinuxTargetError && err.code === 'INVALID_XDG_DIR',
  )
  assert.throws(
    () => resolveLinuxUserDirs({ env: { HOME: home, XDG_CONFIG_HOME: '/tmp/../etc/union' } }),
    err => err instanceof PlatformContractError && err.code === 'INVALID_PATH',
  )
  assert.throws(
    () => resolveLinuxUserDirs({ env: { HOME: home, XDG_DATA_HOME: '/usr/share/applications' } }),
    err => err instanceof LinuxTargetError && err.code === 'ROOT_DIR_FORBIDDEN',
  )

  const realTarget = join(root, 'real-target')
  mkdirSync(realTarget, { mode: 0o700 })
  const symData = join(root, 'sym-xdg-data')
  symlinkSync(realTarget, symData)
  assert.throws(
    () => resolveLinuxUserDirs({ env: { HOME: home, XDG_DATA_HOME: symData }, create: true }),
    err => err instanceof LinuxTargetError && err.code === 'UNSAFE_STATE',
  )

  chmodSync(headlessDirs.workbenchCacheDir, 0o755)
  assert.throws(
    () => resolveLinuxUserDirs({ env, displayMode: 'headless', create: true }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
})

test('.desktop generator, validator & rollback: enforces 0700/0600, rejects unsafe/root entries, and restores prior files', t => {
  const root = mkdtempSync(join(tmpdir(), 'union-desktop-entry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const home = join(root, '测试 用户')
  const env = { HOME: home, XDG_DATA_HOME: join(home, 'local share') }
  const dirs = resolveLinuxUserDirs({ env, displayMode: 'desktop', create: true })
  assert.equal(dirs.desktopEntryDir, join(env.XDG_DATA_HOME, 'applications'))

  const launcherPath = join(dirs.workbenchUserDataDir, 'bin', 'unigateway-desktop.sh')
  const backupDir1 = join(root, 'backup-fresh')

  // 1. Fresh install with spaces & non-ASCII in paths
  const install1 = installDesktopEntry({
    dirs,
    id: 'union-workbench',
    name: 'Union Workbench',
    comment: 'Union Standalone Workbench',
    execPath: launcherPath,
    execArgs: ['--state-dir', dirs.consoleStateDir],
    categories: 'Development;Office;',
    mimeTypes: ['application/x-union-map'],
    extraEntries: { 'X-Union-Mode': 'desktop' },
    launcherScriptPath: launcherPath,
    launcherScriptBody: '#!/bin/sh\nset -eu\nexec echo "ok"\n',
    backupDir: backupDir1,
  })

  assert.equal(install1.validation.valid, true)
  assert.equal(statSync(dirs.desktopEntryDir).mode & 0o777, 0o700)
  assert.equal(statSync(install1.desktopFilePath).mode & 0o777, 0o600)
  assert.equal(statSync(launcherPath).mode & 0o777, 0o700)
  assert.deepEqual(parseDesktopExecLine(install1.validation.entries.Exec), [
    launcherPath,
    '--state-dir',
    dirs.consoleStateDir,
  ])

  // Unrelated user .desktop file in same directory must survive rollback untouched
  const userOtherDesktop = join(dirs.desktopEntryDir, 'user-custom.desktop')
  writeFileSync(userOtherDesktop, '[Desktop Entry]\nType=Application\nName=Custom\n', { mode: 0o600 })

  // 2. Negative permission & structure tests
  chmodSync(install1.desktopFilePath, 0o644)
  assert.throws(
    () => validateDesktopEntry({ filePath: install1.desktopFilePath }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
  chmodSync(install1.desktopFilePath, 0o600)

  // Non-executable launcher rejected
  chmodSync(launcherPath, 0o600)
  assert.throws(
    () => validateDesktopEntry({ filePath: install1.desktopFilePath }),
    err => err instanceof PlatformContractError && err.code === 'INSECURE_PERMISSIONS',
  )
  chmodSync(launcherPath, 0o700)

  // Symlinked .desktop rejected
  const symlinkDesktop = join(dirs.desktopEntryDir, 'symlink.desktop')
  symlinkSync(install1.desktopFilePath, symlinkDesktop)
  assert.throws(
    () => validateDesktopEntry({ filePath: symlinkDesktop }),
    err => err instanceof LinuxTargetError && err.code === 'UNSAFE_STATE',
  )
  rmSync(symlinkDesktop)

  // System /usr/share/applications rejected
  assert.throws(
    () => validateDesktopEntry({ filePath: '/usr/share/applications/union.desktop', checkExecutableTarget: false }),
    err => err instanceof LinuxTargetError && err.code === 'ROOT_DIR_FORBIDDEN',
  )

  // Content injection / bad Exec rejected
  assert.throws(
    () => buildDesktopEntryContent({ name: 'Bad\nExec=evil', execPath: launcherPath }),
    err => err instanceof LinuxTargetError && err.code === 'INVALID_DESKTOP_ENTRY',
  )
  assert.throws(
    () => buildDesktopEntryContent({ name: 'Relative', execPath: 'relative/bin' }),
    err => err instanceof LinuxTargetError && err.code === 'INVALID_DESKTOP_ENTRY',
  )
  assert.throws(
    () => parseDesktopExecLine('/usr/bin/echo hi; rm -rf /'),
    err => err instanceof LinuxTargetError && err.code === 'INVALID_DESKTOP_ENTRY',
  )
  assert.throws(
    () =>
      validateDesktopEntry({
        content: '[Desktop Entry]\nType=Link\nName=Broken\nExec=/nonexistent/union-bin\n',
        checkExecutableTarget: true,
      }),
    err => err instanceof LinuxTargetError && err.code === 'INVALID_DESKTOP_ENTRY',
  )
  assert.throws(
    () =>
      validateDesktopEntry({
        content: '[Desktop Entry]\nType=Application\nName=MissingBin\nExec=/nonexistent/union-bin\n',
        checkExecutableTarget: true,
      }),
    err => err instanceof LinuxTargetError && err.code === 'MISSING_EXECUTABLE',
  )

  // 3. Overwrite existing .desktop, then rollback restores original v1 byte-for-byte
  const originalDesktopBytes = readFileSync(install1.desktopFilePath)
  const backupDir2 = join(root, 'backup-overwrite')
  const install2 = installDesktopEntry({
    dirs,
    id: 'union-workbench',
    name: 'Union Workbench v2',
    execPath: launcherPath,
    launcherScriptPath: launcherPath,
    launcherScriptBody: '#!/bin/sh\nset -eu\nexec echo "v2"\n',
    backupDir: backupDir2,
  })
  assert.match(readFileSync(install2.desktopFilePath, 'utf8'), /Union Workbench v2/)

  const rbOverwrite = rollbackDesktopInstall({ manifestPath: install2.rollbackManifestPath })
  assert.equal(rbOverwrite.rolledBack, true)
  assert.deepEqual(readFileSync(install1.desktopFilePath), originalDesktopBytes)
  assert.match(readFileSync(launcherPath, 'utf8'), /echo "ok"/)

  // 4. Rollback fresh install removes only created Union files and preserves user-custom.desktop
  const rbFresh = rollbackDesktopInstall({ manifestPath: install1.rollbackManifestPath })
  assert.equal(rbFresh.rolledBack, true)
  assert.equal(existsSync(install1.desktopFilePath), false)
  assert.equal(existsSync(launcherPath), false)
  assert.equal(existsSync(userOtherDesktop), true)
})

test('headless Linux mode (DISPLAY="", no xdg-open/browser/systemd): CLI lifecycle, /health, stale-lock cleanup, SIGTERM & recovery', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-linux-headless-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const home = join(root, '普通用户 测试')
  const emptyBin = join(root, 'empty-bin')
  mkdirSync(emptyBin, { mode: 0o700 })

  const headlessEnv = {
    HOME: home,
    TMPDIR: root,
    DISPLAY: '',
    WAYLAND_DISPLAY: '',
    PATH: emptyBin,
  }
  const displayInfo = detectLinuxDisplayEnvironment(headlessEnv)
  assert.equal(displayInfo.displayMode, 'headless')
  assert.equal(displayInfo.hasDisplay, false)
  assert.equal(displayInfo.hasWayland, false)
  assert.equal(displayInfo.hasXdgOpen, false)
  assert.equal(displayInfo.hasSystemd, false)
  assert.equal(displayInfo.openHandlerSupported, false)

  const dirsA = resolveLinuxUserDirs({ env: headlessEnv, displayMode: 'headless', create: true })
  const dirsB = resolveLinuxUserDirs({
    env: { ...headlessEnv, UNI_CONSOLE_STATE_DIR: join(root, 'state-b') },
    displayMode: 'headless',
    create: true,
  })
  const { engineId, configFile } = createSyntheticSignedBundle(root)

  t.after(async () => {
    for (const dir of [dirsA.consoleStateDir, dirsB.consoleStateDir]) {
      try {
        await stopDaemon(dir)
      } catch {
        /* already stopped */
      }
    }
  })

  const runCli = async (stateDir, argv) => {
    const { stdout } = await execFileAsync(process.execPath, [CONSOLE_BIN, '--state-dir', stateDir, ...argv], {
      cwd: root,
      env: headlessEnv,
    })
    return JSON.parse(stdout.trim())
  }

  // 1. Start detached headless daemon via CLI without DISPLAY/browser/systemd
  const started = await runCli(dirsA.consoleStateDir, ['start', '--config', configFile])
  assert.equal(started.daemon, true)
  assert.equal(started.mode, 'headless')
  assert.equal(started.uiAttached, false)
  assert.ok(isPidAlive(started.pid))

  // Verify /health schema & no secret leakage
  const healthRes = await fetch(`${started.origin}/health`)
  assert.equal(healthRes.status, 200)
  const health = validateManagementStatusPayload(await healthRes.json())
  assert.equal(health.mode, 'headless')
  assert.equal(health.uiAttached, false)
  const secret = JSON.parse(readFileSync(join(dirsA.consoleStateDir, 'console.json'), 'utf8')).secret
  assert.ok(!JSON.stringify(health).includes(secret))
  assert.ok(!readFileSync(started.logFile, 'utf8').includes(secret))

  // Verify 0700/0600 file permissions
  assert.equal(statSync(dirsA.consoleStateDir).mode & 0o077, 0)
  assert.equal(statSync(join(dirsA.consoleStateDir, 'console.json')).mode & 0o077, 0)
  assert.equal(statSync(join(dirsA.consoleStateDir, 'console.pid')).mode & 0o077, 0)
  assert.equal(statSync(join(dirsA.consoleStateDir, 'console.lock')).mode & 0o077, 0)

  // 2. CLI offline install, probe, update, rollback, redacted logs & stop
  const planInstall = await runCli(dirsA.consoleStateDir, ['plan', 'install', `${engineId}@1.0.0`])
  await runCli(dirsA.consoleStateDir, ['apply', planInstall.id])
  const probed = await runCli(dirsA.consoleStateDir, ['probe', engineId])
  assert.equal(probed.status, 'ready')

  const planUpdate = await runCli(dirsA.consoleStateDir, ['plan', 'update', engineId])
  await runCli(dirsA.consoleStateDir, ['apply', planUpdate.id])
  assert.equal((await runCli(dirsA.consoleStateDir, ['status'])).installed[0].version, '2.0.0')

  const planRollback = await runCli(dirsA.consoleStateDir, ['plan', 'rollback', engineId])
  await runCli(dirsA.consoleStateDir, ['apply', planRollback.id])
  assert.equal((await runCli(dirsA.consoleStateDir, ['status'])).installed[0].version, '1.0.0')

  const logsOut = join(root, 'headless-logs.json')
  await runCli(dirsA.consoleStateDir, ['logs', '--output', logsOut])
  assert.equal(statSync(logsOut).mode & 0o077, 0)
  assert.ok(!readFileSync(logsOut, 'utf8').includes(secret))

  const stopped = await runCli(dirsA.consoleStateDir, ['stop'])
  assert.equal(stopped.stopped, true)
  assert.equal(isPidAlive(started.pid), false)

  // 3. Stale-lock cleanup after SIGKILL while preserving task data & sibling daemonB
  const daemonA = await startDaemon({ stateDir: dirsA.consoleStateDir, configFile })
  const daemonB = await startDaemon({ stateDir: dirsB.consoleStateDir, configFile })
  const dataReceipt = join(dirsA.dataDir, engineId, 'keep.json')
  mkdirSync(join(dirsA.dataDir, engineId), { recursive: true, mode: 0o700 })
  writeFileSync(dataReceipt, JSON.stringify({ keep: 1 }), { mode: 0o600 })

  process.kill(daemonA.pid, 'SIGKILL')
  for (let i = 0; i < 60 && isPidAlive(daemonA.pid); i++) {
    await new Promise(r => setTimeout(r, 25))
  }
  assert.equal(isPidAlive(daemonA.pid), false)

  // Also verify dead instance pointer matching crashed PID is cleaned
  mkdirSync(join(dirsA.consoleStateDir, 'instances'), { recursive: true, mode: 0o700 })
  writeFileSync(join(dirsA.consoleStateDir, 'instances', `${daemonA.pid}.json`), JSON.stringify({ pid: daemonA.pid }), {
    mode: 0o600,
  })

  const healthAfterCrash = await checkHealth(dirsA.consoleStateDir)
  assert.equal(healthAfterCrash.running, false)
  assert.equal(healthAfterCrash.staleCleaned, true)
  assert.equal(existsSync(join(dirsA.consoleStateDir, 'console.lock')), false)
  assert.equal(existsSync(join(dirsA.consoleStateDir, 'console.json')), false)
  assert.equal(existsSync(join(dirsA.consoleStateDir, 'instances', `${daemonA.pid}.json`)), false)
  assert.equal(readFileSync(dataReceipt, 'utf8'), JSON.stringify({ keep: 1 }))
  assert.equal((await getDaemonStatus(dirsB.consoleStateDir)).running, true)

  // Inject orphaned dead-PID discovery + instance pointer (ECONNREFUSED) and verify stale cleanup on recovery start
  const deadPid = 999991
  writeFileSync(join(dirsA.consoleStateDir, 'instances', `${deadPid}.json`), JSON.stringify({ pid: deadPid }), {
    mode: 0o600,
  })
  writeFileSync(
    join(dirsA.consoleStateDir, 'console.json'),
    JSON.stringify({ pid: deadPid, instanceId: 'stale', origin: 'http://127.0.0.1:59997', secret: 'a'.repeat(43) }),
    { mode: 0o600 },
  )
  const recoveredStart = await startDaemon({ stateDir: dirsA.consoleStateDir, configFile })
  assert.equal(recoveredStart.daemon, true)
  assert.equal(existsSync(join(dirsA.consoleStateDir, 'instances', `${deadPid}.json`)), false)
  await stopDaemon(dirsA.consoleStateDir)
  await stopDaemon(dirsB.consoleStateDir)

  // 4. Unsafe permissions on console.json rejected cleanly without removing data
  const restartedA = await startDaemon({ stateDir: dirsA.consoleStateDir, configFile })
  chmodSync(join(dirsA.consoleStateDir, 'console.json'), 0o644)
  await assert.rejects(requestConsole(dirsA.consoleStateDir, 'status', []), { code: 'UNSAFE_STATE' })
  chmodSync(join(dirsA.consoleStateDir, 'console.json'), 0o600)
  await stopDaemon(dirsA.consoleStateDir)
  assert.equal(isPidAlive(restartedA.pid), false)

  // 5. Foreground SIGTERM clean exit [0, null]
  const fgChild = spawn(process.execPath, [CONSOLE_BIN, '--state-dir', dirsA.consoleStateDir, 'serve'], {
    cwd: root,
    env: headlessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const fgExit = once(fgChild, 'exit')
  await new Promise((resolveLine, rejectLine) => {
    let buf = ''
    fgChild.stdout.setEncoding('utf8').on('data', chunk => {
      buf += chunk
      if (buf.includes('\n')) resolveLine()
    })
    fgExit.then(([code]) => rejectLine(Error(`Foreground exited early (${code})`)))
  })
  fgChild.kill('SIGTERM')
  assert.deepEqual(await fgExit, [0, null])

  // 6. Interrupted package update recovery via recoverLocal
  const pkgRoot = join(root, 'pkg-recovery')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const makePkg = ver => {
    const bytes = Buffer.from(`export const version = ${JSON.stringify(ver)}\n`)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const payload = JSON.stringify({
      version: 1,
      packages: [
        {
          manifest: {
            schemaVersion: 1,
            kind: 'runtime',
            id: 'unidataengine',
            host: 'unidataengine',
            version: ver,
            platforms: ['*'],
            dependencies: {},
            conflicts: [],
            operations: [],
          },
          files: [{ path: 'bin/entry.mjs', size: bytes.length, sha256, executable: true }],
        },
      ],
    })
    return Buffer.from(
      JSON.stringify({
        catalog: { publisher: 'test', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') },
        files: { [sha256]: bytes.toString('base64') },
      }),
    )
  }
  const mgr = createPackageManager({
    root: pkgRoot,
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
  })
  const c1 = await mgr.catalog(makePkg('1.0.0'))
  const p1 = mgr.plan(c1, [{ id: 'unidataengine' }])
  await mgr.apply(p1, { confirm: p1.id })

  const c2 = await mgr.catalog(makePkg('2.0.0'))
  const p2 = mgr.plan(c2, [{ id: 'unidataengine' }])
  const s2 = mgr.stage(mgr.verify(await mgr.download(p2, { confirm: p2.id })))
  const journal = beginUpdate(pkgRoot, p2, s2.slots)
  journal.allowSwitch()
  mgr.activate(s2)
  journal.close()
  mgr.close()

  const rec = recoverLocal(pkgRoot, p2.id)
  assert.equal(rec.restored, true)
  const mgr2 = createPackageManager({
    root: pkgRoot,
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
  })
  assert.equal(mgr2.list()[0].manifest.version, '1.0.0')
  mgr2.close()
})

test('desktop reuse & open-handler fallback: reuses running daemon, opens via xdg-open when available, falls back cleanly on failure or headless', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-linux-desktop-reuse-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const home = join(root, '桌面 测试')
  const fakeBin = join(root, 'bin')
  mkdirSync(fakeBin, { recursive: true, mode: 0o700 })

  const openedLog = join(root, 'opened-url.txt')
  const okOpenBin = join(fakeBin, 'xdg-open-ok')
  writeFileSync(okOpenBin, `#!/bin/sh\nprintf '%s' "$1" > ${JSON.stringify(openedLog)}\nexit 0\n`, { mode: 0o700 })
  chmodSync(okOpenBin, 0o700)

  const failOpenBin = join(fakeBin, 'xdg-open-fail')
  writeFileSync(failOpenBin, '#!/bin/sh\necho "no browser" >&2\nexit 1\n', { mode: 0o700 })
  chmodSync(failOpenBin, 0o700)

  const desktopEnv = {
    HOME: home,
    TMPDIR: root,
    DISPLAY: ':99',
    PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
  }
  const dirs = resolveLinuxUserDirs({ env: desktopEnv, displayMode: 'desktop', create: true })
  const { configFile } = createSyntheticSignedBundle(root)

  t.after(async () => {
    try {
      await stopDaemon(dirs.consoleStateDir)
    } catch {
      /* already stopped */
    }
  })

  // 1. First launch starts daemon with UI attached and opens URL via xdg-open
  const first = await launchOrReuseDaemon({
    stateDir: dirs.consoleStateDir,
    configFile,
    withUi: true,
    open: true,
    env: desktopEnv,
    xdgOpenCommand: okOpenBin,
  })
  assert.equal(first.reused, false)
  assert.equal(first.mode, 'with-ui')
  assert.equal(first.uiAttached, true)
  assert.equal(first.openResult.opened, true)
  assert.equal(readFileSync(openedLog, 'utf8'), first.url)

  // 2. Second launch reuses SAME PID & instanceId (no 2nd daemon) and handles failing xdg-open via loopback URL fallback
  const second = await launchOrReuseDaemon({
    stateDir: dirs.consoleStateDir,
    configFile,
    withUi: true,
    open: true,
    env: desktopEnv,
    xdgOpenCommand: failOpenBin,
  })
  assert.equal(second.reused, true)
  assert.equal(second.pid, first.pid)
  assert.equal(second.instanceId, first.instanceId)
  assert.notEqual(second.url, first.url) // fresh one-time nonce issued
  assert.equal(second.openResult.opened, false)
  assert.equal(second.openResult.fallback, 'print-loopback-json-url')
  assert.equal(second.openResult.reason, 'OPEN_COMMAND_FAILED')
  assert.equal(second.openResult.url, second.url)
  assert.equal((await getDaemonStatus(dirs.consoleStateDir)).pid, first.pid)

  // 3. Headless openDesktopUrl fallback when DISPLAY/WAYLAND_DISPLAY are empty
  const headlessFallback = await openDesktopUrl({
    url: second.url,
    env: { HOME: home, DISPLAY: '', WAYLAND_DISPLAY: '', PATH: fakeBin },
    xdgOpenCommand: okOpenBin,
  })
  assert.equal(headlessFallback.opened, false)
  assert.equal(headlessFallback.displayMode, 'headless')
  assert.equal(headlessFallback.fallback, 'print-loopback-json-url')
  assert.equal(headlessFallback.reason, 'NO_DISPLAY')
})

test('end-to-end verifyLinuxTarget verifier runs cleanly on current host and reports truthful platform status', async () => {
  const report = await verifyLinuxTarget({ cleanup: true })
  assert.equal(report.ok, true)
  assert.equal(report.xdgReuse.reused, true)
  assert.equal(report.desktopValidation.valid, true)
  assert.equal(report.desktopFallback.fallback, 'print-loopback-json-url')
  assert.equal(report.desktopRollback.rolledBack, true)

  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.equal(report.runtimeProbe.applicable, true)
    assert.equal(report.runtimeProbe.status, 'passed')
  } else {
    assert.equal(report.runtimeProbe.applicable, false)
    assert.equal(report.runtimeProbe.passed, false)
  }
})
