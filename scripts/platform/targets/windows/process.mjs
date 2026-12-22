import { execFile, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  cleanupStaleState,
  getDaemonStatus,
  readPrivateDiscovery,
  readPrivateJson,
  statePaths,
} from '../../../../packages/gateway-console/src/daemon.mjs'
import { buildWindowsWorkerEnv } from './launcher.mjs'
import { validateWindowsPath } from './paths.mjs'

const execFileAsync = promisify(execFile)

export function isWindowsPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    if (error?.code === 'EPERM') return true
    throw error
  }
}

async function probeOrigin(origin, timeoutMs = 500) {
  try {
    const res = await fetch(`${origin}/health`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { reachable: false, status: res.status }
    return { reachable: true, data: await res.json() }
  } catch (error) {
    return { reachable: false, code: error?.cause?.code ?? error?.code }
  }
}

export function buildTaskkillArgs(pid, { tree = true, force = false } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw Object.assign(new Error('Invalid PID'), { code: 'INVALID_PID' })
  }
  const args = ['/PID', String(pid)]
  if (tree) args.push('/T')
  if (force) args.push('/F')
  return args
}

/**
 * Spawns a detached background daemon suitable for Windows x64:
 * - Uses `detached: true` and `windowsHide: true` (no visible console window flash)
 * - Injects required Windows environment vars (SystemRoot, COMSPEC, WINDIR, PATH, TEMP, TMP)
 * - Does not depend on any POSIX shell (/bin/sh)
 */
export async function spawnDetachedWindowsDaemon({
  stateDir,
  entrypoint,
  configFile,
  port = 0,
  rpcPort = 0,
  withUi = false,
  execPath = process.execPath,
  env = process.env,
  spawnImpl = spawn,
  timeoutMs = 15_000,
}) {
  validateWindowsPath(stateDir, { kind: 'user-path' })
  const paths = statePaths(stateDir)
  mkdirSync(paths.root, { recursive: true })
  mkdirSync(paths.logDir, { recursive: true })

  const preflight = await cleanupStaleState(paths.root)
  if (preflight.running) {
    throw Object.assign(new Error('ALREADY_RUNNING'), { code: 'ALREADY_RUNNING' })
  }

  const args = [entrypoint, '--state-dir', paths.root, 'serve', '--port', String(port), '--rpc-port', String(rpcPort)]
  if (configFile) args.push('--config', resolve(configFile))
  if (withUi) args.push('--with-ui')

  const childEnv = buildWindowsWorkerEnv(env, {
    UNI_CONSOLE_DAEMON_CHILD: '1',
    ...(env.UNI_GATEWAY_CONFIG ? { UNI_GATEWAY_CONFIG: env.UNI_GATEWAY_CONFIG } : {}),
  })

  const logFd = openSync(paths.logFile, 'a')
  let child
  let exited = false
  let exitCode = null
  try {
    child = spawnImpl(execPath, args, {
      cwd: paths.root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env: childEnv,
    })
  } finally {
    closeSync(logFd)
  }

  child.once('exit', code => {
    exited = true
    exitCode = code
  })

  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      if (exited) {
        if (existsSync(paths.lockFile)) {
          const lock = readPrivateJson(paths.lockFile)
          if (lock?.pid === child.pid) await cleanupStaleState(paths.root)
        }
        throw Object.assign(new Error(exitCode === 0 ? 'EARLY_EXIT' : 'START_FAILED'), {
          code: exitCode === 0 ? 'EARLY_EXIT' : 'START_FAILED',
        })
      }
      const meta = readPrivateJson(paths.pidFile)
      if (meta && meta.pid === child.pid && meta.origin) {
        const probe = await probeOrigin(meta.origin, 500)
        if (probe.reachable && probe.data?.pid === child.pid) {
          child.unref?.()
          return {
            daemon: true,
            instanceId: meta.instanceId,
            pid: child.pid,
            mode: meta.mode,
            uiAttached: meta.uiAttached,
            origin: meta.origin,
            rpcUrl: meta.rpcUrl,
            stateRoot: paths.root,
            logFile: paths.logFile,
            windowsHide: true,
          }
        }
      }
      await new Promise(r => setTimeout(r, 40))
    }
    throw Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })
  } catch (error) {
    if (!exited && child.pid) {
      await terminateWindowsProcessTree(child.pid, {
        platform: process.platform,
      }).catch(() => {})
    }
    await cleanupStaleState(paths.root)
    throw error
  }
}

/**
 * Terminates a Windows process tree cleanly:
 * 1. When management `origin` + `secret` exist, sends graceful HTTP `daemon.stop` first.
 * 2. Falls back to `taskkill.exe /PID <pid> /T` and then `taskkill.exe /PID <pid> /T /F` on win32
 *    (or injected `execFileImpl` when testing Windows taskkill invocation on non-Windows).
 * 3. Never executes POSIX `kill -9`.
 */
export async function terminateWindowsProcessTree(pid, {
  origin,
  secret,
  timeoutMs = 5000,
  platform = process.platform,
  execFileImpl = execFileAsync,
  fetchImpl = fetch,
  isPidAliveImpl = isWindowsPidAlive,
} = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw Object.assign(new Error('Invalid PID'), { code: 'INVALID_PID' })
  }

  let gracefulRequested = false
  let terminationMethod = 'none'

  if (origin && secret) {
    try {
      const res = await fetchImpl(`${origin}/manage`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'daemon.stop', args: [] }),
      })
      await res.body?.cancel()
      gracefulRequested = true
      terminationMethod = 'ipc-daemon-stop'
    } catch {
      /* fall through to process-tree termination */
    }
  }

  const waitUntilDead = async ms => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (!isPidAliveImpl(pid)) return true
      await new Promise(r => setTimeout(r, 30))
    }
    return !isPidAliveImpl(pid)
  }

  if (gracefulRequested && await waitUntilDead(timeoutMs)) {
    return { stopped: true, pid, forced: false, method: terminationMethod }
  }

  let forced = false
  const useTaskkill = platform === 'win32' || execFileImpl !== execFileAsync
  if (useTaskkill) {
    terminationMethod = 'taskkill-tree'
    try {
      await execFileImpl('taskkill.exe', buildTaskkillArgs(pid, { tree: true, force: false }), { windowsHide: true })
    } catch {
      /* ignore; escalate to /F if still alive */
    }
    if (!await waitUntilDead(Math.min(1500, timeoutMs))) {
      forced = true
      terminationMethod = 'taskkill-tree-force'
      try {
        await execFileImpl('taskkill.exe', buildTaskkillArgs(pid, { tree: true, force: true }), { windowsHide: true })
      } catch {
        /* process may have exited concurrently */
      }
      await waitUntilDead(2000)
    }
  } else {
    // Non-Windows host test path when no taskkill mock is injected: use Node process.kill on PGID/PID
    terminationMethod = 'posix-host-process-cleanup'
    try {
      process.kill(pid, 'SIGTERM')
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
    }
    if (!await waitUntilDead(Math.min(1500, timeoutMs))) {
      forced = true
      try {
        process.kill(pid, 'SIGKILL')
      } catch (error) {
        if (error?.code !== 'ESRCH') throw error
      }
      await waitUntilDead(2000)
    }
  }

  return {
    stopped: !isPidAliveImpl(pid),
    pid,
    forced,
    method: terminationMethod,
  }
}

export async function stopWindowsDaemon(stateDir, options = {}) {
  const paths = statePaths(stateDir)
  const state = await cleanupStaleState(paths.root)
  if (!state.running) {
    throw Object.assign(new Error('NOT_RUNNING'), { code: 'NOT_RUNNING' })
  }
  let discovery = null
  try {
    discovery = readPrivateDiscovery(paths.discoveryFile)
  } catch {
    discovery = null
  }
  const pidMeta = readPrivateJson(paths.pidFile)
  const targetPid = discovery?.pid ?? state.pid ?? pidMeta?.pid
  const result = await terminateWindowsProcessTree(targetPid, {
    origin: discovery?.origin,
    secret: discovery?.secret,
    ...options,
  })
  await cleanupStaleState(paths.root)
  return {
    ...result,
    instanceId: state.instanceId ?? pidMeta?.instanceId ?? discovery?.instanceId,
  }
}

export async function restartWindowsDaemon(options) {
  const paths = statePaths(options.stateDir)
  const previous = readPrivateJson(paths.pidFile)
  const state = await cleanupStaleState(paths.root)
  if (state.running) {
    await stopWindowsDaemon(paths.root, options)
  }
  const started = await spawnDetachedWindowsDaemon({
    ...options,
    stateDir: paths.root,
    configFile: options.configFile ?? previous?.configFile,
    port: options.port ?? previous?.requestedPort ?? 0,
    rpcPort: options.rpcPort ?? previous?.requestedRpcPort ?? 0,
    withUi: options.withUi ?? previous?.uiAttached ?? false,
  })
  const status = await getDaemonStatus(paths.root)
  return { ...started, restarted: true, verifiedStatus: status.status }
}
