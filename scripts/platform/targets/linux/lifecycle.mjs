import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { validateManagementStatusPayload } from '../../../../packages/platform-contracts/dist/index.js'
import { assertCiResultSemantics } from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import {
  checkHealth,
  cleanupStaleState,
  getDaemonStatus,
  requestConsole,
  startConsole,
  startDaemon,
  stopDaemon,
} from '../../../../packages/gateway-console/src/index.mjs'
import { statePaths } from '../../../../packages/gateway-console/src/daemon.mjs'
import { createPackageManager } from '../../../../packages/gateway-packages/src/index.mjs'
import { beginUpdate, recoverLocal } from '../../../../packages/gateway-packages/src/recover.mjs'
import { checkLinux } from './errors.mjs'
import { installDesktopEntry, openDesktopUrl, rollbackDesktopInstall } from './desktop.mjs'
import { probeLinuxRuntime } from './runtime.mjs'
import { resolveLinuxUserDirs, verifyLinuxUserDirReuse } from './xdg.mjs'

const CONSOLE_BIN = fileURLToPath(new URL('../../../../packages/gateway-console/bin/console.mjs', import.meta.url))

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'ESRCH' ? false : err?.code === 'EPERM'
  }
}

/**
 * Reuses an already-running daemon on `stateDir` without launching a second instance,
 * or starts a fresh detached daemon if none is active.
 * Optionally opens UI URL via xdg-open on Linux desktop with clean loopback fallback.
 */
export async function launchOrReuseDaemon({
  stateDir,
  configFile,
  withUi = false,
  open = false,
  env = process.env,
  xdgOpenCommand = 'xdg-open',
} = {}) {
  const paths = statePaths(stateDir)
  const state = await cleanupStaleState(paths.root)

  let instance
  if (state.running) {
    const status = await getDaemonStatus(paths.root)
    let url
    let modeMismatch = false
    if (withUi) {
      if (status.uiAttached) {
        const linked = await requestConsole(paths.root, 'link', [])
        url = linked.url
      } else {
        modeMismatch = true
      }
    }
    instance = {
      reused: true,
      staleCleaned: state.cleaned,
      daemon: true,
      instanceId: status.instanceId,
      pid: status.pid,
      mode: status.mode,
      uiAttached: status.uiAttached,
      origin: status.origin,
      rpcUrl: status.rpcUrl,
      stateRoot: paths.root,
      ...(url ? { url } : {}),
      ...(modeMismatch
        ? {
            modeMismatch: true,
            recovery: 'Running daemon is in headless mode; run `unigateway-console restart --with-ui` to attach UI.',
          }
        : {}),
    }
  } else {
    const started = await startDaemon({
      stateDir: paths.root,
      configFile,
      withUi,
    })
    let url
    if (withUi) {
      const linked = await requestConsole(paths.root, 'link', [])
      url = linked.url
    }
    instance = {
      reused: false,
      staleCleaned: state.cleaned,
      ...started,
      ...(url ? { url } : {}),
    }
  }

  let openResult = null
  if (open) {
    if (instance.url) {
      openResult = await openDesktopUrl({ url: instance.url, env, xdgOpenCommand })
    } else {
      openResult = {
        opened: false,
        displayMode: env.DISPLAY || env.WAYLAND_DISPLAY ? 'desktop' : 'headless',
        fallback: 'print-loopback-json-url',
        reason: instance.modeMismatch ? 'HEADLESS_INSTANCE_REUSED' : 'UI_NOT_ATTACHED',
        url: instance.origin,
      }
    }
  }

  return {
    ...instance,
    ...(openResult ? { openResult } : {}),
  }
}

export function createSyntheticSignedBundle(workDir) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const engineId = 'unidataengine'
  const packages = []
  const files = {}

  for (const version of ['1.0.0', '2.0.0']) {
    const code =
      'export function createPlugins({approved,options}){' +
      'if(!options.dataRoot) throw Error("missing dataRoot");' +
      `return approved.map(manifest=>({manifest,setup:()=>()=>${JSON.stringify(version)}}))}\n` +
      'export function probe(){return {library:true}}'
    const bytes = Buffer.from(code, 'utf8')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    packages.push({
      manifest: {
        schemaVersion: 1,
        kind: 'runtime',
        id: engineId,
        host: engineId,
        version,
        platforms: ['*'],
        dependencies: {},
        conflicts: [],
        operations: [],
      },
      files: [{ path: 'bin/entry.mjs', size: bytes.length, sha256, executable: true }],
    })
    files[sha256] = bytes.toString('base64')
  }

  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const bundlePath = join(workDir, 'offline-bundle.json')
  writeFileSync(bundlePath, JSON.stringify({ catalog: { publisher: 'test', payload, signature }, files }), {
    mode: 0o600,
  })

  const config = {
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [
      {
        id: engineId,
        autoStart: true,
        approved: [
          {
            schemaVersion: 1,
            kind: 'plugin',
            id: 'demo.' + engineId,
            host: engineId,
            version: '1.0.0',
            platforms: ['*'],
            dependencies: {},
            conflicts: [],
            operations: [
              {
                id: 'edit.v1',
                contractVersion: '1.0.0',
                ns: 'demo',
                method: 'edit',
                permissions: ['read'],
                entries: ['workflow'],
                mode: 'sync',
                provider: 'demo.' + engineId,
                input: { type: 'object', properties: {} },
                output: { type: 'string' },
              },
            ],
          },
        ],
      },
    ],
    offline: bundlePath,
  }
  const configFile = join(workDir, 'config.json')
  writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 })
  return { engineId, bundlePath, configFile, config }
}

/**
 * End-to-end verification of Linux x64 headless + desktop target contracts,
 * XDG user-dir reuse, permissions, stale lock cleanup, package update/rollback,
 * .desktop validation/rollback, and honest host classification.
 */
export async function verifyLinuxTarget({
  workDir,
  env = process.env,
  cleanup = false,
} = {}) {
  const root = workDir
    ? resolve(workDir)
    : mkdtempSync(join(tmpdir(), 'union-linux-target-'))
  mkdirSync(root, { recursive: true, mode: 0o700 })

  const isolatedHome = join(root, '用户 空间 home')
  const headlessEnv = {
    ...env,
    HOME: isolatedHome,
    XDG_DATA_HOME: join(isolatedHome, 'xdg data'),
    XDG_CONFIG_HOME: join(isolatedHome, 'xdg config'),
    XDG_STATE_HOME: join(isolatedHome, 'xdg state'),
    XDG_CACHE_HOME: join(isolatedHome, 'xdg cache'),
    DISPLAY: '',
    WAYLAND_DISPLAY: '',
    PATH: join(root, 'empty-bin'),
  }
  delete headlessEnv.UNI_STATE_DIR
  delete headlessEnv.UNI_CONSOLE_STATE_DIR

  const ciResults = []
  try {
    // 1. Runtime & architecture probe (honest non-Linux classification on macOS)
    const runtimeProbe = probeLinuxRuntime({ env: headlessEnv })
    const hostEnvId = runtimeProbe.applicable ? 'linux-x64:headless' : `${process.platform}-${process.arch}`
    if (runtimeProbe.applicable) {
      ciResults.push(
        assertCiResultSemantics({
          capabilityId: 'native-runtime-provenance-check',
          environmentId: 'linux-x64:headless',
          status: 'passed',
          passed: true,
        }),
      )
    } else {
      ciResults.push({
        capabilityId: 'native-runtime-provenance-check',
        environmentId: hostEnvId,
        status: runtimeProbe.status,
        passed: false,
        reason: runtimeProbe.reason,
      })
    }

    // 2. XDG & user-dir reuse (with spaces & non-ASCII path)
    const xdgReuse = verifyLinuxUserDirReuse({ env: headlessEnv, displayMode: 'headless' })
    const dirs = resolveLinuxUserDirs({ env: headlessEnv, displayMode: 'headless', create: true })

    // 3. Headless daemon lifecycle + /health + offline install/update/rollback + stop
    const { engineId, configFile } = createSyntheticSignedBundle(root)
    const started = await launchOrReuseDaemon({
      stateDir: dirs.consoleStateDir,
      configFile,
      withUi: false,
      open: true, // headless open MUST fall back cleanly without crashing
      env: headlessEnv,
    })
    try {
      checkLinux(started.mode === 'headless' && started.uiAttached === false, 'INVALID_MODE', '无头模式状态不匹配')
      checkLinux(started.openResult?.opened === false && started.openResult?.fallback === 'print-loopback-json-url', 'OPEN_FALLBACK_FAILED', '无头打开回退失败')

      const healthRes = await fetch(started.origin + '/health')
      const health = validateManagementStatusPayload(await healthRes.json())
      checkLinux(health.mode === 'headless' && health.uiAttached === false, 'INVALID_HEALTH', '/health 返回异常')

      const secret = JSON.parse(readFileSync(join(dirs.consoleStateDir, 'console.json'), 'utf8')).secret
      checkLinux(!JSON.stringify(health).includes(secret), 'SECRET_LEAK', '/health 泄露了管理密钥')
      checkLinux(!readFileSync(started.logFile, 'utf8').includes(secret), 'SECRET_LEAK', '日志泄露了管理密钥')

      // Check 0700/0600 permissions
      if (process.platform !== 'win32') {
        checkLinux((statSync(dirs.consoleStateDir).mode & 0o077) === 0, 'INSECURE_PERMISSIONS', 'stateDir 权限不安全')
        checkLinux((statSync(join(dirs.consoleStateDir, 'console.json')).mode & 0o077) === 0, 'INSECURE_PERMISSIONS', 'console.json 权限不安全')
        checkLinux((statSync(join(dirs.consoleStateDir, 'console.pid')).mode & 0o077) === 0, 'INSECURE_PERMISSIONS', 'console.pid 权限不安全')
        checkLinux((statSync(join(dirs.consoleStateDir, 'console.lock')).mode & 0o077) === 0, 'INSECURE_PERMISSIONS', 'console.lock 权限不安全')
      }

      // Reuse same daemon without starting a 2nd PID
      const reused = await launchOrReuseDaemon({
        stateDir: dirs.consoleStateDir,
        configFile,
        withUi: false,
        env: headlessEnv,
      })
      checkLinux(reused.reused === true && reused.pid === started.pid, 'INSTANCE_DUPLICATE', '未能复用同状态根运行实例')

      // Offline install v1.0.0 -> probe -> update v2.0.0 -> rollback v1.0.0
      const plan1 = await requestConsole(dirs.consoleStateDir, 'plan', ['install', `${engineId}@1.0.0`])
      await requestConsole(dirs.consoleStateDir, 'apply', [plan1.id])
      const probed = await requestConsole(dirs.consoleStateDir, 'probe', [engineId])
      checkLinux(probed.status === 'ready', 'PROBE_FAILED', '引擎探活未就绪')

      const plan2 = await requestConsole(dirs.consoleStateDir, 'plan', ['update', engineId])
      await requestConsole(dirs.consoleStateDir, 'apply', [plan2.id])
      const afterUpdate = await getDaemonStatus(dirs.consoleStateDir)
      checkLinux(afterUpdate.installed.find(p => p.id === engineId)?.version === '2.0.0', 'UPDATE_FAILED', '更新至 2.0.0 失败')

      const planRb = await requestConsole(dirs.consoleStateDir, 'plan', ['rollback', engineId])
      await requestConsole(dirs.consoleStateDir, 'apply', [planRb.id])
      const afterRollback = await getDaemonStatus(dirs.consoleStateDir)
      checkLinux(afterRollback.installed.find(p => p.id === engineId)?.version === '1.0.0', 'ROLLBACK_FAILED', '回退至 1.0.0 失败')
    } finally {
      if (isPidAlive(started.pid)) {
        await stopDaemon(dirs.consoleStateDir).catch(() => {})
      }
    }

    // 4. Stale lock cleanup after SIGKILL + data preservation + SIGTERM foreground exit
    const dataReceipt = join(dirs.dataDir, engineId, 'receipt.json')
    mkdirSync(join(dirs.dataDir, engineId), { recursive: true, mode: 0o700 })
    writeFileSync(dataReceipt, JSON.stringify({ ok: true }), { mode: 0o600 })

    const crashTarget = await startDaemon({ stateDir: dirs.consoleStateDir, configFile })
    process.kill(crashTarget.pid, 'SIGKILL')
    for (let i = 0; i < 60 && isPidAlive(crashTarget.pid); i++) {
      await new Promise(r => setTimeout(r, 25))
    }
    checkLinux(!isPidAlive(crashTarget.pid), 'KILL_FAILED', 'SIGKILL 目标进程仍存活')
    const afterCrashHealth = await checkHealth(dirs.consoleStateDir)
    checkLinux(afterCrashHealth.running === false && afterCrashHealth.staleCleaned === true, 'STALE_LOCK_NOT_CLEANED', '未清理过期锁')
    checkLinux(!existsSync(join(dirs.consoleStateDir, 'console.lock')), 'STALE_LOCK_NOT_CLEANED', 'console.lock 仍残留')
    checkLinux(readFileSync(dataReceipt, 'utf8') === JSON.stringify({ ok: true }), 'DATA_LOST', '清理锁误删业务数据')

    // Foreground SIGTERM graceful exit
    const fgChild = spawn(process.execPath, [CONSOLE_BIN, '--state-dir', dirs.consoleStateDir, 'serve'], {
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
      fgExit.then(([code]) => rejectLine(new Error(`Foreground exited early: ${code}`)))
    })
    fgChild.kill('SIGTERM')
    const [fgCode, fgSig] = await fgExit
    checkLinux(fgCode === 0 && fgSig === null, 'SIGNAL_EXIT_FAILED', `SIGTERM 退出异常: code=${fgCode}, sig=${fgSig}`)

    // 5. Interrupted update recovery via recoverLocal
    const pkgRoot = join(root, 'recovery-packages')
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const makeOfflinePkg = ver => {
      const code = `export const v = ${JSON.stringify(ver)}\n`
      const bytes = Buffer.from(code)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const payload = JSON.stringify({
        version: 1,
        packages: [{
          manifest: {
            schemaVersion: 1, kind: 'runtime', id: 'unidataengine', host: 'unidataengine',
            version: ver, platforms: ['*'], dependencies: {}, conflicts: [], operations: [],
          },
          files: [{ path: 'bin/entry.mjs', size: bytes.length, sha256, executable: true }],
        }],
      })
      return Buffer.from(JSON.stringify({
        catalog: { publisher: 'test', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') },
        files: { [sha256]: bytes.toString('base64') },
      }))
    }
    const mgr = createPackageManager({
      root: pkgRoot,
      keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    })
    const cat1 = await mgr.catalog(makeOfflinePkg('1.0.0'))
    const p1 = mgr.plan(cat1, [{ id: 'unidataengine' }])
    await mgr.apply(p1, { confirm: p1.id })
    const cat2 = await mgr.catalog(makeOfflinePkg('2.0.0'))
    const p2 = mgr.plan(cat2, [{ id: 'unidataengine' }])
    const stage2 = mgr.stage(mgr.verify(await mgr.download(p2, { confirm: p2.id })))
    const journal = beginUpdate(pkgRoot, p2, stage2.slots)
    journal.allowSwitch()
    mgr.activate(stage2)
    journal.close()
    mgr.close()
    const recovered = recoverLocal(pkgRoot, p2.id)
    checkLinux(recovered.restored === true, 'RECOVERY_FAILED', '中断更新未恢复')
    const mgrAfter = createPackageManager({
      root: pkgRoot,
      keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    })
    checkLinux(mgrAfter.list()[0].manifest.version === '1.0.0', 'RECOVERY_FAILED', '恢复后版本不是 1.0.0')
    mgrAfter.close()

    // 6. Desktop .desktop generator, validator, simulated xdg-open fallback & rollback
    const desktopDirs = resolveLinuxUserDirs({ env: headlessEnv, displayMode: 'desktop', create: true })
    const launcherPath = join(desktopDirs.workbenchUserDataDir, 'bin', 'union-launcher.sh')
    const backupDir = join(root, 'desktop-backup')
    const desktopInstall = installDesktopEntry({
      dirs: desktopDirs,
      id: 'union-unigateway',
      name: 'Union UniGateway',
      execPath: launcherPath,
      execArgs: ['--state-dir', desktopDirs.consoleStateDir],
      launcherScriptPath: launcherPath,
      launcherScriptBody: '#!/bin/sh\nset -eu\nexec echo "launcher"\n',
      backupDir,
    })
    checkLinux(desktopInstall.validation.valid === true, 'DESKTOP_INVALID', '.desktop 校验失败')

    // Simulate desktop xdg-open failure fallback
    const fakeBin = join(root, 'fake-desktop-bin')
    mkdirSync(fakeBin, { recursive: true, mode: 0o700 })
    const failingOpen = join(fakeBin, 'xdg-open')
    writeFileSync(failingOpen, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    chmodSync(failingOpen, 0o700)
    const fallbackResult = await openDesktopUrl({
      url: 'http://127.0.0.1:47290/#test',
      env: { ...headlessEnv, DISPLAY: ':99', PATH: `${fakeBin}:${env.PATH ?? '/usr/bin:/bin'}` },
      xdgOpenCommand: failingOpen,
    })
    checkLinux(
      fallbackResult.opened === false && fallbackResult.fallback === 'print-loopback-json-url',
      'DESKTOP_FALLBACK_FAILED',
      'xdg-open 失败未回退到回环 URL',
    )

    // Rollback .desktop install
    const desktopRollback = rollbackDesktopInstall({ manifestPath: desktopInstall.rollbackManifestPath })
    checkLinux(desktopRollback.rolledBack === true && !existsSync(desktopInstall.desktopFilePath), 'DESKTOP_ROLLBACK_FAILED', '桌面入口回退失败')

    if (runtimeProbe.applicable) {
      ciResults.push(
        assertCiResultSemantics({
          capabilityId: 'unigateway-headless-daemon',
          environmentId: 'linux-x64:headless',
          status: 'passed',
          passed: true,
        }),
        assertCiResultSemantics({
          capabilityId: 'non-ascii-and-space-paths',
          environmentId: 'linux-x64:headless',
          status: 'passed',
          passed: true,
        }),
        assertCiResultSemantics({
          capabilityId: 'gui-open-handler-and-desktop-entry',
          environmentId: 'linux-x64:headless',
          status: 'not_applicable',
          passed: false,
          reason: '无头环境（无 DISPLAY/WAYLAND_DISPLAY/真实桌面浏览器）下桌面打开路径按契约标为 not_applicable；已验证失败回退与 .desktop 权限/回退。',
        }),
      )
    }

    // Smoke check foreground startConsole directly too
    const direct = await startConsole({ stateDir: join(root, 'direct-state') })
    await direct.close()

    return {
      ok: true,
      host: `${process.platform}-${process.arch}`,
      nodeVersion: process.version,
      runtimeProbe,
      xdgReuse,
      desktopValidation: desktopInstall.validation,
      desktopFallback: fallbackResult,
      desktopRollback,
      ciResults,
    }
  } finally {
    if (cleanup) {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'work-dir': { type: 'string' },
      json: { type: 'boolean', default: false },
      keep: { type: 'boolean', default: false },
    },
  })
  const report = await verifyLinuxTarget({
    workDir: values['work-dir'],
    cleanup: !values.keep && !values['work-dir'],
  })
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`Linux target verification completed on ${report.host} (${report.nodeVersion}): applicable=${report.runtimeProbe.applicable}`)
  }
}
