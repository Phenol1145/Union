import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getEnvironmentProfile } from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { WINDOWS_ENVIRONMENT_ID, validateWindowsPath } from './paths.mjs'

export class WindowsRecoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'WindowsRecoveryError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

function fail(code, message, details = {}) {
  throw new WindowsRecoveryError(code, message, details)
}

function assertRegularSingleLink(filePath) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    fail('RECOVERY_INVALID', `目标不是安全的常规单链接文件: ${filePath}`, { path: filePath })
  }
  return stat
}

export function sha256File(filePath) {
  assertRegularSingleLink(filePath)
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(65536)
    for (let n; (n = readSync(fd, buffer)) > 0;) {
      hash.update(buffer.subarray(0, n))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

/**
 * Windows-safe durable copy:
 * Unlike POSIX `openSync(to, 'r') + fsyncSync(fd)` (which triggers `EPERM` on Windows
 * `FlushFileBuffers`), opens the newly copied destination with `'r+'` (read+write access)
 * before flushing buffers to disk.
 */
export function durableCopyWindowsSafe(from, to) {
  copyFileSync(from, to, constants.COPYFILE_EXCL)
  const fd = openSync(to, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function isWindowsLockError(error) {
  const code = error?.code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'BUSY') return true
  const msg = String(error?.message ?? '').toLowerCase()
  return msg.includes('database is locked') || msg.includes('database is busy') || msg.includes('sqlite_busy')
}

/**
 * Checkpoints WAL and takes a verified snapshot of `databasePath`.
 * Fails closed with `BUSY` if any SQLite handle or WAL writer still holds the database.
 */
export function snapshotSqliteWindowsSafe(databasePath, destinationPath, {
  timeoutMs = 200,
  isFileLocked,
} = {}) {
  assertRegularSingleLink(databasePath)
  if (isFileLocked?.(databasePath)) {
    fail('BUSY', `数据库文件当前被外部句柄占用: ${databasePath}`, { path: databasePath, reason: 'FILE_LOCKED' })
  }

  let db
  try {
    db = new DatabaseSync(databasePath, { timeout: timeoutMs })
  } catch (error) {
    if (isWindowsLockError(error)) {
      fail('BUSY', `无法打开 SQLite 数据库（句柄被占用）: ${error.message}`, { path: databasePath, reason: 'SQLITE_BUSY' })
    }
    throw error
  }

  try {
    const ckpt = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if (ckpt && ckpt.busy !== 0) {
      fail('BUSY', 'WAL 检查点仍被未关闭读取者/写入者占用', { path: databasePath, reason: 'WAL_NOT_CHECKPOINTED' })
    }
    try {
      db.exec('BEGIN EXCLUSIVE')
    } catch (error) {
      if (isWindowsLockError(error)) {
        fail('BUSY', `SQLite 排他锁获取失败，存在未释放连接: ${error.message}`, {
          path: databasePath,
          reason: 'SQLITE_HANDLE_HELD',
        })
      }
      throw error
    }
    try {
      const integrity = db.prepare('PRAGMA integrity_check').get()
      if (integrity?.integrity_check !== 'ok') {
        fail('DATABASE_CORRUPT', 'SQLite 完整性校验失败', { path: databasePath })
      }
      durableCopyWindowsSafe(databasePath, destinationPath)
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  } finally {
    if (db.isOpen) db.close()
  }

  const walSize = statSync(`${databasePath}-wal`, { throwIfNoEntry: false })?.size ?? 0
  if (walSize > 0) {
    fail('BUSY', 'WAL 日志截断后仍非空，存在活跃写入句柄', { path: databasePath, walSize })
  }
  return sha256File(destinationPath)
}

function verifySlotFiles(root, pkg) {
  if (!/^[a-f0-9-]{36}$/.test(pkg.slot)) {
    fail('RECOVERY_INVALID', '无效的包槽位标识', { slot: pkg.slot })
  }
  const base = join(root, 'objects', pkg.slot)
  if (realpathSync(base) !== base) {
    fail('RECOVERY_INVALID', '包槽位路径包含符号链接或越界', { base })
  }
  const allowed = new Set()
  const directories = new Set([base])
  for (const file of pkg.files) {
    validateWindowsPath(file.path, { kind: 'relative-artifact' })
    const parts = file.path.split('/')
    const filePath = join(base, ...parts)
    const stat = assertRegularSingleLink(filePath)
    if (realpathSync(filePath) !== filePath || stat.size !== file.size || sha256File(filePath) !== file.sha256) {
      fail('RECOVERY_DIGEST_MISMATCH', `包文件摘要不匹配: ${file.path}`, { filePath })
    }
    allowed.add(filePath)
    for (let dir = dirname(filePath); !directories.has(dir); dir = dirname(dir)) directories.add(dir)
  }
  for (const dir of directories) {
    for (const child of readdirSync(dir)) {
      const childPath = join(dir, child)
      if (!allowed.has(childPath) && !directories.has(childPath)) {
        fail('UNEXPECTED_CONTENT', `槽位目录存在未声明文件: ${childPath}`, { childPath })
      }
    }
  }
  return base
}

function restoreDatabaseWindowsSafe(root, record, { timeoutMs = 200, isFileLocked } = {}) {
  const { database, checksum } = record.backup
  const recDir = join(root, 'recovery', record.id)
  if (realpathSync(recDir) !== recDir || !isAbsolute(database)) {
    fail('RECOVERY_INVALID', '恢复目录或目标数据库路径无效', { recDir, database })
  }
  const beforePath = join(recDir, 'before.sqlite')
  if (sha256File(beforePath) !== checksum) {
    fail('BACKUP_CHANGED', '备份快照校验和已变更，拒绝恢复', { beforePath })
  }

  const retainedPath = join(recDir, `interrupted-${randomUUID()}.sqlite`)
  let currentSha
  try {
    currentSha = snapshotSqliteWindowsSafe(database, retainedPath, { timeoutMs, isFileLocked })
  } catch (error) {
    try {
      unlinkSync(retainedPath)
    } catch {
      /* ignore if never created */
    }
    throw error
  }

  if (currentSha !== checksum) {
    if (isFileLocked?.(database)) {
      fail('BUSY', `目标数据库文件被占用，暂不覆盖: ${database}`, { database, retainedPath })
    }
    const stagingPath = join(dirname(database), `.restore-${randomUUID()}`)
    try {
      durableCopyWindowsSafe(beforePath, stagingPath)
      if (sha256File(stagingPath) !== checksum || sha256File(database) !== currentSha) {
        fail('WORKSPACE_CHANGED', '恢复期间工作区数据库发生并发变更', { database })
      }
      const walSize = statSync(`${database}-wal`, { throwIfNoEntry: false })?.size ?? 0
      if (walSize > 0) {
        fail('BUSY', '恢复替换前检测到活跃 WAL 写入', { database })
      }
      renameSync(stagingPath, database)
      for (const sidecar of [`${database}-wal`, `${database}-shm`]) {
        try {
          unlinkSync(sidecar)
        } catch (error) {
          if (error?.code !== 'ENOENT' && !isWindowsLockError(error)) throw error
        }
      }
    } catch (error) {
      try {
        unlinkSync(stagingPath)
      } catch {
        /* ignore */
      }
      if (isWindowsLockError(error)) {
        fail('BUSY', `Windows 文件锁阻塞原子替换，已保留中断快照与原备份: ${error.message}`, {
          database,
          retainedPath,
        })
      }
      throw error
    }
  }

  return retainedPath
}

async function withBusyRetries(fn, { retryAttempts = 1, retryDelayMs = 25, drainWriters } = {}) {
  if (drainWriters) {
    await drainWriters()
  }
  let lastError
  for (let attempt = 0; attempt < Math.max(1, retryAttempts); attempt++) {
    try {
      return await fn(attempt)
    } catch (error) {
      lastError = error
      if (!isWindowsLockError(error) || attempt + 1 >= retryAttempts) {
        throw error
      }
      await new Promise(r => setTimeout(r, retryDelayMs))
    }
  }
  throw lastError
}

/**
 * Windows-safe recovery for `installed.sqlite` + `pending_update` + workspace SQLite backup:
 * - Drains writers & probes SQLite WAL/exclusive locks before modifying files
 * - Fails closed with `BUSY` without deleting `pending_update` or `before.sqlite` if any handle is held
 * - Preserves new post-upgrade data into `recovery/<planId>/interrupted-<uuid>.sqlite` before restoring `before.sqlite`
 * - Avoids Windows read-only fd `fsyncSync` `EPERM`
 */
export async function recoverWindowsWorkspace({
  root,
  ownerPlan,
  timeoutMs = 200,
  retryAttempts = 1,
  retryDelayMs = 25,
  drainWriters,
  isFileLocked,
  isPidAlive = pid => {
    try {
      process.kill(pid, 0)
      return true
    } catch (e) {
      return e?.code === 'EPERM'
    }
  },
} = {}) {
  const profile = getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID)
  if (profile.rollbackContract.readOnlyFdFsyncSupported !== false) {
    fail('INVALID_PLATFORM_CONTRACT', 'Windows 恢复契约必须声明 readOnlyFdFsyncSupported=false')
  }

  const resolvedRoot = realpathSync(root)
  const registryPath = join(resolvedRoot, 'installed.sqlite')
  assertRegularSingleLink(registryPath)

  return withBusyRetries(
    () => {
      if (isFileLocked?.(registryPath)) {
        fail('BUSY', `注册表数据库被占用: ${registryPath}`, { path: registryPath })
      }
      let db
      try {
        db = new DatabaseSync(registryPath, { timeout: timeoutMs })
      } catch (error) {
        if (isWindowsLockError(error)) {
          fail('BUSY', `注册表数据库忙碌: ${error.message}`, { path: registryPath })
        }
        throw error
      }

      try {
        db.exec('BEGIN IMMEDIATE')
        try {
          const row = db.prepare('SELECT * FROM pending_update').get()
          if (!row) {
            db.exec('COMMIT')
            return { restored: false, retained: undefined }
          }
          const record = JSON.parse(row.record)
          if (ownerPlan !== record.id || row.owner !== process.pid) {
            if (isPidAlive(row.owner)) {
              fail('BUSY', `更新进程 PID ${row.owner} 仍处于活动状态`, { owner: row.owner })
            }
          }
          const regRow = db.prepare('SELECT generation, packages FROM registry WHERE id=1').get()
          const state = { generation: regRow.generation, installed: JSON.parse(regRow.packages) }
          const changed = state.generation !== record.generation
          if (changed) {
            if (state.generation !== record.generation + 1) {
              fail('RECOVERY_INVALID', '注册表代数不匹配')
            }
            for (const candidate of record.slots) {
              const active = state.installed.find(p => p.manifest.id === candidate.id)
              if (!active || join(resolvedRoot, 'objects', active.slot) !== candidate.directory) {
                fail('RECOVERY_INVALID', `活动槽位与记录不一致: ${candidate.id}`)
              }
            }
          }
          for (const pkg of record.installed) {
            if (record.slots.some(candidate => candidate.id === pkg.manifest.id)) {
              verifySlotFiles(resolvedRoot, pkg)
              if (changed) delete pkg.previous
            }
          }
          const retained = record.backup
            ? restoreDatabaseWindowsSafe(resolvedRoot, record, { timeoutMs, isFileLocked })
            : undefined

          db.exec('DELETE FROM pending_update')
          if (changed) {
            db.prepare('UPDATE registry SET generation=generation+1, packages=? WHERE id=1')
              .run(JSON.stringify(record.installed))
          }
          db.exec('COMMIT')
          return { restored: true, retained, planId: record.id }
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          if (isWindowsLockError(error)) {
            fail('BUSY', `恢复过程中遇到文件/SQLite 锁: ${error.message}`)
          }
          throw error
        }
      } finally {
        if (db.isOpen) db.close()
      }
    },
    { retryAttempts, retryDelayMs, drainWriters },
  )
}

/**
 * Safely prunes retired package slots under Windows mandatory file locking:
 * locked files (`EBUSY`/`EPERM`) are retained cleanly for deferred cleanup rather than
 * aborting post-commit activation or corrupting the active registry.
 */
export function pruneRetiredSlotWindowsSafe(slotDir, files, { isFileLocked } = {}) {
  const retainedFiles = []
  const parents = new Set([slotDir])
  for (const file of files) {
    validateWindowsPath(file.path, { kind: 'relative-artifact' })
    const filePath = join(slotDir, ...file.path.split('/'))
    try {
      if (isFileLocked?.(filePath)) {
        const err = new Error(`Locked file: ${filePath}`)
        err.code = 'EBUSY'
        throw err
      }
      assertRegularSingleLink(filePath)
      unlinkSync(filePath)
      for (let dir = dirname(filePath); !parents.has(dir); dir = dirname(dir)) parents.add(dir)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        retainedFiles.push(file.path)
      }
    }
  }
  for (const dir of [...parents].sort((a, b) => b.length - a.length)) {
    try {
      rmdirSync(dir)
    } catch {
      /* directory remains if locked file retained */
    }
  }
  return {
    cleaned: retainedFiles.length === 0,
    retainedFiles,
  }
}
