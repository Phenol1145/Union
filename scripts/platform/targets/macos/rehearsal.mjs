import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { build } from 'esbuild'
import {
  checkHealth,
  createManagement,
  getDaemonStatus,
  requestConsole,
  restartDaemon,
  startConsole,
  startDaemon,
  stopDaemon,
} from '../../../../packages/gateway-console/src/index.mjs'
import { createPackageManager } from '../../../../packages/gateway-packages/src/index.mjs'
import { beginUpdate, recoverLocal } from '../../../../packages/gateway-packages/src/recover.mjs'
import { GatewayRemoteClient } from '../../../../packages/gateway-client/dist/remoteClient.js'
import { resolveActiveServer } from '../../../../packages/gateway-client/dist/discovery.js'
import { validateManagementStatusPayload } from '../../../../packages/platform-contracts/dist/index.js'
import {
  assertCiResultSemantics,
  classifyCiCapability,
  validatePermissionAssertion as validateMatrixPermissionAssertion,
  validatePlatformPath as validateMatrixPlatformPath,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { approved as dataApproved } from '../../runtime/data.mjs'
import {
  extractThinMachOSlice,
  inspectMachOBinary,
  inspectMacosSigningAndGatekeeper,
  probeMacosHost,
  probeMacosRuntimeArch,
  sha256File,
  verifyMacosBinaryProvenance,
} from './runtime-probe.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const CONSOLE_BIN = fileURLToPath(new URL('../../../../packages/gateway-console/bin/console.mjs', import.meta.url))
const RECOVER_BIN = fileURLToPath(new URL('../../../../packages/gateway-packages/src/recover.mjs', import.meta.url))

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'ESRCH' ? false : err?.code === 'EPERM'
  }
}

async function bundleFile(relativeEntry, outFile) {
  mkdirSync(dirname(outFile), { recursive: true, mode: 0o755 })
  const res = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [relativeEntry],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    mainFields: ['module', 'main'],
    bundle: true,
    write: false,
    minify: true,
    define: { 'import.meta.main': 'false' },
    banner: {
      js: "import {createRequire as __requireModule} from 'node:module';const require=__requireModule(import.meta.url),__filename=import.meta.filename,__dirname=import.meta.dirname;",
    },
  })
  const bytes = Buffer.from(res.outputFiles[0].contents)
  writeFileSync(outFile, bytes, { mode: 0o644 })
  return bytes
}

async function bundleRuntimeEntry(relativeEntry) {
  const res = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [relativeEntry],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    mainFields: ['module', 'main'],
    bundle: true,
    write: false,
    minify: true,
    banner: {
      js: "import {createRequire as __requireModule} from 'node:module';const require=__requireModule(import.meta.url),__filename=import.meta.filename,__dirname=import.meta.dirname;",
    },
  })
  return Buffer.from(res.outputFiles[0].contents)
}

function buildSignedOfflineCatalog({ versions = ['1.0.0', '2.0.0'], dataEntryBytes, platformTag }) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const packages = []
  const files = {}

  for (const version of versions) {
    const taggedBytes = Buffer.concat([dataEntryBytes, Buffer.from(`\n// Union-macOS-${version}\n`)])
    const sha256 = createHash('sha256').update(taggedBytes).digest('hex')
    files[sha256] = taggedBytes.toString('base64')
    packages.push({
      manifest: {
        schemaVersion: 1,
        id: 'unidataengine',
        host: 'unidataengine',
        kind: 'runtime',
        version,
        platforms: [platformTag],
        operations: [],
        dependencies: {},
        conflicts: [],
      },
      files: [{ path: 'bin/entry.mjs', size: taggedBytes.length, sha256, executable: true }],
    })
  }

  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const offlineBytes = Buffer.from(JSON.stringify({ catalog: { publisher: 'union-test', payload, signature }, files }))

  return {
    offlineBytes,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    capabilityMap: Object.fromEntries(
      dataApproved.flatMap(pkg =>
        pkg.operations.map(op => [op.id, op.method === 'verifyTorsion' ? ['library', 'lean'] : ['library']]),
      ),
    ),
  }
}

/**
 * Installs a self-contained macOS user-dir Union runtime into `installDir`
 * (supports spaces & non-ASCII characters such as `测试 目录/工作区/Union 运行时`).
 */
export async function createIsolatedMacosInstall({
  installDir,
  stateDir,
  homeDir,
  arch = 'arm64',
  withUiAssets = true,
}) {
  const platformId = arch === 'x64' ? 'macos-x64' : 'macos-arm64'
  validateMatrixPlatformPath(platformId, installDir, { kind: 'user-path' })
  validateMatrixPlatformPath(platformId, stateDir, { kind: 'user-path' })

  mkdirSync(installDir, { recursive: true, mode: 0o755 })
  mkdirSync(join(installDir, 'runtime'), { recursive: true, mode: 0o755 })
  mkdirSync(join(installDir, 'bin'), { recursive: true, mode: 0o755 })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })

  const nodeDest = join(installDir, 'runtime', 'node')
  const hostMach = inspectMachOBinary(process.execPath)
  if (hostMach.isUniversal) {
    extractThinMachOSlice(process.execPath, arch, nodeDest)
  } else {
    if ((arch === 'arm64' && !hostMach.hasArm64) || (arch === 'x64' && !hostMach.hasX64)) {
      throw Object.assign(new Error(`Host node lacks ${arch} Mach-O slice`), { code: 'ARCH_MISMATCH' })
    }
    copyFileSync(process.execPath, nodeDest)
  }
  chmodSync(nodeDest, 0o755)

  await bundleFile('packages/gateway-console/bin/console.mjs', join(installDir, 'bin', 'console.mjs'))
  const dataEntryBytes = await bundleRuntimeEntry('scripts/platform/runtime/data.mjs')

  if (withUiAssets) {
    const srcUiDir = join(REPO_ROOT, 'packages/gateway-console/dist-ui')
    const manifestPath = join(srcUiDir, 'manifest.json')
    if (!existsSync(manifestPath)) {
      throw Object.assign(new Error(`Missing dist-ui bundle at ${srcUiDir}`), { code: 'UI_ASSETS_MISSING' })
    }
    const uiDir = join(installDir, 'dist-ui')
    mkdirSync(uiDir, { recursive: true, mode: 0o755 })
    for (const entry of readdirSync(srcUiDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        copyFileSync(join(srcUiDir, entry.name), join(uiDir, entry.name))
      }
    }
  }

  const { offlineBytes, publicKeyPem, capabilityMap } = buildSignedOfflineCatalog({
    versions: ['1.0.0', '2.0.0'],
    dataEntryBytes,
    platformTag: `darwin-${arch}`,
  })
  const offlinePath = join(installDir, 'offline.json')
  writeFileSync(offlinePath, offlineBytes, { mode: 0o644 })

  const configPath = join(installDir, 'config.json')
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        keys: { 'union-test': publicKeyPem },
        offline: './offline.json',
        engines: [
          {
            id: 'unidataengine',
            approved: dataApproved,
            autoStart: true,
            probeTimeoutMs: 3500,
            options: { owner: 'local', workspace: 'local' },
            optionalCapabilities: ['lean'],
            capabilityMap,
          },
        ],
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )

  const cliScript = `#!/bin/sh
set -eu
ROOT="$(CDPATH= cd -P -- "$(/usr/bin/dirname -- "$0")" && pwd)"
export UNI_GATEWAY_CONFIG="\${UNI_GATEWAY_CONFIG:-$ROOT/config.json}"
export UNI_CONSOLE_STATE_DIR="\${UNI_CONSOLE_STATE_DIR:-${stateDir}}"
${arch === 'x64' && process.arch !== 'x64' ? 'exec /usr/bin/arch -x86_64 "$ROOT/runtime/node" "$ROOT/bin/console.mjs" "$@"' : 'exec "$ROOT/runtime/node" "$ROOT/bin/console.mjs" "$@"'}
`
  const unigatewayPath = join(installDir, 'unigateway')
  writeFileSync(unigatewayPath, cliScript, { mode: 0o755 })

  // macOS Finder double-click / no-terminal reopen launcher:
  // reuses an already-running daemon on the same state root, or starts detached daemon cleanly.
  const commandScript = `#!/bin/sh
set -eu
ROOT="$(CDPATH= cd -P -- "$(/usr/bin/dirname -- "$0")" && pwd)"
export UNI_GATEWAY_CONFIG="\${UNI_GATEWAY_CONFIG:-$ROOT/config.json}"
export UNI_CONSOLE_STATE_DIR="\${UNI_CONSOLE_STATE_DIR:-${stateDir}}"
USE_ARCH_X64=${arch === 'x64' && process.arch !== 'x64' ? '1' : '0'}
run_node() {
  if [ "$USE_ARCH_X64" = "1" ]; then
    /usr/bin/arch -x86_64 "$ROOT/runtime/node" "$@"
  else
    "$ROOT/runtime/node" "$@"
  fi
}
STATUS_JSON="$(run_node "$ROOT/bin/console.mjs" --state-dir "$UNI_CONSOLE_STATE_DIR" status 2>/dev/null || printf '{"running":false}')"
IS_RUNNING="$(run_node -e 'const s=JSON.parse(process.argv[1]);process.stdout.write(s.running?"1":"0")' "$STATUS_JSON")"
if [ "$IS_RUNNING" = "1" ]; then
  if [ "\${UNI_OPEN_UI:-0}" = "1" ]; then
    if LINK_JSON="$(run_node "$ROOT/bin/console.mjs" --state-dir "$UNI_CONSOLE_STATE_DIR" link 2>/dev/null)"; then
      URL="$(run_node -e 'const s=JSON.parse(process.argv[1]);process.stdout.write(s.url||"")' "$LINK_JSON")"
      if [ -n "$URL" ]; then
        if ! open "$URL" >/dev/null 2>&1; then
          QUOTED_URL="$(run_node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$URL")"
          printf '{"reused":true,"fallback":"print-loopback-json-url","url":%s}\n' "$QUOTED_URL"
          exit 0
        fi
      fi
    fi
  fi
  printf '{"reused":true,"status":%s}\n' "$STATUS_JSON"
  exit 0
fi
if [ "\${UNI_WITH_UI:-0}" = "1" ]; then
  START_JSON="$(run_node "$ROOT/bin/console.mjs" --state-dir "$UNI_CONSOLE_STATE_DIR" start --with-ui --config "$UNI_GATEWAY_CONFIG")"
  if [ "\${UNI_OPEN_UI:-0}" = "1" ]; then
    LINK_JSON="$(run_node "$ROOT/bin/console.mjs" --state-dir "$UNI_CONSOLE_STATE_DIR" link 2>/dev/null || printf '{}')"
    URL="$(run_node -e 'const s=JSON.parse(process.argv[1]);process.stdout.write(s.url||"")' "$LINK_JSON")"
    if [ -n "$URL" ]; then
      if ! open "$URL" >/dev/null 2>&1; then
        QUOTED_URL="$(run_node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$URL")"
        printf '{"started":true,"reused":false,"fallback":"print-loopback-json-url","daemon":%s,"url":%s}\n' "$START_JSON" "$QUOTED_URL"
        exit 0
      fi
    fi
  fi
  printf '{"started":true,"reused":false,"daemon":%s}\n' "$START_JSON"
else
  START_JSON="$(run_node "$ROOT/bin/console.mjs" --state-dir "$UNI_CONSOLE_STATE_DIR" start --config "$UNI_GATEWAY_CONFIG")"
  printf '{"started":true,"reused":false,"daemon":%s}\n' "$START_JSON"
fi
`
  const commandPath = join(installDir, 'UniGateway.command')
  writeFileSync(commandPath, commandScript, { mode: 0o755 })

  validateMatrixPermissionAssertion(platformId, {
    kind: 'posix-mode',
    role: 'private-dir',
    mode: statSync(stateDir).mode,
  })
  validateMatrixPermissionAssertion(platformId, {
    kind: 'posix-mode',
    role: 'private-file',
    mode: statSync(configPath).mode,
  })
  validateMatrixPermissionAssertion(platformId, {
    kind: 'posix-mode',
    role: 'executable',
    mode: statSync(commandPath).mode,
  })

  return {
    installDir,
    stateDir,
    homeDir,
    unigatewayPath,
    commandPath,
    configPath,
    offlinePath,
    nodeDest,
    consoleBin: join(installDir, 'bin', 'console.mjs'),
  }
}

export async function rehearseUserInstallAndNoTerminalReopen({ rootDir, arch = 'arm64' }) {
  const spaceChineseRoot = join(rootDir, '测试 目录', '工作区', `Union 运行时 ${arch}`)
  const stateDir = join(rootDir, '测试 目录', '状态 根', `console-${arch}`)
  const homeDir = join(rootDir, '测试 目录', '用户 主目录')
  const tmpDir = join(rootDir, '测试 目录', '临时 目录')
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })

  const install = await createIsolatedMacosInstall({
    installDir: spaceChineseRoot,
    stateDir,
    homeDir,
    arch,
  })

  const fakeBin = join(rootDir, 'fake-bin')
  mkdirSync(fakeBin, { recursive: true, mode: 0o755 })
  // Deliberately stub `open` to fail so we test print-loopback-json-url fallback without launching a real browser.
  const failingOpen = join(fakeBin, 'open')
  writeFileSync(failingOpen, '#!/bin/sh\nexit 1\n', { mode: 0o755 })

  const baseEnv = {
    HOME: homeDir,
    TMPDIR: tmpDir,
    PATH: `${fakeBin}:/usr/bin:/bin`,
    UNI_CONSOLE_STATE_DIR: stateDir,
    UNI_GATEWAY_CONFIG: install.configPath,
  }

  try {
    // 1) Launch UniGateway.command with no controlling terminal (stdio: ignore on stdin, detached wrapper).
    const firstOut = await execFileAsync('/bin/sh', [install.commandPath], {
      cwd: homeDir,
      env: { ...baseEnv, UNI_WITH_UI: '1', UNI_OPEN_UI: '1' },
    })
    const first = JSON.parse(firstOut.stdout.trim())
    if (!first.started || first.reused !== false || first.fallback !== 'print-loopback-json-url') {
      throw new Error(`Unexpected first launch output: ${firstOut.stdout}`)
    }
    const initialPid = first.daemon.pid
    const initialInstanceId = first.daemon.instanceId
    if (!isPidAlive(initialPid)) throw new Error('Detached daemon did not survive UniGateway.command exit')

    // 2) Verify /health, served dist-ui index.html, POSIX 0600 permissions, and zero secrets in logs.
    const healthRes = await fetch(`${first.daemon.origin}/health`)
    const health = validateManagementStatusPayload(await healthRes.json())
    if (!health.uiAttached || health.mode !== 'with-ui') {
      throw new Error(`Expected with-ui health payload, got ${JSON.stringify(health)}`)
    }
    const uiRes = await fetch(`${first.daemon.origin}/`)
    const uiHtml = await uiRes.text()
    if (uiRes.status !== 200 || !uiHtml.includes('UniGateway')) {
      throw new Error(`Expected 200 UniGateway dist-ui page, got status=${uiRes.status}`)
    }
    const discoveryStat = statSync(join(stateDir, 'console.json'))
    validateMatrixPermissionAssertion(arch === 'x64' ? 'macos-x64' : 'macos-arm64', {
      kind: 'posix-mode',
      role: 'private-file',
      mode: discoveryStat.mode,
    })
    const secret = JSON.parse(readFileSync(join(stateDir, 'console.json'), 'utf8')).secret
    const logText = readFileSync(join(stateDir, 'logs', 'console.log'), 'utf8')
    if (logText.includes(secret) || logText.includes('#')) {
      // Allow normal `#` comments if any, but verify launch nonce / secret is never logged
      if (logText.includes(secret)) throw new Error('Discovery secret leaked into console.log')
    }
    const launchUrl = new URL(first.url)
    if (logText.includes(launchUrl.hash.slice(1))) {
      throw new Error('Launch nonce leaked into console.log')
    }

    // 3) Reopen without terminal: must reuse existing daemon PID and instanceId.
    const secondOut = await execFileAsync('/bin/sh', [install.commandPath], {
      cwd: rootDir,
      env: { ...baseEnv, UNI_OPEN_UI: '1' },
    })
    const second = JSON.parse(secondOut.stdout.trim())
    if (!second.reused || second.fallback !== 'print-loopback-json-url') {
      throw new Error(`Unexpected reopen output: ${secondOut.stdout}`)
    }
    const statusAfterReopen = await getDaemonStatus(stateDir)
    if (statusAfterReopen.pid !== initialPid || statusAfterReopen.instanceId !== initialInstanceId) {
      throw new Error('Reopen did not reuse running daemon instance')
    }

    // 4) Stop via unigateway CLI wrapper in space+Chinese path.
    const stopOut = await execFileAsync(install.unigatewayPath, ['stop'], {
      cwd: rootDir,
      env: baseEnv,
    })
    const stopped = JSON.parse(stopOut.stdout.trim())
    if (!stopped.stopped || stopped.pid !== initialPid) {
      throw new Error(`Unexpected stop result: ${stopOut.stdout}`)
    }
    if (existsSync(join(homeDir, '.vscode'))) {
      throw new Error('User-dir install unexpectedly touched .vscode')
    }

    return {
      passed: true,
      arch,
      installDir: install.installDir,
      stateDir,
      initialPid,
      initialInstanceId,
      healthStatus: health.status,
      reopenedSameInstance: true,
      openFallback: first.fallback,
      stoppedCleanly: true,
    }
  } finally {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* already stopped */
    }
  }
}

export async function rehearseDualInstanceAndCrashRecovery({ rootDir }) {
  const stateA = join(rootDir, '实例 A 目录', 'console')
  const stateB = join(rootDir, '实例 B 目录', 'console')
  mkdirSync(stateA, { recursive: true, mode: 0o700 })
  mkdirSync(stateB, { recursive: true, mode: 0o700 })

  const configFile = join(rootDir, 'empty-config.json')
  writeFileSync(configFile, JSON.stringify({ engines: [] }), { mode: 0o600 })

  try {
    // 1) Concurrent start race on stateA -> 1 succeeds, 1 rejects with ALREADY_RUNNING.
    const race = await Promise.allSettled([
      startConsole({ stateDir: stateA, config: { engines: [] } }),
      startConsole({ stateDir: stateA, config: { engines: [] } }),
    ])
    const okRace = race.filter(r => r.status === 'fulfilled')
    const errRace = race.filter(r => r.status === 'rejected')
    if (okRace.length !== 1 || errRace.length !== 1 || errRace[0].reason?.code !== 'ALREADY_RUNNING') {
      throw new Error('Concurrent state lock did not enforce single instance')
    }
    await okRace[0].value.close()

    // 2) Two isolated state roots run simultaneously.
    const daemonA = await startDaemon({ stateDir: stateA, configFile })
    const daemonB = await startDaemon({ stateDir: stateB, configFile })
    if (daemonA.pid === daemonB.pid || daemonA.origin === daemonB.origin) {
      throw new Error('Isolated state roots collided')
    }

    // Duplicate startDaemon on stateA must reject ALREADY_RUNNING without harming daemonA.
    let duplicateCode = null
    try {
      await startDaemon({ stateDir: stateA, configFile })
    } catch (err) {
      duplicateCode = err?.code
    }
    if (duplicateCode !== 'ALREADY_RUNNING') {
      throw new Error(`Expected ALREADY_RUNNING, got ${duplicateCode}`)
    }

    // 3) Seed task artifact under stateA/data, SIGKILL daemonA, verify stale cleanup preserves data and leaves daemonB intact.
    const keepDir = join(stateA, 'data', 'unidataengine')
    mkdirSync(keepDir, { recursive: true, mode: 0o700 })
    const keepFile = join(keepDir, 'task-keep.json')
    writeFileSync(keepFile, JSON.stringify({ task: '保留任务', ok: true }), { mode: 0o600 })

    process.kill(daemonA.pid, 'SIGKILL')
    for (let i = 0; i < 60 && isPidAlive(daemonA.pid); i++) {
      await new Promise(r => setTimeout(r, 25))
    }
    if (isPidAlive(daemonA.pid)) throw new Error('daemonA survived SIGKILL')

    const statusA = await getDaemonStatus(stateA)
    if (statusA.running !== false || statusA.staleCleaned !== true) {
      throw new Error(`Expected staleCleaned=true after SIGKILL, got ${JSON.stringify(statusA)}`)
    }
    if (readFileSync(keepFile, 'utf8') !== JSON.stringify({ task: '保留任务', ok: true })) {
      throw new Error('Task data lost during stale lock cleanup')
    }
    const statusB = await getDaemonStatus(stateB)
    if (!statusB.running || statusB.pid !== daemonB.pid) {
      throw new Error('daemonB was affected by daemonA crash cleanup')
    }

    // 4) Unsafe permissions (0o644) on console.json rejected with UNSAFE_STATE.
    chmodSync(join(stateB, 'console.json'), 0o644)
    let unsafeCode = null
    try {
      await requestConsole(stateB, 'status', [])
    } catch (err) {
      unsafeCode = err?.code
    } finally {
      chmodSync(join(stateB, 'console.json'), 0o600)
    }
    if (unsafeCode !== 'UNSAFE_STATE') {
      throw new Error(`Expected UNSAFE_STATE for 0644 console.json, got ${unsafeCode}`)
    }

    await stopDaemon(stateB)
    return {
      passed: true,
      concurrentAlreadyRunningRejected: true,
      duplicateAlreadyRunningRejected: true,
      staleCleanedPreservedData: true,
      unsafePermissionsCode: unsafeCode,
    }
  } finally {
    for (const dir of [stateA, stateB]) {
      try {
        await stopDaemon(dir)
      } catch {
        /* ignore */
      }
    }
  }
}

export async function rehearseSleepWakeReconnect({ rootDir }) {
  const stateDir = join(rootDir, '休眠 重连', 'console')
  const unionStateDir = join(rootDir, '休眠 重连', 'union-state')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  mkdirSync(unionStateDir, { recursive: true, mode: 0o700 })

  const install = await createIsolatedMacosInstall({
    installDir: join(rootDir, '休眠 重连', 'app'),
    stateDir,
    homeDir: join(rootDir, '休眠 重连', 'home'),
    arch: 'arm64',
    withUiAssets: false,
  })

  try {
    const started = await startDaemon({ stateDir, configFile: install.configPath })
    const plan = await requestConsole(stateDir, 'plan', ['install', 'unidataengine@1.0.0'])
    await requestConsole(stateDir, 'apply', [plan.id])
    const clientCreds = await requestConsole(stateDir, 'client', [
      { userId: 'local', workspaceId: 'local', entry: 'workflow' },
    ])

    // Seed active-server.json + instances/<pid>.json for auto discovery test.
    mkdirSync(join(unionStateDir, 'instances'), { recursive: true, mode: 0o700 })
    writeFileSync(
      join(unionStateDir, 'active-server.json'),
      JSON.stringify({ pid: started.pid, serverUrl: started.rpcUrl, startedAt: new Date().toISOString() }),
      { mode: 0o600 },
    )
    writeFileSync(
      join(unionStateDir, 'instances', `${started.pid}.json`),
      JSON.stringify({ pid: started.pid, serverUrl: started.rpcUrl, startedAt: new Date().toISOString() }),
      { mode: 0o600 },
    )

    const client = new GatewayRemoteClient({
      serverUrl: 'auto',
      token: clientCreds.token,
      timeoutMs: 350,
      discovery: { stateDir: unionStateDir, probeTimeoutMs: 300 },
    })

    const beforeSleep = await client.ping(1500)
    if (beforeSleep.serviceId !== 'unigateway') throw new Error('Unexpected health before sleep')

    // Part A: Simulate macOS App Nap / Sleep via SIGSTOP, verify timeout without hang, then SIGCONT wake reconnect.
    process.kill(started.pid, 'SIGSTOP')
    let sleepErrorCode = null
    try {
      await client.ping(250)
    } catch (err) {
      sleepErrorCode = err?.code ?? 'TIMEOUT'
    } finally {
      process.kill(started.pid, 'SIGCONT')
    }
    if (sleepErrorCode !== 'TIMEOUT' && sleepErrorCode !== 'NETWORK_ERROR') {
      throw new Error(`Expected TIMEOUT/NETWORK_ERROR during SIGSTOP sleep, got ${sleepErrorCode}`)
    }

    const afterWakeSamePid = await client.ping(2500)
    if (afterWakeSamePid.serviceId !== 'unigateway') throw new Error('Failed to recover after SIGCONT wake')

    // Part B: Simulate daemon restart on a new port after wake, with stale active-server.json -> self-heal discovery.
    const restarted = await restartDaemon({ stateDir, configFile: install.configPath })
    if (restarted.pid === started.pid || restarted.rpcUrl === started.rpcUrl) {
      throw new Error('Expected new pid and ephemeral rpcUrl on restart')
    }
    const newCreds = await requestConsole(stateDir, 'client', [
      { userId: 'local', workspaceId: 'local', entry: 'workflow' },
    ])
    writeFileSync(
      join(unionStateDir, 'instances', `${restarted.pid}.json`),
      JSON.stringify({ pid: restarted.pid, serverUrl: restarted.rpcUrl, startedAt: new Date().toISOString() }),
      { mode: 0o600 },
    )
    // Intentionally leave active-server.json pointing to the dead port (`started.rpcUrl`)!
    const healedResolution = await resolveActiveServer('auto', {
      stateDir: unionStateDir,
      probeTimeoutMs: 400,
      selfHeal: true,
    })
    if (!healedResolution.healed || healedResolution.url !== restarted.rpcUrl) {
      throw new Error(`Expected discovery self-heal to ${restarted.rpcUrl}, got ${JSON.stringify(healedResolution)}`)
    }

    const healedClient = new GatewayRemoteClient({
      serverUrl: 'auto',
      token: newCreds.token,
      timeoutMs: 2000,
      discovery: { stateDir: unionStateDir, probeTimeoutMs: 400 },
    })
    const afterRebind = await healedClient.ping(2000)
    if (afterRebind.serviceId !== 'unigateway' || healedClient.currentServerUrl !== restarted.rpcUrl) {
      throw new Error('Self-healed client failed to rebind after daemon wake/restart')
    }

    await stopDaemon(stateDir)
    return {
      passed: true,
      sleepErrorCode,
      recoveredSamePid: true,
      discoveryHealed: healedResolution.healed,
      reboundUrl: healedClient.currentServerUrl,
    }
  } finally {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  }
}

export async function rehearseNoLeanDegradation({ rootDir }) {
  const stateDir = join(rootDir, '无Lean 降级', 'console')
  const emptyBin = join(rootDir, 'empty-lean-bin')
  mkdirSync(emptyBin, { recursive: true, mode: 0o755 })

  const install = await createIsolatedMacosInstall({
    installDir: join(rootDir, '无Lean 降级', 'app'),
    stateDir,
    homeDir: join(rootDir, '无Lean 降级', 'home'),
    arch: 'arm64',
    withUiAssets: false,
  })

  const origPath = process.env.PATH
  // Run worker fork in an environment with ZERO `lean` binary in PATH.
  process.env.PATH = `${dirname(process.execPath)}:${emptyBin}:/usr/bin:/bin`
  try {
    const app = await createManagement({
      stateDir,
      config: JSON.parse(readFileSync(install.configPath, 'utf8').replace('"./offline.json"', JSON.stringify(install.offlinePath))),
    })
    try {
      const plan = await app.execute('plan', ['install', 'unidataengine@2.0.0'])
      await app.execute('apply', [plan.id])
      const probe = await app.execute('probe', ['unidataengine'])
      const health = app.health({ instanceId: 'no-lean-test', uiAttached: false, rpcAvailable: true })
      const validatedHealth = validateManagementStatusPayload(health)

      if (probe.capabilities.library?.available !== true) {
        throw new Error(`Expected library capability available=true, got ${JSON.stringify(probe)}`)
      }
      if (probe.capabilities.lean?.available !== false || !probe.capabilities.lean?.recovery) {
        throw new Error(`Expected lean unavailable with recovery diagnostic, got ${JSON.stringify(probe)}`)
      }
      if (validatedHealth.status !== 'degraded') {
        throw new Error(`Expected health.status=degraded without Lean, got ${validatedHealth.status}`)
      }

      // Grant core storage write/read & verify core works with Chinese & space content while Lean is missing.
      const actor = { userId: 'local', workspaceId: 'local', entry: 'workflow' }
      await app.execute('grant', [{ id: 'g-write', operationId: 'storage.resources.storeText', permissions: ['write'], userId: 'local', workspaceId: 'local' }])
      await app.execute('grant', [{ id: 'g-read', operationId: 'storage.resources.search', permissions: ['read'], userId: 'local', workspaceId: 'local' }])
      await app.execute('grant', [{ id: 'g-torsion', operationId: 'abstract.graph.verifyTorsion', permissions: ['read', 'write'], userId: 'local', workspaceId: 'local' }])

      const session = app.gateway.open(actor)
      const stored = await session.call({
        ns: 'storage.resources',
        method: 'storeText',
        params: { key: '中文 笔记', title: '无 Lean 核验', body: '在缺少 Lean 时核心存储照常工作', expectedRevision: '' },
        idempotencyKey: 'no-lean-store-1',
      })
      if (!stored?.id) throw new Error('Core storage.resources.storeText failed in no-Lean degraded mode')

      const hits = await session.call({
        ns: 'storage.resources',
        method: 'search',
        params: { query: '无 Lean' },
      })
      if (!Array.isArray(hits) || hits.length === 0) {
        throw new Error('Core storage.resources.search returned no results')
      }

      // Lean-dependent operation must fail cleanly with NOT_FOUND without crashing core.
      let torsionCode = null
      try {
        await session.call({
          ns: 'abstract.graph',
          method: 'verifyTorsion',
          params: { id: 'demo', revision: 'r1', crystal: { workspace: 'local', id: 'c1', revision: 'r1' } },
        })
      } catch (err) {
        torsionCode = err?.code
      }
      if (torsionCode !== 'NOT_FOUND') {
        throw new Error(`Expected NOT_FOUND for verifyTorsion without Lean, got ${torsionCode}`)
      }

      // Verify core engine is still alive after failed Lean call.
      const postProbe = await app.execute('probe', ['unidataengine'])
      if (!postProbe.ready || postProbe.capabilities.library?.available !== true) {
        throw new Error('Core engine crashed after Lean-only operation rejection')
      }

      return {
        passed: true,
        libraryAvailable: probe.capabilities.library.available,
        leanAvailable: probe.capabilities.lean.available,
        leanRecovery: probe.capabilities.lean.recovery,
        healthStatus: validatedHealth.status,
        coreWriteId: stored.id,
        torsionRejectedCode: torsionCode,
      }
    } finally {
      await app.close()
    }
  } finally {
    process.env.PATH = origPath
  }
}

export async function rehearseInterruptedUpgradeAndRollback({ rootDir }) {
  const workDir = join(rootDir, '升级 中断与回退', 'state')
  const pkgRoot = join(workDir, 'packages')
  const dataDir = join(workDir, 'data', 'unidataengine')
  mkdirSync(pkgRoot, { recursive: true, mode: 0o700 })
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })

  const install = await createIsolatedMacosInstall({
    installDir: join(rootDir, '升级 中断与回退', 'app'),
    stateDir: workDir,
    homeDir: join(rootDir, '升级 中断与回退', 'home'),
    arch: 'arm64',
    withUiAssets: false,
  })

  const config = JSON.parse(readFileSync(install.configPath, 'utf8').replace('"./offline.json"', JSON.stringify(install.offlinePath)))
  const app = await createManagement({ stateDir: workDir, config })

  try {
    // 1) Install v1.0.0, verify initial rollback before update rejects with NO_PREVIOUS, and write real SQLite state.
    const installPlan = await app.execute('plan', ['install', 'unidataengine@1.0.0'])
    await app.execute('apply', [installPlan.id])
    let initialRollbackCode = null
    try {
      await app.execute('plan', ['rollback', 'unidataengine'])
    } catch (err) {
      initialRollbackCode = err?.code
    }
    if (initialRollbackCode !== 'NO_PREVIOUS') {
      throw new Error(`Expected NO_PREVIOUS before any update, got ${initialRollbackCode}`)
    }
    await app.execute('grant', [{ id: 'g-write', operationId: 'storage.resources.storeText', permissions: ['write'], userId: 'local', workspaceId: 'local' }])
    await app.execute('grant', [{ id: 'g-read', operationId: 'storage.resources.search', permissions: ['read'], userId: 'local', workspaceId: 'local' }])
    const session = app.gateway.open({ userId: 'local', workspaceId: 'local', entry: 'workflow' })
    const saved = await session.call({
      ns: 'storage.resources',
      method: 'storeText',
      params: { key: 'rollback-baseline', title: 'v1 baseline', body: '升级前基线内容', expectedRevision: '' },
      idempotencyKey: 'upgrade-base-1',
    })
    if (!saved?.id) throw new Error('Failed to write v1 baseline record')

    const dbPath = join(dataDir, 'data.sqlite')
    await app.execute('stop', ['unidataengine'])
    await app.close()

    // 2) Simulate an interrupted upgrade mid-flight in a child updater process that crashes/exits
    // before journal.complete(), leaving a dead owner PID in pending_update and an interrupted SQLite write.
    const crashScript = `
      import { readFileSync } from 'node:fs'
      import { DatabaseSync } from 'node:sqlite'
      import { createPackageManager } from ${JSON.stringify(new URL('../../../../packages/gateway-packages/src/index.mjs', import.meta.url).href)}
      import { beginUpdate } from ${JSON.stringify(RECOVER_BIN)}
      const pkgRoot = ${JSON.stringify(pkgRoot)}
      const dbPath = ${JSON.stringify(dbPath)}
      const offlinePath = ${JSON.stringify(install.offlinePath)}
      const keys = ${JSON.stringify(config.keys)}
      const mgr = createPackageManager({ root: pkgRoot, keys, source: undefined })
      const catalog = await mgr.catalog(readFileSync(offlinePath))
      const v2Plan = mgr.plan(catalog, [{ id: 'unidataengine', version: '2.0.0' }])
      const downloaded = await mgr.download(v2Plan, { confirm: v2Plan.id })
      const staged = mgr.stage(mgr.verify(downloaded))
      const journal = beginUpdate(pkgRoot, v2Plan, staged.slots)
      journal.backup(dbPath)
      const db = new DatabaseSync(dbPath)
      db.exec("CREATE TABLE IF NOT EXISTS interrupted_marker(id INTEGER PRIMARY KEY, note TEXT); INSERT INTO interrupted_marker(note) VALUES ('interrupted-v2');")
      db.close()
      journal.close()
      mgr.close()
      process.stdout.write(v2Plan.id)
      process.exit(1)
    `
    const crashRes = spawnSync(process.execPath, ['--input-type=module', '-e', crashScript], {
      cwd: rootDir,
      encoding: 'utf8',
    })
    if (crashRes.status !== 1) {
      throw new Error(`Expected simulated updater crash exit 1, got ${crashRes.status}: ${crashRes.stderr}`)
    }
    const interruptedPlanId = crashRes.stdout.trim()
    const beforeSnapshotSha256 = sha256File(join(pkgRoot, 'recovery', interruptedPlanId, 'before.sqlite'))

    // Run standalone CLI recovery entrypoint (packages/gateway-packages/src/recover.mjs) just like launch recovery.
    const recoverOut = await execFileAsync(process.execPath, [RECOVER_BIN, realpathSync(pkgRoot)], {
      cwd: rootDir,
      env: { HOME: rootDir, TMPDIR: rootDir, PATH: '/usr/bin:/bin' },
    })
    const recoverJson = JSON.parse(recoverOut.stdout.trim())
    if (!recoverJson.restored || !recoverJson.preserved) {
      throw new Error(`Expected restored=true & preserved=true from recover.mjs, got ${recoverOut.stdout}`)
    }
    const restoredSha256 = sha256File(dbPath)
    if (restoredSha256 !== beforeSnapshotSha256) {
      throw new Error(`Database checksum mismatch after recovery: ${restoredSha256} !== ${beforeSnapshotSha256}`)
    }
    const recoveryFiles = readdirSync(join(pkgRoot, 'recovery', interruptedPlanId))
    const retainedFile = recoveryFiles.find(name => name.startsWith('interrupted-') && name.endsWith('.sqlite'))
    if (!retainedFile) {
      throw new Error(`Expected retained interrupted-*.sqlite in recovery dir, found ${recoveryFiles.join(', ')}`)
    }

    // 3) Reopen management console, verify v1.0.0 active & data intact, upgrade to v2.0.0, then rollback to v1.0.0.
    const reopened = await createManagement({ stateDir: workDir, config })
    try {
      const beforeUpdateStatus = await reopened.execute('status')
      if (beforeUpdateStatus.installed.find(p => p.id === 'unidataengine')?.version !== '1.0.0') {
        throw new Error('Expected unidataengine@1.0.0 active after interrupted upgrade recovery')
      }
      const updatePlan = await reopened.execute('plan', ['update', 'unidataengine'])
      await reopened.execute('apply', [updatePlan.id])
      const afterUpdateStatus = await reopened.execute('status')
      if (afterUpdateStatus.installed.find(p => p.id === 'unidataengine')?.version !== '2.0.0') {
        throw new Error('Expected unidataengine@2.0.0 after update')
      }
      const rollbackPlan = await reopened.execute('plan', ['rollback', 'unidataengine'])
      await reopened.execute('apply', [rollbackPlan.id])
      const afterRollbackStatus = await reopened.execute('status')
      const rolledItem = afterRollbackStatus.installed.find(p => p.id === 'unidataengine')
      if (rolledItem?.version !== '1.0.0' || rolledItem?.previous !== '2.0.0') {
        throw new Error(`Expected unidataengine@1.0.0 (previous 2.0.0) after rollback, got ${JSON.stringify(rolledItem)}`)
      }

      return {
        passed: true,
        baselineDbSha256: beforeSnapshotSha256,
        restoredDbSha256: restoredSha256,
        interruptedRecoveryRestored: recoverJson.restored,
        interruptedCopyPreserved: recoverJson.preserved,
        retainedFile,
        upgradedTo: '2.0.0',
        rolledBackTo: '1.0.0',
        initialNoPreviousCode: initialRollbackCode,
      }
    } finally {
      await reopened.close()
    }
  } finally {
    try {
      await app.close()
    } catch {
      /* ignore */
    }
  }
}

export async function rehearseArchMatrixAndRosetta({ rootDir }) {
  const host = probeMacosHost()
  const arm64Probe = probeMacosRuntimeArch({ platformId: 'macos-arm64', hostInfo: host })
  const x64Probe = probeMacosRuntimeArch({ platformId: 'macos-x64', hostInfo: host })
  const signingInfo = inspectMacosSigningAndGatekeeper(process.execPath)

  // Negative check: extract arm64 thin slice, rename it to fake x64, ensure provenance rejects ARCH_MISMATCH.
  const thinDir = join(rootDir, 'arch-provenance')
  mkdirSync(thinDir, { recursive: true, mode: 0o755 })
  const hostMach = inspectMachOBinary(process.execPath)
  const arm64SlicePath = join(thinDir, 'unigateway-node-macos-x64-spoofed')
  if (hostMach.isUniversal) {
    extractThinMachOSlice(process.execPath, 'arm64', arm64SlicePath)
  } else {
    copyFileSync(process.execPath, arm64SlicePath)
  }

  let spoofRejectedCode = null
  try {
    verifyMacosBinaryProvenance({
      platformId: 'macos-x64',
      binaryPath: arm64SlicePath,
      hostInfo: host,
    })
  } catch (err) {
    spoofRejectedCode = err?.code
  }
  if (spoofRejectedCode !== 'ARCH_MISMATCH') {
    throw new Error(`Expected ARCH_MISMATCH when spoofing arm64 as macos-x64, got ${spoofRejectedCode}`)
  }

  // If Rosetta 2 and x86_64 slice are genuinely available, verify daemon start/status/stop using the genuine Mach-O x86_64 slice.
  let rosettaDaemonResult = {
    executed: false,
    status: 'not-run',
    nativeIntelHardware: 'unverified',
    reason: x64Probe.reason,
  }
  if (x64Probe.status === 'rosetta2-translated' || x64Probe.status === 'real-tested') {
    const x64Install = await createIsolatedMacosInstall({
      installDir: join(rootDir, '测试 目录', 'x64 Rosetta 隔离'),
      stateDir: join(rootDir, '测试 目录', 'x64-state'),
      homeDir: join(rootDir, '测试 目录', 'x64-home'),
      arch: 'x64',
      withUiAssets: false,
    })
    const x64Provenance = verifyMacosBinaryProvenance({
      platformId: 'macos-x64',
      binaryPath: x64Install.nodeDest,
      hostInfo: host,
    })
    const envX64 = {
      HOME: x64Install.homeDir,
      TMPDIR: rootDir,
      PATH: '/usr/bin:/bin',
      UNI_CONSOLE_STATE_DIR: x64Install.stateDir,
      UNI_GATEWAY_CONFIG: x64Install.configPath,
    }
    try {
      const startRes = await execFileAsync(x64Install.unigatewayPath, ['start'], { env: envX64 })
      const started = JSON.parse(startRes.stdout.trim())
      const statusRes = await execFileAsync(x64Install.unigatewayPath, ['status'], { env: envX64 })
      const status = JSON.parse(statusRes.stdout.trim())
      const stopRes = await execFileAsync(x64Install.unigatewayPath, ['stop'], { env: envX64 })
      const stopped = JSON.parse(stopRes.stdout.trim())
      rosettaDaemonResult = {
        executed: true,
        status: host.arch === 'x64' ? 'real-tested' : 'rosetta2-translated',
        nativeIntelHardware: host.arch === 'x64' ? 'real-tested' : 'unverified',
        machFormat: x64Provenance.provenance.executableFormat,
        machSha256: x64Provenance.mach.sha256,
        startedPid: started.pid,
        statusRunning: status.running,
        stopped: stopped.stopped,
      }
    } finally {
      try {
        await stopDaemon(x64Install.stateDir)
      } catch {
        /* ignore */
      }
    }
  }

  return {
    host,
    arm64: arm64Probe,
    x64: {
      probe: x64Probe,
      daemon: rosettaDaemonResult,
    },
    spoofRejectedCode,
    signingInfo,
  }
}

export async function runMacosFullRehearsal({ outDir } = {}) {
  const ownTemp = !outDir
  const root = outDir ? resolve(outDir) : mkdtempSync(join(tmpdir(), 'union-macos-142-'))
  mkdirSync(root, { recursive: true, mode: 0o700 })

  try {
    const archMatrix = await rehearseArchMatrixAndRosetta({ rootDir: join(root, 'arch') })
    const userInstall = await rehearseUserInstallAndNoTerminalReopen({ rootDir: join(root, 'install'), arch: 'arm64' })
    const locking = await rehearseDualInstanceAndCrashRecovery({ rootDir: join(root, 'lock') })
    const sleepWake = await rehearseSleepWakeReconnect({ rootDir: join(root, 'sleep') })
    const noLean = await rehearseNoLeanDegradation({ rootDir: join(root, 'nolean') })
    const upgradeRollback = await rehearseInterruptedUpgradeAndRollback({ rootDir: join(root, 'upgrade') })

    const ciSemantics = [
      assertCiResultSemantics({
        capabilityId: 'unigateway-headless-daemon',
        environmentId: 'macos-arm64:desktop',
        status: 'passed',
        passed: true,
      }),
      assertCiResultSemantics({
        capabilityId: 'non-ascii-and-space-paths',
        environmentId: 'macos-arm64:desktop',
        status: 'passed',
        passed: true,
      }),
      assertCiResultSemantics({
        capabilityId: 'native-runtime-provenance-check',
        environmentId: 'macos-x64:desktop',
        status: 'skipped',
        passed: false,
        reason:
          archMatrix.x64.daemon.nativeIntelHardware === 'unverified'
            ? 'Native Intel x86_64 macOS hardware & CI runner are unavailable (verified only via Rosetta 2 on Apple Silicon when available).'
            : 'Verified on native Intel host.',
      }),
    ]

    const report = {
      issue: 142,
      reviewIssue: 116,
      platformSummary: {
        'macos-arm64': {
          status: archMatrix.arm64.status,
          nativeHardware: archMatrix.arm64.nativeHardware,
          executableFormat: 'Mach-O-arm64',
        },
        'macos-x64': {
          status: archMatrix.x64.daemon.nativeIntelHardware === 'real-tested' ? 'real-tested' : 'unverified',
          rosetta2Status: archMatrix.x64.daemon.status,
          nativeIntelHardware: archMatrix.x64.daemon.nativeIntelHardware,
          executableFormat: 'Mach-O-x86_64',
        },
      },
      signingAndNotarization: {
        hostNodeBinary: archMatrix.signingInfo,
        unionReleaseBundle: {
          codeSigned: false,
          notarized: false,
          integrityMechanism: 'Ed25519 offline catalog signature + SHA256SUMS',
          note: 'Tests do not use Apple Developer signing keys or bypass Gatekeeper/spctl policies.',
        },
      },
      checks: {
        archMatrix,
        userInstall,
        locking,
        sleepWake,
        noLean,
        upgradeRollback,
      },
      ciSemantics,
    }

    if (outDir) {
      writeFileSync(join(root, 'macos-rehearsal-report.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
    }
    return report
  } finally {
    if (ownTemp) {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  const report = await runMacosFullRehearsal({ outDir: values.out })
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `macOS rehearsal complete: macos-arm64=${report.platformSummary['macos-arm64'].status}, ` +
        `macos-x64(native)=${report.platformSummary['macos-x64'].nativeIntelHardware}, ` +
        `macos-x64(rosetta2)=${report.platformSummary['macos-x64'].rosetta2Status}`,
    )
  }
}
