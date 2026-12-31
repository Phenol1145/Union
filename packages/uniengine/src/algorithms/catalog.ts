import { isDeepStrictEqual } from 'node:util'
import type { Field, Medium, Pin } from '@uni/unidataset/medium'
import { TypedGraph, type IDbKernel, type TypedRevision } from '../kernels/index.js'
import {
  groups, keyOf, problemOrder, readAlgorithmCatalog, schemaIds,
  type AlgorithmData, type AlgorithmSnapshot, type Entry, type Group,
} from './model.js'

const rootId = 'algorithm-catalog/root'
type RecordValue = Extract<Medium, { kind:'record' }>
type Versions = Map<string, { pin: Pin; content: RecordValue }>
const objectId = (group: Group, key: string) => schemaIds[group] + '/' + key
const links = new Map<string,Group>([
  ['topicIds','topics'], ['problemId','problems'], ['variantOf','problems'], ['listingId','listings'],
])

function fail(code: string): never {
  throw Object.assign(new Error(code), {code})
}

function ref(target: Pin): Medium {
  return {v:1, kind:'ref', target, selection:{kind:'object'}}
}

function scalar(value: unknown): Medium {
  if (value === null) return {v:1, kind:'value', type:'null', value:null}
  if (typeof value === 'boolean') return {v:1, kind:'value', type:'boolean', value}
  if (typeof value === 'number') return {v:1, kind:'value', type:'integer', value}
  if (typeof value === 'string') return {v:1, kind:'value', type:'text', value}
  fail('INVALID_ALGORITHM_FIELD')
}

function record(workspace: string, type: string, fields: Field[]): RecordValue {
  return {v:1, kind:'record', schema:{workspace,id:type,revision:'1'}, fields}
}

/** Use stable occurrence IDs for references. Display order is never an entity key. */
function encode(group: Group, entry: Entry, workspace: string, versions: Versions) {
  const fields: Field[] = []
  const attributes: Record<string, unknown> = { ...entry }
  for (const roleId of Object.keys(attributes).sort()) {
    const raw = attributes[roleId]
    const target = links.get(roleId)
    const values: unknown[] = Array.isArray(raw) ? raw : [raw]
    for (const [i, value] of values.entries()) {
      const input = target
        ? ref(versions.get(objectId(target, String(value)))?.pin ?? fail('MISSING_TARGET'))
        : scalar(value)
      fields.push({roleId, occurrenceId: JSON.stringify([roleId,target ? value : i]), order:fields.length, input})
    }
  }
  return record(workspace,schemaIds[group],fields)
}

function decode(group: Group, content: RecordValue, versions: Versions) {
  const entry: Record<string, unknown> = Object.create(null)
  if (group === 'problems') entry.topicIds = []
  for (const {roleId,input} of content.fields) {
    const link = links.get(roleId)
    let value: unknown
    if (link && input.kind === 'ref') {
      const prefix = schemaIds[link] + '/'
      if (!input.target.id.startsWith(prefix) || input.selection.kind !== 'object' ||
          !isDeepStrictEqual(input.target, versions.get(input.target.id)?.pin)) fail('BROKEN_ALGORITHM_REFERENCE')
      value = input.target.id.slice(prefix.length)
    } else if (!link && input.kind === 'value') {
      value = input.value
    } else fail('INVALID_ALGORITHM_FIELD')
    if (roleId === 'topicIds' || roleId === 'constraints') {
      const repeated = (entry[roleId] ??= []) as unknown[]
      repeated.push(value)
    } else {
      if (Object.hasOwn(entry, roleId)) fail('INVALID_ALGORITHM_FIELD')
      entry[roleId] = value
    }
  }
  return entry
}

/** Trusted workspace API. Only the host may read the complete multi-account snapshot. */
export class AlgorithmCatalog {
  private readonly graph: TypedGraph
  private readonly workspace: string
  constructor(db: IDbKernel, workspace: string) {
    this.graph = new TypedGraph(db)
    this.workspace = workspace
  }

  head() {
    return Number(this.graph.head({workspace:this.workspace,id:rootId})?.revision ?? 0)
  }

  private load(revision?: number) {
    const workspace = this.workspace
    const versions: Versions = new Map()
    const root = {workspace, id:rootId}
    const current = revision ?? this.head()
    if (!Number.isSafeInteger(current) || current < 0) fail('INVALID_REVISION')
    if (!current) return {revision:0, versions, data:readAlgorithmCatalog({})}
    const read = (pin: Pin, type: string) => {
      const node = this.graph.read(pin)
      if (!node) fail('NOT_FOUND')
      if (node.kind !== 'record' || !isDeepStrictEqual(node.schema,{workspace,id:type,revision:'1'})) {
        fail('INVALID_ALGORITHM_SCHEMA')
      }
      return node
    }
    const manifest = read({...root,revision:String(current)}, 'algorithm-catalog')
    const rows: {group:Group; pin:Pin; content:RecordValue}[] = []
    for (const {roleId,input} of manifest.fields) {
      if (!Object.hasOwn(schemaIds, roleId) || input.kind !== 'ref' || input.selection.kind !== 'object' ||
          input.target.workspace !== workspace || versions.has(input.target.id)) fail('INVALID_ALGORITHM_MANIFEST')
      const group = roleId as Group
      const pin = input.target
      const content = read(pin,schemaIds[group])
      versions.set(pin.id, {pin,content})
      rows.push({group,pin,content})
    }
    const raw: Record<string,unknown[]> = Object.fromEntries(groups.map(group => [group,[]]))
    for (const {group,pin,content} of rows) {
      const entry = decode(group,content,versions)
      if (objectId(group,keyOf(entry as unknown as Entry)) !== pin.id) fail('INVALID_ALGORITHM_ID')
      raw[group].push(entry)
    }
    return {revision:current, versions, data:readAlgorithmCatalog(raw)}
  }

  private snapshot(data: AlgorithmData, revision: number, versions: Versions): AlgorithmSnapshot {
    const pins = (group: 'problems'|'listings') => Object.fromEntries(data[group].map(({id}) =>
      [id, versions.get(objectId(group,id))!.pin]))
    return { ...data, workspace:this.workspace, revision, problemPins:pins('problems'), listingPins:pins('listings') }
  }

  read(revision?: number): AlgorithmSnapshot {
    const state = this.load(revision)
    return this.snapshot(state.data,state.revision,state.versions)
  }

  /** Upsert validated records and publish the versioned manifest in one graph transaction. */
  apply(patch: unknown, expectedRevision: number): AlgorithmSnapshot {
    const {revision,versions,data:previous} = this.load()
    if (revision !== expectedRevision) fail('STALE_HEAD')
    const data = readAlgorithmCatalog(patch,previous)
    const workspace = this.workspace
    const next = revision+1
    if (!Number.isSafeInteger(next)) fail('INVALID_REVISION')
    const batch: TypedRevision[] = []
    for (const group of groups) {
      const entries = group === 'problems' ? problemOrder(data.problems) : data[group]
      for (const entry of entries) {
        const id = objectId(group,keyOf(entry))
        const old = versions.get(id)
        const content = encode(group,entry,workspace,versions)
        if (old && isDeepStrictEqual(old.content,content)) continue
        const pin = {workspace,id,revision:String(next)}
        versions.set(id,{pin,content})
        batch.push({pin,content,expectedHead:old?.pin.revision ?? null})
      }
    }
    if (!batch.length) return this.snapshot(previous,revision,versions)
    const fields: Field[] = []
    for (const group of groups) {
      for (const entry of data[group]) {
        const id = objectId(group,keyOf(entry))
        fields.push({roleId:group,occurrenceId:id,order:fields.length,input:ref(versions.get(id)!.pin)})
      }
    }
    batch.push({pin:{workspace,id:rootId,revision:String(next)},expectedHead:revision ? String(revision) : null,
      content:record(workspace,'algorithm-catalog',fields)})
    this.graph.compose(batch)
    return this.snapshot(data,next,versions)
  }
}
