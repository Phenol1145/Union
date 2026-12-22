import { randomUUID } from 'node:crypto'
import type { OperationContext } from '@uni/engine-host'
import { ContractError } from '@uni/platform-contracts'
import type { Pin } from '@uni/unidataset'
import type { KernelDatasetStore } from '../../dataset/store.js'
import type { ResourceIndex } from '../../storage/resourceIndex.js'
import { hash, valid, validText } from '../../storage/resourceContent.js'
import { GraphService } from '../graph/service.js'
import { compileUnique } from '../unique/index.js'
import { incoming } from './incoming.js'

type Scope = { userId: string; workspaceId: string; taskId: string }
type Access = Scope & {
  action: string; operationId: string; pin?: Pin; tensorId?: string; elementId?: string; revision?: number
  key?: string; id?: string; fields?: string[]
}
export interface TransferOptions {
  workspace: string
  store: KernelDatasetStore
  index: ResourceIndex
  authorize(request: Access): boolean
}
type Ingest = { flowId: 'ingest'; id: string; revision: string; fields: string[] }
type Note = { flowId: 'produce'; key: string; title: string; expectedRevision: string;
  body: string; digest: string; nodeId: string; type: string }
type Payload = Ingest | Note
type Row = {
  owner: string; operationId: string; inputRef: string; revision: string; payload: string
  status: string; receiptId?: string; resultRef?: string; raw?: string; reason?: string
}
const token = /^[a-zA-Z0-9][\w.:-]{0,127}$/
const project = (payload: Payload) => payload.flowId === 'ingest' ? 'maps' : 'notes'
function fail(code: 'FORBIDDEN' | 'CONFLICT' | 'NOT_FOUND' | 'INTERNAL', path = 'operationId'): never {
  throw new ContractError(code, path, '无法处理本次交接')
}
const summary = ({ status, receiptId, resultRef }: Row) => status === 'committed'
  ? { status, receiptId, resultRef }
  : { status: status === 'rejected' ? status : 'unknown' }

export class Transfer {
  private readonly drafts = new Map<string, Row & { expires: number }>()
  private readonly db
  constructor(private readonly options: TransferOptions) {
    this.db = options.store.kernels.db
    if (!options.index.uses(this.db, options.workspace)) fail('CONFLICT', 'workspace')
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS form_transfers (
      operationId TEXT PRIMARY KEY, owner TEXT NOT NULL, inputRef TEXT UNIQUE, revision TEXT NOT NULL,
      payload TEXT NOT NULL, status TEXT NOT NULL, receiptId TEXT, resultRef TEXT, raw TEXT, reason TEXT)`)
    options.store.ensureMigrated()
  }

  private read(operationId: string) {
    return this.db.sqlQuery<Row>('SELECT * FROM form_transfers WHERE operationId=?', [operationId])[0]
  }

  invoke(method: string, p: Record<string, unknown>, ctx: OperationContext) {
    const { workspaceId, taskId, userId, signal } = ctx
    if (!taskId || workspaceId !== this.options.workspace || signal.aborted) fail('FORBIDDEN', 'scope')
    const operationId = p.operationId as string
    valid(token.test(operationId), 'operationId')
    const scope = { userId, workspaceId, taskId }
    const owner = JSON.stringify(scope)
    const allow = (action: string, details: Partial<Access> = {}) =>
      !signal.aborted && this.options.authorize({ ...details, ...scope, action, operationId }) === true
    const { index } = this.options
    for (const [key, draft] of this.drafts) if (draft.expires <= Date.now()) this.drafts.delete(key)
    const stored = this.read(operationId)
    const row = stored ?? this.drafts.get(operationId)
    if (row && row.owner !== owner) fail('FORBIDDEN', 'scope')
    const args = (data: Payload) => data.flowId === 'produce'
      ? { key: data.key } : { id: data.id, fields: [...data.fields] }
    const authorize = (data: Payload) => {
      if (!allow(method, args(data))) fail('FORBIDDEN', 'scope')
    }
    const job = ({ revision, inputRef }: Row, data: Payload) =>
      ({ operationId, inputRef, revision, projectId: project(data), flowId: data.flowId })

    if (method === 'prepareIngest' || method === 'preview') {
      let data: Payload, preview: string
      if (method === 'prepareIngest') {
        const { id, revision, fields } = p as Omit<Ingest, 'flowId'>
        valid(fields.length > 0 && fields.length <= 3 && fields.length === new Set(fields).size, 'fields')
        data = { flowId: 'ingest', id, revision, fields }
        authorize(data)
        preview = index.select(scope, data).values.map(f => f.value).join('\n')
      } else {
        const { raw, nodeId, key, title, expectedRevision } = p as Record<string, string>
        validText(key, 'key', 512)
        validText(title, 'title', 1024)
        valid(expectedRevision === '' || /^[1-9]\d*$/.test(expectedRevision), 'expectedRevision')
        data = { flowId: 'produce', key, title, expectedRevision, ...incoming(raw, nodeId) }
        authorize(data)
        preview = data.body
      }
      const payload = JSON.stringify(data)
      const revision = hash(payload)
      if (row && (row.revision !== revision || row.payload !== payload)) fail('CONFLICT')
      const draft = row ?? { owner, operationId, inputRef: randomUUID(), revision, payload, status: 'draft' }
      if (!row) this.drafts.set(operationId, { ...draft, expires: Date.now() + 120_000 })
      return { ...job(draft, data), preview }
    }
    if (!row) fail('NOT_FOUND')
    const data = JSON.parse(row.payload) as Payload
    if (hash(row.payload) !== row.revision) fail('INTERNAL')
    authorize(data)
    if (method === 'confirm' || method === 'cancel') {
      if (row.inputRef !== p.inputRef) fail('CONFLICT', 'inputRef')
      if (method === 'cancel') {
        if (stored) fail('CONFLICT')
        this.drafts.delete(operationId)
        return { status: 'cancelled' }
      }
      if (!stored) {
        this.db.sqlExec(`INSERT INTO form_transfers(operationId,owner,inputRef,revision,payload,status)
          VALUES(?,?,?,?,?,'approved')`, [operationId, owner, row.inputRef, row.revision, row.payload])
        this.drafts.delete(operationId)
      }
      return job(row, data)
    }
    if (!stored) fail('NOT_FOUND')
    if (method === 'result') {
      if (stored.raw) {
        if (hash(stored.raw) !== stored.receiptId || data.flowId !== 'ingest' || !stored.resultRef) fail('INTERNAL')
        index.select(scope, data)
        const tensor = this.options.store.tensors.read(stored.resultRef, 1)
        if (!tensor) fail('NOT_FOUND', 'tensor')
        for (let i = 0; i < data.fields.length; i++) {
          const cell = tensor.at(0, i)
          if (!cell || cell.value.kind !== 'ref' ||
              !allow('cell.read', { tensorId: tensor.id, elementId: cell.id, revision: tensor.revision }) ||
              !allow('graph.read', { pin: { ...cell.value.target } })) fail('FORBIDDEN', 'selection')
        }
      }
      return { ...summary(stored), ...(stored.reason && { reason: stored.reason }), ...(stored.raw && { raw: stored.raw }) }
    }
    if (project(data) !== p.projectId) fail('CONFLICT', 'projectId')
    if (method === 'find') {
      if (data.flowId === 'produce' && stored.status === 'committed') {
        const hit = index.receipt(scope, { key: operationId })
        if (hit.id !== stored.receiptId || hit.revision !== stored.resultRef) fail('CONFLICT')
      }
      return summary(stored)
    }
    if (method !== data.flowId || p.revision !== stored.revision || p.inputRef !== stored.inputRef) fail('CONFLICT')
    if (stored.status !== 'approved') return summary(stored)

    // All graph rows, cells, the rendered map or note, and the receipt share one SQLite transaction.
    try {
      return this.db.transaction(() => {
        const latest = this.read(operationId)
        if (latest.status !== 'approved') return summary(latest)
        let receiptId: string, resultRef: string, raw: string | null = null
        if (data.flowId === 'ingest') {
          const map = this.ingest(scope, data, allow)
          receiptId = map.digest
          raw = map.content.toString('utf8')
          resultRef = map.receipts[0].tensorId
        } else {
          const note = index.storeText({ ...scope, idempotencyKey: operationId }, data)
          receiptId = note.id
          resultRef = note.revision
        }
        authorize(data)
        this.db.sqlExec(`UPDATE form_transfers SET status='committed',receiptId=?,resultRef=?,raw=? WHERE operationId=?`,
          [receiptId, resultRef, raw, operationId])
        return summary(this.read(operationId))
      })
    } catch (error) {
      // Only report rejection after rollback. Transport failures outside the transaction remain unknown.
      const reason = error instanceof ContractError ? error.code :
        error instanceof Error && error.message === 'EXPORT_DENIED' ? 'FORBIDDEN' : 'INTERNAL'
      this.db.sqlExec("UPDATE form_transfers SET status='rejected',reason=? WHERE operationId=? AND status='approved'",
        [reason, operationId])
      return summary(this.read(operationId))
    }
  }

  private ingest(scope: Scope, choice: Ingest, allow: (action: string, details?: Partial<Access>) => boolean) {
    const { workspace, store, index } = this.options
    const graph = new GraphService({
      db: this.db, workspace,
      authorize: ({ pin, action }) => allow('graph.' + action, { pin }),
      resolveSelection: (actor, selected) => index.select(actor, selected),
    })
    const { fields } = graph.ingest(scope, choice)
    const id = randomUUID()
    store.save('tables', id, { id, name: '摘录',
      columns: fields.map(({ field }) => ({ id: field, name: field })),
      rows: [{ id: choice.id, cells: Object.fromEntries(fields.map(({ field, ref }) => [field, ref])) }],
    }, { skipFileMirror: true })
    const tensor = store.tensors.read(id)
    if (!tensor) fail('INTERNAL', 'tensor')
    const cells = fields.map((_, i) => tensor.ref(tensor.at(0, i)!.id, 'pinned'))
    return compileUnique({ cells, target: 'um' }, {
      workspace, actor: scope,
      authorize: ({ tensorId, elementId, revision }) =>
        revision !== 'live' && allow('cell.read', { tensorId, elementId, revision }),
      resolveCell: (_, ref) => store.tensors.resolve(ref),
      authorizeGraph: ({ pin }) => allow('graph.read', { pin }),
      resolveGraph: (_, pin) => ({ pin, content: store.kernels.pointer.typed.read(pin) }),
    })
  }
}
