import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { ContractError } from '@uni/platform-contracts'
import { readMedium, readSnapshot, resolveStrictSlice, type Pin, type Snapshot } from '@uni/unidataset'
import type { IDbKernel } from '../kernels/db/index.js'
import {
  hash, legacyTable, localFile, parseContent, selectedFormats, type CellFormat, valid, validText, webLocator, type Content, type ResourceKind,
} from './resourceContent.js'

export interface ResourceActor {
  userId: string
  workspaceId?: string
  taskId?: string
  idempotencyKey?: string
}
export type ResourceAccess = ResourceActor & {
  action: 'search' | 'snapshot' | 'select' | 'rebuild' | 'indexFile' | 'storeText' | 'ingestWeb' | 'receipt' | 'refresh'
  id?: string
  revision?: string
  locator?: string
  fields?: string[]
  rows?: string[]
}
export interface ResourceOptions {
  db: IDbKernel
  workspace: string
  vaultRoot?: string
  authorize: (request: ResourceAccess) => boolean
}
type Choice = { id: string; revision: string }
type Reference = { v: 1; kind: 'ref'; target: Pin; selection: { kind: 'cells'; rows: string[]; columns: string[] } }
export type ResourceHit = Choice & { kind: ResourceKind; digest: string; title: string; status: string }
type Head = Choice & { locator: string; status: string; kind: ResourceKind; identity: string }
type Revision = Choice & {
  kind: ResourceKind; digest: string; label: string; original: string; source: string; capturedAt: number
}
type Write = {
  action: 'ingestWeb' | 'indexFile' | 'storeText'
  kind: ResourceKind; locator: string; original: string; identity?: string; label?: string; expectedRevision?: string
}
const subject = (actor: ResourceActor) => JSON.stringify([actor.userId, actor.taskId ?? null])
const forbidden = () => new ContractError('FORBIDDEN', 'resource', '未授权访问该资源或选区')
const missing = () => new ContractError('NOT_FOUND', 'resource', '找不到该资源修订')
const conflict = () => new ContractError('CONFLICT', 'revision', '资源版本或操作标识发生冲突')
const failed = () => new ContractError('INTERNAL', 'resource', '资源或索引校验失败')

export class ResourceIndex {
  private readonly db: IDbKernel
  private readonly workspace: string
  private readonly root?: string
  private readonly authorize: ResourceOptions['authorize']

  constructor(options: ResourceOptions) {
    validText(options.workspace, 'workspace', 512)
    this.workspace = options.workspace
    this.db = options.db
    this.authorize = options.authorize
    this.root = options.vaultRoot ? realpathSync(options.vaultRoot) : undefined
    this.db.transaction(() => {
      this.db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_resources (
        workspace TEXT, id TEXT, kind TEXT, locator TEXT, identity TEXT, revision TEXT, status TEXT,
        PRIMARY KEY(workspace, id), UNIQUE(workspace, locator), UNIQUE(workspace, identity))`)
      this.db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_resource_snapshots (
        workspace TEXT, id TEXT, revision TEXT, kind TEXT, digest TEXT, label TEXT, original TEXT,
        source TEXT, capturedAt INTEGER, PRIMARY KEY(workspace, id, revision))`)
      this.db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_resource_index (
        workspace TEXT, id TEXT, revision TEXT, title TEXT, description TEXT, body TEXT,
        PRIMARY KEY(workspace, id))`)
      this.db.sqlExec(`CREATE TABLE IF NOT EXISTS storage_resource_receipts (
        workspace TEXT, actor TEXT, operation TEXT, fingerprint TEXT, result TEXT,
        PRIMARY KEY(workspace, actor, operation))`)
    })
  }

  /** A transfer and its resource receipt must commit on the same connection. */
  uses(db: IDbKernel, workspace: string) {
    return this.db === db && this.workspace === workspace
  }

  private allowed(actor: ResourceActor, request: Omit<ResourceAccess, keyof ResourceActor>) {
    if (actor.workspaceId !== this.workspace || !actor.userId?.trim()) throw forbidden()
    return this.authorize({ ...request, userId: actor.userId, workspaceId: this.workspace, taskId: actor.taskId }) === true
  }

  private require(actor: ResourceActor, request: Omit<ResourceAccess, keyof ResourceActor>) {
    if (!this.allowed(actor, request)) throw forbidden()
  }

  private head(id: string) {
    const [head] = this.db.sqlQuery<Head>('SELECT * FROM storage_resources WHERE workspace=? AND id=?', [this.workspace, id])
    if (!head) throw missing()
    return head
  }

  private load({ id, revision }: Choice) {
    const [row] = this.db.sqlQuery<Revision>(
      'SELECT * FROM storage_resource_snapshots WHERE workspace=? AND id=? AND revision=?',
      [this.workspace, id, revision])
    if (!row) throw missing()
    if (hash(row.original) !== row.digest) throw failed()
    return row
  }

  private updateIndex(row: Revision) {
    const { title, description, body } = parseContent(row.kind, row.source, row.original, row.label)
    const values = [this.workspace, row.id, row.revision, title, description, body]
    this.db.sqlExec('INSERT OR REPLACE INTO storage_resource_index VALUES(?,?,?,?,?,?)', values)
    if (!this.db.sqlQuery(`SELECT 1 FROM storage_resource_index
      WHERE workspace=? AND id=? AND revision=? AND title=? AND description=? AND body=?`, values).length) throw failed()
    return title
  }

  private receiptRow(actor: ResourceActor, key: string) {
    validText(key, 'key', 512)
    return this.db.sqlQuery<{ fingerprint: string; result: string }>(
      'SELECT fingerprint,result FROM storage_resource_receipts WHERE workspace=? AND actor=? AND operation=?',
      [this.workspace, subject(actor), key])[0]
  }

  receipt(actor: ResourceActor, { key }: { key: string }): ResourceHit {
    if (actor.workspaceId !== this.workspace) throw forbidden()
    const row = this.receiptRow(actor, key)
    if (!row) throw missing()
    const hit: ResourceHit = JSON.parse(row.result)
    this.require(actor, { action: 'receipt', id: hit.id, revision: hit.revision })
    return hit
  }

  private save(actor: ResourceActor, input: Write): ResourceHit {
    const { kind, action, locator, original, label = '', identity, expectedRevision } = input
    validText(original, 'content')
    const digest = hash(original)
    const fingerprint = hash(JSON.stringify([action, locator, digest, label, expectedRevision]))
    const key = action !== 'indexFile' ? actor.idempotencyKey : undefined
    return this.db.transaction(() => {
      const matches = this.db.sqlQuery<Head>(
        'SELECT * FROM storage_resources WHERE workspace=? AND (locator=? OR identity=?)',
        [this.workspace, locator, identity ?? null])
      const old = matches[0]
      this.require(actor, { action, locator, id: old?.id, revision: old?.revision })
      if (matches.length > 1) throw conflict()
      const prior = key && this.receiptRow(actor, key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw conflict()
        return this.receipt(actor, { key })
      }
      if (expectedRevision !== undefined && (old?.revision ?? '') !== expectedRevision) throw conflict()
      const id = old?.id ?? randomUUID()
      const same = old && old.locator === locator && old.kind === kind && this.load(old)
      const unchanged = same && same.digest === digest && same.label === label
      const revision = unchanged ? old.revision : String(Number(old?.revision ?? 0) + 1)
      const row: Revision = { id, revision, source: locator, digest, original, kind, label, capturedAt: Date.now() }
      if (!unchanged) {
        this.db.sqlExec('INSERT INTO storage_resource_snapshots VALUES(?,?,?,?,?,?,?,?,?)',
          [this.workspace, id, revision, kind, digest, label, original, locator, row.capturedAt])
      }
      this.db.sqlExec(`INSERT INTO storage_resources VALUES(?,?,?,?,?,?,'available')
        ON CONFLICT(workspace,id) DO UPDATE SET locator=excluded.locator,identity=excluded.identity,
        revision=excluded.revision,kind=excluded.kind,status='available'`,
        [this.workspace, id, kind, locator, identity ?? null, revision])
      const title = this.updateIndex(row)
      const result = { id, revision, title, kind, digest, status: 'available' }
      if (this.head(id).revision !== revision || this.load(result).digest !== digest) throw failed()
      if (key) {
        const receipt = JSON.stringify(result)
        this.db.sqlExec('INSERT INTO storage_resource_receipts VALUES(?,?,?,?,?)',
          [this.workspace, subject(actor), key, fingerprint, receipt])
        const saved = this.receiptRow(actor, key)
        if (!saved || saved.fingerprint !== fingerprint || saved.result !== receipt) throw failed()
      }
      return result
    })
  }

  ingestWeb(actor: ResourceActor, input: { url: string; html: string; expectedRevision?: string }) {
    return this.save(actor, { action: 'ingestWeb', kind: 'web', locator: webLocator(input.url),
      original: input.html, expectedRevision: input.expectedRevision })
  }

  storeText(actor: ResourceActor, input: { key: string; body: string; title: string; expectedRevision: string }) {
    validText(actor.idempotencyKey ?? '', 'idempotencyKey', 512)
    validText(input.key, 'key', 512)
    validText(input.title, 'title', 1024)
    valid(typeof input.expectedRevision === 'string', 'expectedRevision')
    return this.save(actor, { action: 'storeText', kind: 'note', locator: 'note://' + encodeURIComponent(input.key),
      original: input.body, label: input.title, expectedRevision: input.expectedRevision })
  }

  indexFile(actor: ResourceActor, { path }: { path: string }): ResourceHit {
    if (!this.root) throw forbidden()
    validText(path, 'path', 4096)
    const locator = 'vault://' + path
    this.require(actor, { action: 'indexFile', locator })
    const file = localFile(this.root, path)
    if (file) return this.save(actor, { action: 'indexFile', locator, ...file })
    return this.db.transaction(() => {
      const [old] = this.db.sqlQuery<Head>('SELECT * FROM storage_resources WHERE workspace=? AND locator=?',
        [this.workspace, locator])
      if (!old) throw missing()
      const { id, revision, kind } = old
      this.require(actor, { action: 'indexFile', id, revision, locator })
      this.db.sqlExec("UPDATE storage_resources SET status='missing' WHERE workspace=? AND id=?", [this.workspace, id])
      const row = this.load(old)
      return { id, revision, kind, digest: row.digest, title: this.updateIndex(row), status: 'missing' }
    })
  }

  search(actor: ResourceActor, { query }: { query: string }) {
    if (actor.workspaceId !== this.workspace) throw forbidden()
    valid(typeof query === 'string' && query.length <= 2048, 'query')
    const hits = this.db.sqlQuery<ResourceHit>(`SELECT r.id,r.revision,r.kind,r.status,i.title,s.digest
      FROM storage_resource_index i JOIN storage_resources r USING(workspace,id,revision)
      JOIN storage_resource_snapshots s USING(workspace,id,revision)
      WHERE r.workspace=? AND instr(i.title || char(10) || i.description || char(10) || i.body, ?) > 0
      ORDER BY r.id`, [this.workspace, query])
    return hits.filter(({ id, revision }) => this.allowed(actor, { action: 'search', id, revision }))
      .map(hit => ({ ...hit }))
  }

  snapshot(actor: ResourceActor, { id, revision }: Choice) {
    this.require(actor, { action: 'snapshot', id, revision })
    const row = this.load({ id, revision })
    const { kind, digest, original, capturedAt } = row
    const source = kind === 'web' ? row.source.split('?')[0] : row.source
    const status = this.head(id).status
    return { id, revision, kind, digest, original, source, capturedAt, status,
      ...parseContent(kind, source, original, row.label) }
  }

  private reference(actor: ResourceActor, { id, revision }: Choice, rows: string[], columns: string[]) {
    const target = { id, revision, workspace: this.workspace }
    const selection = { kind: 'cells' as const, rows: [...rows], columns: [...columns] }
    const reference = { v: 1 as const, kind: 'ref' as const, target, selection }
    try { readMedium(reference) } catch { valid(false, 'selection') }
    this.require(actor, { action: 'select', id, revision, fields: [...columns], rows: [...rows] })
    if (this.head(id).revision !== revision) throw conflict()
    return reference
  }

  select(actor: ResourceActor, choice: Choice & { fields: string[] }) {
    const { id, fields } = choice
    valid(fields.every(f => ['title', 'body', 'description'].includes(f)), 'fields')
    const reference = this.reference(actor, choice, [id], fields)
    const row = this.load(choice)
    valid(row.kind !== 'table', 'fields')
    const content = parseContent(row.kind, row.source, row.original, row.label)
    return { reference, values: fields.map(field => ({ field, type: 'text', value: content[field as keyof Content] })) }
  }

  selectTable(actor: ResourceActor, choice: Choice & { rows: string[]; columns: string[] }): { reference: Reference; snapshot: Snapshot; formats: CellFormat[] } {
    const reference = this.reference(actor, choice, choice.rows, choice.columns)
    const row = this.load(choice)
    valid(row.kind === 'table', 'kind')
    const data = legacyTable(row.original, choice.rows)
    const pin = (id: string): Pin => ({ workspace: this.workspace, id, revision: '1' })
    const schemas = new Map(data.payload.columns.map(c => [c.id, pin(c.type)]))
    const slice = resolveStrictSlice(data, this.workspace, reference.selection, pin('Table'), schemas)
    const { target, selection } = reference
    const snapshot = readSnapshot({ ...slice, origin: { target, selection } })
    return { reference, snapshot, formats: selectedFormats(data, choice.rows, choice.columns) }
  }

  rebuild(actor: ResourceActor) {
    this.require(actor, { action: 'rebuild' })
    return this.db.transaction(() => {
      this.db.sqlExec('DELETE FROM storage_resource_index WHERE workspace=?', [this.workspace])
      const heads = this.db.sqlQuery<Choice>('SELECT id,revision FROM storage_resources WHERE workspace=?', [this.workspace])
      for (const choice of heads) this.updateIndex(this.load(choice))
      return { rebuilt: true }
    })
  }

  refresh(actor: ResourceActor, { id, revision }: Choice) {
    this.require(actor, { action: 'refresh', id, revision })
    valid(this.load({ id, revision }).kind === 'web', 'kind')
    return { available: false, reason: 'FLOW_UNAVAILABLE' }
  }
}
