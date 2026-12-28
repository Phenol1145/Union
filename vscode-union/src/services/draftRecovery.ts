import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  FrontendServiceError,
  type DraftRecord,
  type DraftScope,
} from './types.js'

function scopeTuple(scope: DraftScope): {
  readonly scopeKey: string
  readonly workspaceId: string
  readonly docKey: string
  readonly moduleId: string
  readonly kind: string
} {
  if (!scope.workspaceId || !scope.docKey || !scope.moduleId) {
    throw new FrontendServiceError('INVALID_INPUT', {
      phase: 'draft',
      path: 'draft.scope',
      message: '草稿作用域必须包含 workspaceId、docKey 与 moduleId',
    })
  }
  const kind = scope.kind?.trim() || 'document'
  const scopeKey = JSON.stringify([scope.workspaceId, scope.docKey, scope.moduleId, kind])
  return {
    scopeKey,
    workspaceId: scope.workspaceId,
    docKey: scope.docKey,
    moduleId: scope.moduleId,
    kind,
  }
}

function digestValue(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

export class DraftRecoveryService {
  readonly #dir: string
  readonly #inflightSaves = new Set<string>()

  constructor(storageDir: string) {
    if (!storageDir || typeof storageDir !== 'string' || !path.isAbsolute(storageDir)) {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'draft',
        path: 'storageDir',
        message: '恢复草稿目录必须为绝对路径',
      })
    }
    this.#dir = path.join(storageDir, 'union-frontend-drafts-v1')
  }

  get storageRoot(): string {
    return this.#dir
  }

  #ensureDir(): void {
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(this.#dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new FrontendServiceError('DRAFT_CORRUPT', {
        phase: 'draft',
        path: this.#dir,
        message: '恢复草稿目录无效或为符号链接',
      })
    }
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      fs.chmodSync(this.#dir, 0o700)
    }
  }

  #fileForScopeKey(scopeKey: string): string {
    return path.join(this.#dir, `${digestValue(scopeKey)}.json`)
  }

  #readFile<T = unknown>(file: string): DraftRecord<T> | undefined {
    let raw: string
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new FrontendServiceError('DRAFT_CORRUPT', {
          phase: 'draft',
          path: file,
          message: '草稿文件类型异常',
        })
      }
      raw = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let parsed: DraftRecord<T>
    try {
      parsed = JSON.parse(raw) as DraftRecord<T>
    } catch (error) {
      throw new FrontendServiceError('DRAFT_CORRUPT', {
        phase: 'draft',
        path: file,
        message: '草稿 JSON 解析失败，原件已保留以便人工核对',
        cause: error,
      })
    }
    if (
      !parsed ||
      parsed.schemaVersion !== 1 ||
      typeof parsed.scopeKey !== 'string' ||
      typeof parsed.draftVersion !== 'number' ||
      !Number.isSafeInteger(parsed.draftVersion) ||
      parsed.draftVersion < 1 ||
      typeof parsed.contentDigest !== 'string' ||
      !Object.hasOwn(parsed, 'payload')
    ) {
      throw new FrontendServiceError('DRAFT_CORRUPT', {
        phase: 'draft',
        path: file,
        message: '草稿结构无效',
      })
    }
    return parsed
  }

  #writeRecord<T>(file: string, record: DraftRecord<T>): DraftRecord<T> {
    this.#ensureDir()
    const bytes = JSON.stringify(record)
    const tmp = `${file}.${randomUUID()}.tmp`
    const fd = fs.openSync(tmp, 'wx', 0o600)
    let renamed = false
    try {
      try {
        fs.writeFileSync(fd, bytes, 'utf8')
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, file)
      renamed = true
      return record
    } finally {
      if (!renamed) {
        fs.rmSync(tmp, { force: true })
      }
    }
  }

  /** Short synchronous read/check/write only. Each writer owns a unique marker,
   * so clearing a dead process's marker cannot remove a successor's lock. */
  withDraftMutation<T>(scope: DraftScope, update: () => T): T {
    this.#ensureDir()
    const prefix = digestValue(scopeTuple(scope).scopeKey) + '.writer.'
    const mine = prefix + process.pid + '.' + randomUUID()
    const marker = path.join(this.#dir, mine)
    fs.closeSync(fs.openSync(marker, 'wx', 0o600))
    try {
      for (const name of fs.readdirSync(this.#dir)) {
        if (name === mine || !name.startsWith(prefix)) continue
        const pid = Number(name.slice(prefix.length).split('.')[0])
        if (!Number.isSafeInteger(pid) || pid < 1) continue
        try {
          process.kill(pid, 0) // Existence probe only. No signal is delivered.
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
            fs.rmSync(path.join(this.#dir, name), { force: true })
            continue
          }
        }
        throw new FrontendServiceError('CONFLICT', {
          phase: 'draft', path: 'draft.writer', message: '另一窗口正在写入此草稿，请稍后重试。',
        })
      }
      return update()
    } finally {
      fs.rmSync(marker, { force: true })
    }
  }

  saveDraft<T>(
    scope: DraftScope,
    payload: T,
    meta?: { readonly baseDocVersion?: number; readonly baseRevision?: string },
  ): DraftRecord<T> {
    const tuple = scopeTuple(scope)
    const serialized = JSON.stringify(payload)
    if (serialized === undefined) {
      throw new FrontendServiceError('INVALID_INPUT', {
        moduleId: tuple.moduleId,
        phase: 'draft',
        path: 'payload',
        message: '草稿载荷不可序列化',
      })
    }
    const file = this.#fileForScopeKey(tuple.scopeKey)
    const existing = this.#readFile<T>(file)
    const nextVersion = existing ? existing.draftVersion + 1 : 1
    const record: DraftRecord<T> = Object.freeze({
      schemaVersion: 1,
      scopeKey: tuple.scopeKey,
      workspaceId: tuple.workspaceId,
      docKey: tuple.docKey,
      moduleId: tuple.moduleId,
      kind: tuple.kind,
      draftVersion: nextVersion,
      ...(meta?.baseDocVersion !== undefined ? { baseDocVersion: meta.baseDocVersion } : {}),
      ...(meta?.baseRevision !== undefined ? { baseRevision: meta.baseRevision } : {}),
      contentDigest: digestValue(serialized),
      updatedAt: new Date().toISOString(),
      payload,
    })
    return this.#writeRecord(file, record)
  }

  readDraft<T = unknown>(scope: DraftScope): DraftRecord<T> | undefined {
    const tuple = scopeTuple(scope)
    return this.#readFile<T>(this.#fileForScopeKey(tuple.scopeKey))
  }

  beginSave(scope: DraftScope): void {
    const tuple = scopeTuple(scope)
    this.#inflightSaves.add(tuple.scopeKey)
  }

  endSave(scope: DraftScope): void {
    const tuple = scopeTuple(scope)
    this.#inflightSaves.delete(tuple.scopeKey)
  }

  recordSaveFailure<T = unknown>(scope: DraftScope, errorMessage: string): DraftRecord<T> | undefined {
    const tuple = scopeTuple(scope)
    this.#inflightSaves.delete(tuple.scopeKey)
    const file = this.#fileForScopeKey(tuple.scopeKey)
    const existing = this.#readFile<T>(file)
    if (!existing) return undefined
    const updated: DraftRecord<T> = Object.freeze({
      ...existing,
      updatedAt: new Date().toISOString(),
      lastSaveError: errorMessage,
    })
    return this.#writeRecord(file, updated)
  }

  /** Clear draft ONLY when the on-disk draftVersion matches what was durably saved. */
  confirmSaved(scope: DraftScope, savedDraftVersion: number): boolean {
    const tuple = scopeTuple(scope)
    this.#inflightSaves.delete(tuple.scopeKey)
    const file = this.#fileForScopeKey(tuple.scopeKey)
    const existing = this.#readFile(file)
    if (!existing) return false
    if (existing.draftVersion !== savedDraftVersion) {
      // Newer local edits arrived while the save was in flight; preserve them!
      return false
    }
    const retired = `${file}.${randomUUID()}.retiring`
    try {
      fs.renameSync(file, retired)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    try {
      const check = this.#readFile(retired)
      if (check && check.draftVersion !== savedDraftVersion) {
        try {
          fs.linkSync(retired, file)
        } catch {
          // A newer writer already placed a file at target.
        }
        return false
      }
      return true
    } finally {
      fs.rmSync(retired, { force: true })
    }
  }

  discardDraft(scope: DraftScope): boolean {
    const tuple = scopeTuple(scope)
    if (this.#inflightSaves.has(tuple.scopeKey)) {
      throw new FrontendServiceError('CONFLICT', {
        moduleId: tuple.moduleId,
        phase: 'draft',
        path: 'discardDraft',
        message: '保存请求仍在进行中，禁止丢弃本地草稿',
      })
    }
    const file = this.#fileForScopeKey(tuple.scopeKey)
    try {
      fs.unlinkSync(file)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  recoverDraft<T = unknown>(scope: DraftScope): DraftRecord<T> | undefined {
    return this.readDraft<T>(scope)
  }

  listRecoverableDrafts(filter?: {
    readonly workspaceId?: string
    readonly moduleId?: string
    readonly docKey?: string
  }): readonly DraftRecord[] {
    if (!fs.existsSync(this.#dir)) return Object.freeze([])
    const results: DraftRecord[] = []
    for (const name of fs.readdirSync(this.#dir)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue
      const full = path.join(this.#dir, name)
      const record = this.#readFile(full)
      if (!record) continue
      if (filter?.workspaceId && record.workspaceId !== filter.workspaceId) continue
      if (filter?.moduleId && record.moduleId !== filter.moduleId) continue
      if (filter?.docKey && record.docKey !== filter.docKey) continue
      results.push(record)
    }
    return Object.freeze(results)
  }
}
