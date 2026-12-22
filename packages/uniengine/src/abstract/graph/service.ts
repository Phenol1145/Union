import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ContractError } from '@uni/platform-contracts'
import { check, kernel, policyDigest } from '@uni/type-kernel'
import {
  MediumError, readMedium, readPin, readSnapshot, type Medium, type Pin, type TableCellFormat,
} from '@uni/unidataset'
import type { IDbKernel } from '../../kernels/db/index.js'
import { TypedGraph, type TypedRevision } from '../../kernels/pointer/typedGraph.js'
import type { EditorScope } from '../../unidit/sharedTypeValidation.js'

type Choice = Pick<Pin, 'id' | 'revision'>
type Selected = Choice & { fields: string[] }
type Cell = { tensorId: string; elementId: string; revision: number | 'live' }
export type GraphActor = { userId: string; workspaceId?: string; taskId?: string; signal?: AbortSignal }
export interface GraphOptions {
  db: IDbKernel
  workspace: string
  authorize(request: GraphActor & { pin: Pin; action: 'read' | 'write' }): boolean
  authorizeCell?(request: Cell & { userId: string; workspaceId: string; taskId?: string }): boolean
  resolveSelection?(actor: GraphActor, choice: Selected): {
    reference: Medium
    values: { field: string; type: string; value: string }[]
  }
  resolveCell?(actor: GraphActor, choice: Cell): {
    tensorId: string; elementId: string; revision: number; value: Medium; format?: TableCellFormat
  } | undefined
}

function fail(code: 'CONFLICT' | 'NOT_FOUND' | 'INVALID_PARAMS' | 'FORBIDDEN', path: string): never {
  throw new ContractError(code, path, '图对象、类型或修订不满足请求')
}

function schemaOf(value: Medium, workspace: string): Pin {
  if (value.kind === 'record') return value.schema
  const id = value.kind === 'value' ? value.type : value.kind === 'block' ? value.block.kind : value.kind
  return { workspace, id, revision: '1' }
}

function parse(json: string): Medium {
  try { return readMedium(JSON.parse(json)) }
  catch (error) {
    const path = error instanceof MediumError ? error.path : []
    fail('INVALID_PARAMS', ['content', ...path].join('.'))
  }
}

const identity = (kind: string, source: string, keys: string[]) => 'resource:' + kind + ':' +
  createHash('sha256').update(JSON.stringify([source, keys])).digest('hex')
const origin = (target: Pin) => ({ target, selection: { kind: 'object' as const } })

export class GraphService {
  private readonly graph: TypedGraph
  private readonly db: IDbKernel
  private readonly workspace: string

  constructor(private readonly options: GraphOptions) {
    this.workspace = options.workspace
    this.db = options.db
    this.graph = new TypedGraph(this.db)
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS abstract_graph_evidence (
      workspace TEXT, id TEXT, revision TEXT, policy TEXT, proof TEXT,
      PRIMARY KEY(workspace,id,revision,policy))`)
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS abstract_graph_sources (
      workspace TEXT, id TEXT, revision TEXT, source TEXT,
      PRIMARY KEY(workspace,id,revision))`)
  }

  private pin({ id, revision }: Choice) {
    try { return readPin({ workspace: this.workspace, id, revision }) }
    catch { fail('INVALID_PARAMS', 'pin') }
  }

  private allowed(actor: GraphActor, pin: Pin, action: 'read' | 'write' = 'read') {
    return actor.workspaceId === this.workspace && pin.workspace === this.workspace && !!actor.userId &&
      !actor.signal?.aborted && this.options.authorize({ userId: actor.userId, workspaceId: this.workspace,
        taskId: actor.taskId, action, pin: { ...pin } }) === true
  }

  private content(actor: GraphActor, pin: Pin, path = 'revision') {
    if (!this.allowed(actor, pin)) fail('FORBIDDEN', 'pin')
    const content = this.graph.read(pin)
    if (!content) fail('NOT_FOUND', path)
    return content
  }

  private verified(pin: Pin) {
    return !!this.db.sqlQuery(`SELECT 1 FROM abstract_graph_evidence
      WHERE workspace=? AND id=? AND revision=? AND policy=?`,
      [pin.workspace, pin.id, pin.revision, policyDigest]).length
  }

  read(actor: GraphActor, choice: Choice) {
    const pin = this.pin(choice)
    const content = this.content(actor, pin)
    this.validateReferences(actor, content)
    return { pin, contentJson: JSON.stringify(content), verified: this.verified(pin) }
  }

  uses(actor: GraphActor, choice: Choice) {
    const pin = this.pin(choice)
    this.content(actor, pin)
    return this.graph.usesOf(pin).filter(use => this.allowed(actor, use.owner))
      .map(({ path, ...use }) => ({ ...use, pathJson: JSON.stringify(path) }))
  }

  instances(actor: GraphActor, { typeId }: { typeId?: string }) {
    if (actor.workspaceId !== this.workspace) fail('FORBIDDEN', 'workspace')
    const heads = this.db.sqlQuery<Pin>(`SELECT workspace, object_id AS id, revision FROM typed_heads
      WHERE workspace=? ORDER BY object_id`, [this.workspace])
    return heads.flatMap(row => {
      const pin = { ...row }
      if (!this.allowed(actor, pin)) return []
      const schema = schemaOf(this.content(actor, pin), this.workspace)
      if (typeId !== undefined && schema.id !== typeId) return []
      return [{ pin, schema, verified: this.verified(pin) }]
    })
  }

  private validateReferences(actor: GraphActor, value: Medium, path = 'content') {
    if (value.kind === 'ref') this.content(actor, value.target, path + '.target')
    if (value.kind === 'record') {
      if (value.schema.workspace !== this.workspace) fail('FORBIDDEN', path + '.schema')
      value.fields.forEach((f, i) => this.validateReferences(actor, f.input, path + '.fields.' + i + '.input'))
    }
    if (value.kind === 'block' && value.block.kind === 'table') {
      value.block.rows.forEach((row, i) => row.cells.forEach((cell, j) =>
        this.validateReferences(actor, cell, path + '.block.rows.' + i + '.cells.' + j)))
    }
  }

  compose(actor: GraphActor, input: Choice & { expectedHead: string; contentJson: string; dependencies?: Pin[] }) {
    const pin = this.pin(input)
    if (pin.id.startsWith('resource:') || !this.allowed(actor, pin, 'write')) fail('FORBIDDEN', 'pin')
    const content = parse(input.contentJson)
    const dependencies = input.dependencies ?? []
    return this.db.transaction(() => {
      this.validateReferences(actor, content)
      dependencies.forEach((dep, i) => this.content(actor, dep, 'dependencies.' + i))
      const expectedHead = input.expectedHead || null
      if (this.graph.read(pin) || (this.graph.head(pin)?.revision ?? null) !== expectedHead) fail('CONFLICT', 'expectedHead')
      this.graph.compose({ pin, content, expectedHead, dependencies })
      return { pin, verified: false }
    })
  }

  // Reuse each selected value across projections. Content equality alone never merges two resource IDs.
  ingest(actor: GraphActor, choice: Selected) {
    const { resolveSelection } = this.options
    if (!resolveSelection || actor.workspaceId !== this.workspace) fail('FORBIDDEN', 'selection')
    const { id, revision, fields } = choice
    return this.db.transaction(() => {
      const { reference, values } = resolveSelection(actor, choice)
      const expected = { v: 1, kind: 'ref', target: this.pin(choice),
        selection: { kind: 'cells', rows: [id], columns: fields } }
      if (!isDeepStrictEqual(readMedium(reference), expected) || values.length !== fields.length) fail('CONFLICT', 'selection')
      const changes: TypedRevision[] = []
      const add = (pin: Pin, content: Medium) => {
        if (!this.allowed(actor, pin, 'write') || !this.allowed(actor, pin)) fail('FORBIDDEN', 'pin')
        const old = this.graph.read(pin)
        if (old) {
          if (!isDeepStrictEqual(old, content)) fail('CONFLICT', 'selection')
        } else changes.push({ pin, expectedHead: this.graph.head(pin)?.revision ?? null, content })
      }
      const projected = values.map(({ field, type, value }, order) => {
        if (field !== fields[order] || type !== 'text' || typeof value !== 'string') fail('CONFLICT', 'fields.' + order)
        const target = this.pin({ id: identity('value', id, [field]), revision })
        add(target, { v: 1, kind: 'value', type: 'text', value })
        return { field, ref: { v: 1 as const, kind: 'ref' as const, ...origin(target) }, value }
      })
      const pin = this.pin({ id: identity('excerpt', id, fields), revision })
      add(pin, { v: 1, kind: 'record', schema: this.pin({ id: 'Excerpt', revision: '1' }),
        fields: projected.map(({ field, ref }, order) => ({ occurrenceId: field, roleId: field, order, input: ref })) })
      if (changes.length) {
        this.graph.compose(changes)
        this.db.sqlExec('INSERT INTO abstract_graph_sources VALUES(?,?,?,?)',
          [this.workspace, pin.id, pin.revision, JSON.stringify(reference)])
      }
      return { pin, fields: projected }
    })
  }

  followCell(actor: GraphActor, input: Omit<Cell, 'revision'> & { revision?: number }) {
    const { tensorId, elementId, revision } = input
    if (actor.workspaceId !== this.workspace) fail('FORBIDDEN', 'workspace')
    if (!tensorId.trim() || !elementId.trim() || (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)))
      fail('INVALID_PARAMS', 'cell')
    const allowed = (revision: Cell['revision']) => !actor.signal?.aborted && this.options.authorizeCell?.({
      tensorId, elementId, revision, workspaceId: this.workspace, userId: actor.userId, taskId: actor.taskId,
    }) === true
    if (!allowed(revision ?? 'live')) fail('FORBIDDEN', 'cell')
    const cell = this.options.resolveCell?.(actor, { tensorId, elementId, revision: revision ?? 'live' })
    if (!cell || cell.tensorId !== tensorId || cell.elementId !== elementId) fail('NOT_FOUND', 'cell.elementId')
    if (!Number.isSafeInteger(cell.revision) || cell.revision < 1 || (revision !== undefined && revision !== cell.revision))
      fail('CONFLICT', 'cell.revision')
    if (!allowed(cell.revision)) fail('FORBIDDEN', 'cell')
    let ref: Medium
    try { ref = readMedium(cell.value) } catch { fail('INVALID_PARAMS', 'cell.value') }
    if (ref.kind !== 'ref' || ref.selection.kind !== 'object') fail('INVALID_PARAMS', 'cell.value')
    if (ref.target.workspace !== this.workspace) fail('FORBIDDEN', 'cell.target')
    return { ...this.read(actor, ref.target), tensorId, elementId, revision: cell.revision }
  }

  async verifyTorsion(actor: GraphActor, choice: Choice & { crystal: Pin }) {
    const pin = this.pin(choice)
    let crystal: Pin
    try { crystal = readPin(choice.crystal) } catch { fail('INVALID_PARAMS', 'crystal') }
    const schema = this.pin({ id: 'Torsion', revision: '1' })
    const content = this.content(actor, pin)
    const dependencies = this.graph.dependenciesOf(pin)
    const guard = () => {
      if (!this.allowed(actor, pin) || !this.allowed(actor, pin, 'write')) fail('FORBIDDEN', 'pin')
      this.content(actor, crystal, 'crystal')
      dependencies.forEach((dep, i) => this.content(actor, dep, 'dependencies.' + i))
      if (this.graph.head(pin)?.revision !== pin.revision) fail('CONFLICT', 'revision')
      if (this.graph.head(crystal)?.revision !== crystal.revision) fail('CONFLICT', 'crystal.revision')
    }
    guard()
    if (content.kind !== 'record' || !isDeepStrictEqual(content.schema, schema)) fail('INVALID_PARAMS', 'content.schema')
    let snapshot: ReturnType<typeof readSnapshot>
    try { snapshot = readSnapshot({ content, schema, dependencies, origin: origin(pin) }) }
    catch (error) { fail('INVALID_PARAMS', error instanceof MediumError ? error.path.join('.') : 'content') }
    const result = await check({ requestId: randomUUID(), kernel, expected: { schema, crystal }, snapshot },
      { signal: actor.signal })
    return this.db.transaction(() => {
      guard()
      const diagnostics = result.diagnostics.map(({ code, path }) => ({ code, path }))
      if (result.status !== 'valid') return { status: result.status, diagnostics }
      this.db.sqlExec('INSERT OR REPLACE INTO abstract_graph_evidence VALUES(?,?,?,?,?)',
        [pin.workspace, pin.id, pin.revision, policyDigest, JSON.stringify(result.evidence)])
      return { status: result.status, diagnostics, inputDigest: result.evidence.inputDigest }
    })
  }

  editorScope(actor: GraphActor): EditorScope {
    const service = this
    return {
      generation: 1, currentGeneration: () => 1,
      get grants() {
        return service.instances(actor, {}).map(({ pin, schema }) => {
          const content = service.content(actor, pin)
          const unit = content.kind === 'record' ? content.fields.find(f => f.roleId === 'unit')?.input : null
          return { operation: 'read' as const, origin: origin(pin), schema, dependencies: service.graph.dependenciesOf(pin),
            ...(unit?.kind === 'value' && unit.type === 'text' && { unit: unit.value }) }
        })
      },
      read: selection => {
        if (!('target' in selection)) return null
        const content = this.content(actor, selection.target)
        const dependencies = this.graph.dependenciesOf(selection.target)
        if (!dependencies.every(dep => this.allowed(actor, dep))) return null
        return { origin: selection, schema: schemaOf(content, this.workspace), content, dependencies }
      },
    }
  }
}
