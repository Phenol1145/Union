/** Opt-in, internal host API for already authorized, decoded data.
 * The existing TypedGraph owns every head, not the disposable query database.
 * A successful structural check does not certify a domain interpretation.
 */
import { isDeepStrictEqual } from 'node:util'
import { lower, type OpenGraph, type Signature } from '@uni/type-kernel/graph'
import { createGraphChecker } from '@uni/type-kernel/graph-check'
import { readPin, type Field, type Medium, type Pin } from '@uni/unidataset/medium'
import type { IDbKernel } from '../kernels/db/index.js'
import { TypedGraph } from '../kernels/pointer/typedGraph.js'
import { encodeGraphShards, openGraphShards } from './shards.js'
import type { GraphProjection } from './projection.js'

export * from './projection.js'
export * from './shards.js'
export type { Signature, OpenGraph }

const SIGNATURE = 'union.graph.Signature'
const OP = 'union.graph.Operation'
const GRAPH = 'union.graph.OpenGraph'

function fail(code: string): never {
  throw Object.assign(new Error(code), {code})
}

function checkSignature(sig: Signature) {
  lower(sig, {signature:sig.pin, inputs:[], nodes:[], outputs:[]})
}

function record(workspace: string, id: string, fields: Field[]): Medium {
  return {v:1, kind:'record', schema:{workspace,id,revision:'1'}, fields}
}

function field(roleId: string, order: number, input: Medium | string, occurrenceId = roleId): Field {
  return {occurrenceId, roleId, order, input:typeof input === 'string'
    ? {v:1,kind:'value',type:'text',value:input} : input}
}

function fields(value: Medium | undefined, workspace: string, id: string) {
  if (!value) fail('MISSING_TARGET')
  if (value.kind !== 'record' || value.schema.workspace !== workspace ||
      value.schema.id !== id || value.schema.revision !== '1') fail('WRONG_ENTITY')
  return value.fields
}

function text(f: Field | undefined) {
  if (!f || f.input.kind !== 'value' || f.input.type !== 'text') fail('WRONG_ENTITY')
  return f.input.value
}

// Store each declaration as fields visible to existing TypedGraph readers.
// IDs on type and operator declarations survive reordering. Slots have positional identity.
function declarations({pin,types,ops}: Signature) {
  const rows = types.map((type,i) => field('type',i,type,'type:'+type))
  for (const op of ops) {
    rows.push(field('op',rows.length,record(pin.workspace,OP,[
      field('name',0,op.id), field('output',1,op.output),
      ...op.inputs.map((type,i) => field('input',2+i,type,'input:'+i)),
    ]),'op:'+op.id))
  }
  return record(pin.workspace,SIGNATURE,rows)
}

function root(signature: Pin, digest: string) {
  return record(signature.workspace,GRAPH,[
    field('signature',0,{v:1,kind:'ref',target:signature,selection:{kind:'object'}}),
    field('manifest',1,digest),
  ])
}

export class GraphConstructionStore {
  private readonly db: IDbKernel
  private readonly typed: TypedGraph
  private readonly checker = createGraphChecker()

  constructor(db: IDbKernel) {
    this.db = db
    this.typed = new TypedGraph(db)
    db.sqlExec(`CREATE TABLE IF NOT EXISTS construction_shards (
      workspace TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (workspace,digest)
    ) STRICT, WITHOUT ROWID`)
  }

  private guard(pin: Pin, expectedHead: string | null, schema: string) {
    const current = this.typed.head(pin)
    if ((current?.revision ?? null) !== expectedHead) fail('STALE_HEAD')
    if (!current) return
    if (schema === SIGNATURE) this.signature(current)
    else this.readRoot(current)
  }

  publishSignature(signature: Signature, expectedHead: string | null) {
    const pin = readPin(signature.pin)
    checkSignature(signature)
    const content = declarations(signature)
    this.db.transaction(() => {
      this.guard(pin,expectedHead,SIGNATURE)
      this.typed.compose({pin,expectedHead,content})
    })
  }

  signature(target: Pin): Signature {
    const pin = readPin(target)
    const content = this.typed.read(pin)
    const rows = fields(content,pin.workspace,SIGNATURE)
    const types: string[] = []
    const ops: Signature['ops'][number][] = []
    for (const row of rows) {
      if (row.roleId === 'type') types.push(text(row))
      else {
        const op = fields(row.input,pin.workspace,OP)
        ops.push({id:text(op[0]), output:text(op[1]), inputs:op.slice(2).map(text)})
      }
    }
    const sig = {pin,types,ops}
    // Generic record writers can use any schema label. Never treat a label as a certificate.
    if (!isDeepStrictEqual(content,declarations(sig))) fail('WRONG_ENTITY')
    checkSignature(sig)
    return sig
  }

  /** Draft diagnostics only. A commit always validates the full snapshot. */
  check(graph: OpenGraph) {
    return this.checker.check(this.signature(graph.signature),graph)
  }

  private body(workspace: string, digest: string) {
    // Reading TEXT through node:sqlite can hide suffixes after an embedded NUL.
    const bytes = this.db.sqlQuery<{body:Uint8Array}>(
      'SELECT CAST(body AS BLOB) AS body FROM construction_shards WHERE workspace=? AND digest=?',
      [workspace,digest])[0]?.body
    if (bytes === undefined) return undefined
    try {
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
    } catch { fail('CORRUPT_SHARD') }
  }

  commit(target: Pin, expectedHead: string | null, graph: OpenGraph, shardSize?: number): string {
    const pin = readPin(target)
    if (pin.workspace !== readPin(graph.signature).workspace) fail('WORKSPACE_MISMATCH')
    const sig = this.signature(graph.signature)
    const {manifestDigest, blobs} = encodeGraphShards(sig,pin,graph,shardSize)
    this.db.transaction(() => {
      this.guard(pin,expectedHead,GRAPH)
      for (const [digest,body] of blobs) {
        const result = this.db.sqlExec(`INSERT INTO construction_shards (workspace,digest,body)
          VALUES (?,?,?) ON CONFLICT(workspace,digest) DO NOTHING`,[pin.workspace,digest,body])
        if (!result.changes && this.body(pin.workspace,digest) !== body) fail('CORRUPT_SHARD')
      }
      this.typed.compose({pin,expectedHead,content:root(sig.pin,manifestDigest),dependencies:[sig.pin]})
    })
    return manifestDigest
  }

  private readRoot(pin: Pin) {
    const content = this.typed.read(pin)
    const rows = fields(content,pin.workspace,GRAPH)
    const ref = rows[0]?.input
    const digest = text(rows[1])
    if (ref?.kind !== 'ref' || ref.target.workspace !== pin.workspace || !/^[0-9a-f]{64}$/.test(digest) ||
        !isDeepStrictEqual(content,root(ref.target,digest))) fail('WRONG_ENTITY')
    return {digest,sig:this.signature(ref.target)}
  }

  async open(target: Pin) {
    const pin = readPin(target)
    const {digest,sig} = this.readRoot(pin)
    return openGraphShards(sig,pin,digest,key => this.body(pin.workspace,key))
  }

  /** An incomplete snapshot never replaces a complete projection. */
  async rebuild(target: Pin, projection: GraphProjection) {
    const reader = await this.open(target)
    const graph = await reader.snapshot()
    projection.rebuild(reader.pin,this.signature(reader.signature),graph)
  }
}
