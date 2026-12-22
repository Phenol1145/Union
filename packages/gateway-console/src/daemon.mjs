import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from './management.mjs'

const DAEMON_CHILD_ENV = 'UNI_CONSOLE_DAEMON_CHILD'

export function statePaths(stateDir) {
  const root = resolve(stateDir)
  return {
    root,
    lockFile: join(root, 'console.lock'),
    pidFile: join(root, 'console.pid'),
    discoveryFile: join(root, 'console.json'),
    instancesDir: join(root, 'instances'),
    logDir: join(root, 'logs'),
    logFile: join(root, 'logs', 'console.log'),
  }
}

export function ensurePrivateDir(dir) {
  const existing = lstatSync(dir, { throwIfNoEntry: false })
  if (existing) {
    check(existing.isDirectory() && !existing.isSymbolicLink(), 'UNSAFE_STATE')
    const st = statSync(dir)
    if (process.platform !== 'win32') {
      check(st.uid === process.getuid() && (st.mode & 0o077) === 0, 'UNSAFE_STATE')
    }
    return
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lstat = lstatSync(dir)
  check(lstat.isDirectory() && !lstat.isSymbolicLink(), 'UNSAFE_STATE')
  const st = statSync(dir)
  if (process.platform !== 'win32') {
    check(st.uid === process.getuid() && (st.mode & 0o077) === 0, 'UNSAFE_STATE')
  }
}

export function isPidAlive(pid) {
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

function assertPrivateFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  check(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1 &&
      (process.platform === 'win32' || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)),
    'UNSAFE_STATE',
  )
  return stat
}

export function readPrivateJson(file) {
  if (!assertPrivateFile(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function readPrivateDiscovery(file) {
  const stat = assertPrivateFile(file)
  check(Boolean(stat), 'NOT_RUNNING')
  let info
  try {
    info = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    check(false, 'INVALID_STATE')
  }
  check(
    info &&
      typeof info === 'object' &&
      /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(info.origin) &&
      Number.isSafeInteger(info.pid) &&
      info.pid > 0 &&
      /^[a-zA-Z0-9_-]{43}$/.test(info.secret),
    'INVALID_STATE',
  )
  return info
}

export function writePrivateJsonAtomic(file, payload) {
  const dir = dirname(file)
  ensurePrivateDir(dir)
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`)
  try {
    writeFileSync(temp, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      /* temp file may not exist */
    }
    throw error
  }
}

function createExclusiveFile(file, payload) {
  const dir = dirname(file)
  ensurePrivateDir(dir)
  const temp = join(dir, `.lock-${process.pid}-${randomUUID()}`)
  writeFileSync(temp, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
  try {
    linkSync(temp, file)
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      /* ignore */
    }
  }
}

function unlinkIfOwned(file, matcher) {
  if (!assertPrivateFile(file)) return false
  const data = readPrivateJson(file)
  if (!data || matcher(data)) {
    try {
      unlinkSync(file)
      return true
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  return false
}

function cleanupStaleInstancePointer(instancesDir, deadPid) {
  if (!Number.isSafeInteger(deadPid) || deadPid <= 0) return
  const instFile = join(instancesDir, `${deadPid}.json`)
  if (!assertPrivateFile(instFile)) return
  const data = readPrivateJson(instFile)
  if (!data || data.pid === deadPid) {
    try {
      unlinkSync(instFile)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
}

async function probeOrigin(origin, timeoutMs = 600) {
  try {
    const res = await fetch(`${origin}/health`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { reachable: false, status: res.status }
    const data = await res.json()
    return { reachable: true, data }
  } catch (error) {
    return { reachable: false, code: error?.cause?.code ?? error?.code }
  }
}

/**
 * Inspects and safely cleans stale lock / pid / discovery files in `stateDir`
 * ONLY when the recorded PID is dead (or discovery origin refuses connection without a live lock).
 * Never touches live instances, other state roots, or `data/`, `packages/`, `trace/`.
 */
export async function cleanupStaleState(stateDir) {
  const paths = statePaths(stateDir)
  if (!lstatSync(paths.root, { throwIfNoEntry: false })) {
    return { cleaned: false, running: false }
  }
  const rootStat = lstatSync(paths.root)
  check(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'UNSAFE_STATE')

  const lock = readPrivateJson(paths.lockFile)
  const pidMeta = readPrivateJson(paths.pidFile)
  const discoveryExists = Boolean(assertPrivateFile(paths.discoveryFile))
  const discovery = discoveryExists ? readPrivateJson(paths.discoveryFile) : null

  const candidatePid = lock?.pid ?? discovery?.pid ?? pidMeta?.pid
  const candidateOrigin = discovery?.origin ?? pidMeta?.origin

  if (Number.isSafeInteger(candidatePid) && isPidAlive(candidatePid)) {
    if (!candidateOrigin) {
      // Lock exists and owner process is alive (likely mid-startup).
      return { cleaned: false, running: true, pid: candidatePid, instanceId: lock?.instanceId ?? pidMeta?.instanceId }
    }
    const probe = await probeOrigin(candidateOrigin)
    if (probe.reachable && (!probe.data?.pid || probe.data.pid === candidatePid)) {
      return {
        cleaned: false,
        running: true,
        pid: candidatePid,
        instanceId: probe.data?.instanceId ?? discovery?.instanceId ?? pidMeta?.instanceId ?? lock?.instanceId,
        origin: candidateOrigin,
        health: probe.data,
      }
    }
    if (lock && isPidAlive(lock.pid) && !discoveryExists) {
      return { cleaned: false, running: true, pid: lock.pid, instanceId: lock.instanceId }
    }
    // Check once more before treating an unreachable discovery record as orphaned (PID reuse case).
    await new Promise(resolveDelay => setTimeout(resolveDelay, 50))
    const retry = await probeOrigin(candidateOrigin)
    if (retry.reachable) {
      return {
        cleaned: false,
        running: true,
        pid: candidatePid,
        instanceId: retry.data?.instanceId ?? discovery?.instanceId ?? pidMeta?.instanceId,
        origin: candidateOrigin,
        health: retry.data,
      }
    }
    // Only clean stale discovery files if the target port is actively unused (ECONNREFUSED)
    // and not just slow/busy. Never signal an unrelated recycled PID.
    if (retry.code !== 'ECONNREFUSED') {
      return { cleaned: false, running: true, pid: candidatePid, origin: candidateOrigin }
    }
  }

  let cleaned = false
  const orphanedOrigin = Boolean(discoveryExists && candidateOrigin && Number.isSafeInteger(candidatePid))
  const deadPids = new Set(
    [lock?.pid, pidMeta?.pid, discovery?.pid].filter(p => Number.isSafeInteger(p) && p > 0 && !isPidAlive(p)),
  )
  const isStaleRecord = data => {
    if (!data || typeof data !== 'object') return true
    if (!Number.isSafeInteger(data.pid) || data.pid <= 0) return true
    if (!isPidAlive(data.pid)) return true
    return orphanedOrigin && data.pid === candidatePid
  }

  if (unlinkIfOwned(paths.lockFile, isStaleRecord)) cleaned = true
  if (unlinkIfOwned(paths.pidFile, isStaleRecord)) cleaned = true
  if (unlinkIfOwned(paths.discoveryFile, isStaleRecord)) cleaned = true
  for (const deadPid of deadPids) {
    cleanupStaleInstancePointer(paths.instancesDir, deadPid)
  }
  return { cleaned, running: false }
}

/**
 * Acquires the single-instance lock for `stateDir`.
 * Rejects with `ALREADY_RUNNING` if another live instance owns `stateDir`.
 */
export async function acquireStateLock(stateDir, instanceId) {
  const paths = statePaths(stateDir)
  ensurePrivateDir(paths.root)
  const lockPayload = {
    pid: process.pid,
    instanceId,
    stateDir: paths.root,
    startedAt: new Date().toISOString(),
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      createExclusiveFile(paths.lockFile, lockPayload)
      return {
        paths,
        release() {
          unlinkIfOwned(paths.lockFile, row => row.instanceId === instanceId && row.pid === process.pid)
        },
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const state = await cleanupStaleState(paths.root)
      if (state.running) check(false, 'ALREADY_RUNNING')
    }
  }
  check(false, 'ALREADY_RUNNING')
}

export function writeDaemonMetadata(stateDir, meta, discovery) {
  const paths = statePaths(stateDir)
  writePrivateJsonAtomic(paths.pidFile, meta)
  writePrivateJsonAtomic(paths.discoveryFile, discovery)
}

export function removeDaemonFiles(stateDir, { instanceId, secret, pid = process.pid }) {
  const paths = statePaths(stateDir)
  unlinkIfOwned(paths.discoveryFile, row => row.secret === secret && row.pid === pid)
  unlinkIfOwned(paths.pidFile, row => row.instanceId === instanceId && row.pid === pid)
  unlinkIfOwned(paths.lockFile, row => row.instanceId === instanceId && row.pid === pid)
}

export async function checkHealth(stateDir) {
  const paths = statePaths(stateDir)
  const state = await cleanupStaleState(paths.root)
  if (!state.running || !state.origin) {
    return {
      status: 'stopped',
      running: false,
      stateRoot: paths.root,
      mode: 'headless',
      uiAttached: false,
      staleCleaned: state.cleaned,
    }
  }
  const probe = await probeOrigin(state.origin, 2000)
  check(probe.reachable, 'UNREACHABLE')
  return { ...probe.data, running: true, origin: state.origin }
}

export async function getDaemonStatus(stateDir) {
  const paths = statePaths(stateDir)
  const state = await cleanupStaleState(paths.root)
  if (!state.running) {
    return {
      running: false,
      status: 'stopped',
      stateRoot: paths.root,
      mode: 'headless',
      uiAttached: false,
      staleCleaned: state.cleaned,
    }
  }
  const discovery = readPrivateDiscovery(paths.discoveryFile)
  const response = await fetch(`${discovery.origin}/manage`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${discovery.secret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'status', args: [] }),
  })
  const data = await response.json()
  check(response.ok, data?.error ?? 'FAILED')
  const health = await probeOrigin(discovery.origin, 2000)
  const meta = readPrivateJson(paths.pidFile)
  return {
    ...data,
    running: true,
    status: health.data?.status ?? 'ready',
    instanceId: health.data?.instanceId ?? meta?.instanceId ?? discovery.instanceId,
    pid: discovery.pid,
    stateRoot: paths.root,
    mode: health.data?.mode ?? meta?.mode ?? 'headless',
    uiAttached: health.data?.uiAttached ?? meta?.uiAttached ?? false,
    origin: discovery.origin,
    ...(meta?.rpcUrl ? { rpcUrl: meta.rpcUrl } : {}),
  }
}

export async function startDaemon({
  stateDir,
  configFile,
  port = 0,
  rpcPort = 0,
  withUi = false,
  entrypoint = fileURLToPath(new URL('../bin/console.mjs', import.meta.url)),
  timeoutMs = 15_000,
}) {
  const paths = statePaths(stateDir)
  ensurePrivateDir(paths.root)
  ensurePrivateDir(paths.logDir)

  const preflight = await cleanupStaleState(paths.root)
  check(!preflight.running, 'ALREADY_RUNNING')

  const args = [entrypoint, '--state-dir', paths.root, 'serve', '--port', String(port), '--rpc-port', String(rpcPort)]
  if (configFile) args.push('--config', resolve(configFile))
  if (withUi) args.push('--with-ui')

  const logFd = openSync(paths.logFile, 'a', 0o600)
  let child
  let exited = false
  let exitCode = null
  let exitSignal = null

  try {
    child = spawn(process.execPath, args, {
      cwd: paths.root,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, [DAEMON_CHILD_ENV]: '1' },
    })
  } finally {
    closeSync(logFd)
  }

  child.once('exit', (code, signal) => {
    exited = true
    exitCode = code
    exitSignal = signal
  })

  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      if (exited) {
        if (existsSync(paths.lockFile)) {
          const lock = readPrivateJson(paths.lockFile)
          if (lock?.pid === child.pid) await cleanupStaleState(paths.root)
        }
        check(false, exitCode === 0 ? 'EARLY_EXIT' : 'START_FAILED')
      }
      const meta = readPrivateJson(paths.pidFile)
      if (meta && meta.pid === child.pid && meta.origin) {
        const probe = await probeOrigin(meta.origin, 500)
        if (probe.reachable && probe.data?.pid === child.pid) {
          child.unref()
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
          }
        }
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 40))
    }
    check(false, 'TIMEOUT')
  } catch (error) {
    if (!exited && child.pid) {
      try {
        process.kill(child.pid, 'SIGTERM')
      } catch {
        /* ignore */
      }
    }
    await cleanupStaleState(paths.root)
    if (error?.code) throw error
    throw Object.assign(Error(`Daemon failed to start (code=${exitCode}, signal=${exitSignal})`), {
      code: 'START_FAILED',
    })
  }
}

export async function stopDaemon(stateDir, { timeoutMs = 10_000 } = {}) {
  const paths = statePaths(stateDir)
  const state = await cleanupStaleState(paths.root)
  check(state.running, 'NOT_RUNNING')

  const discovery = assertPrivateFile(paths.discoveryFile) ? readPrivateDiscovery(paths.discoveryFile) : null
  const pidMeta = readPrivateJson(paths.pidFile)
  const targetPid = discovery?.pid ?? state.pid ?? pidMeta?.pid
  const instanceId = state.instanceId ?? pidMeta?.instanceId ?? discovery?.instanceId
  check(Number.isSafeInteger(targetPid) && targetPid > 0, 'NOT_RUNNING')

  let forced = false
  if (discovery) {
    try {
      const response = await fetch(`${discovery.origin}/manage`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
        headers: {
          Authorization: `Bearer ${discovery.secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'daemon.stop', args: [] }),
      })
      await response.body?.cancel()
    } catch {
      try {
        process.kill(targetPid, 'SIGTERM')
      } catch (error) {
        if (error?.code !== 'ESRCH') throw error
      }
    }
  } else {
    try {
      process.kill(targetPid, 'SIGTERM')
    } catch (error) {
      if (error?.code !== 'ESRCH') throw error
    }
  }

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(targetPid)) {
      await cleanupStaleState(paths.root)
      return { stopped: true, pid: targetPid, instanceId, forced }
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 40))
  }

  forced = true
  try {
    process.kill(targetPid, 'SIGKILL')
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
  const killDeadline = Date.now() + 2000
  while (Date.now() < killDeadline && isPidAlive(targetPid)) {
    await new Promise(resolveDelay => setTimeout(resolveDelay, 25))
  }
  await cleanupStaleState(paths.root)
  return { stopped: true, pid: targetPid, instanceId, forced }
}

export async function restartDaemon({
  stateDir,
  configFile,
  port,
  rpcPort,
  withUi,
  entrypoint,
  timeoutMs = 15_000,
}) {
  const paths = statePaths(stateDir)
  const previous = readPrivateJson(paths.pidFile)
  const state = await cleanupStaleState(paths.root)
  if (state.running) {
    await stopDaemon(paths.root, { timeoutMs })
  }
  const nextConfig = configFile ?? previous?.configFile
  const nextPort = port ?? previous?.requestedPort ?? 0
  const nextRpcPort = rpcPort ?? previous?.requestedRpcPort ?? 0
  const nextWithUi = withUi ?? previous?.uiAttached ?? false

  const started = await startDaemon({
    stateDir: paths.root,
    configFile: nextConfig,
    port: nextPort,
    rpcPort: nextRpcPort,
    withUi: nextWithUi,
    entrypoint,
    timeoutMs,
  })
  return { ...started, restarted: true }
}
