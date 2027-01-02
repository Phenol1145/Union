/**
 * Pure, first-order graph kernel experiment. The host must resolve an authorized immutable
 * signature and parse its transport before calling this module. No effects, implicit aliases,
 * proof search or object identity merging. Labels below are local to a single signature pin.
 */
import { readPin, type Pin } from '@uni/unidataset/medium'

export type Signature = {
  pin: Pin
  types: readonly string[]
  ops: readonly { id: string; inputs: readonly string[]; output: string }[]
}
export type OpenGraph = {
  signature: Pin
  inputs: readonly { id: string; type: string }[]
  nodes: readonly { id: string; op: string; args: readonly string[] }[]
  outputs: readonly { source: string; type: string }[]
}
export type Program = { rows: { op: string; args: number[] }[]; outputs: number[] }

type Problem = 'STALE_SIGNATURE' | 'DUPLICATE' | 'UNKNOWN_TYPE' | 'UNKNOWN_OPERATOR' |
  'ARITY' | 'TYPE' | 'MISSING' | 'CYCLE' | 'INVALID_ID'

function fail(code: Problem, at: string, slot?: number): never {
  throw Object.assign(new Error(code), {code, at, slot})
}

/** One identity across the in-memory graph, UTF-8 shards and SQLite TEXT keys. */
export function isGraphId(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.trim() === value && !/[\0\uD800-\uDFFF]/u.test(value)
}

function key(id: string): string {
  if (!isGraphId(id)) fail('INVALID_ID','id')
  return id
}

function declare<T>(table: Map<string,T>, id: string, value: T) {
  if (table.has(key(id))) fail('DUPLICATE',id)
  table.set(id,value)
}

/** Named sources → checked slots of Union.GraphConstruction.Program.
 * A row at position k sees the latest k results in reverse order, then the original inputs.
 * The order of rows may vary. The order and multiplicity of arguments may not.
 */
export function lower(signature: Signature, g: OpenGraph): Program {
  const sig=readPin(signature.pin), pin=readPin(g.signature)
  if (sig.workspace !== pin.workspace || sig.id !== pin.id || sig.revision !== pin.revision)
    fail('STALE_SIGNATURE','signature')
  const types=new Set<string>()
  for (const t of signature.types) {
    if (types.has(key(t))) fail('DUPLICATE',t)
    types.add(t)
  }
  function type(t: string) {
    if (!types.has(key(t))) fail('UNKNOWN_TYPE',t)
    return t
  }
  const ops=new Map<string,Signature['ops'][number]>()
  for (const op of signature.ops) {
    declare(ops,op.id,op)
    type(op.output)
    for (const t of op.inputs) type(t)
  }
  type Source = { type: string; index?: number; users: number[] }
  const source=new Map<string,Source>()
  for (const [i,p] of g.inputs.entries()) declare(source,p.id,{type:type(p.type),index: -1-i,users:[]})
  for (const node of g.nodes) {
    const op=ops.get(key(node.op))
    if (!op) fail('UNKNOWN_OPERATOR',node.id)
    if (node.args.length !== op.inputs.length) fail('ARITY',node.id)
    declare(source,node.id,{type:op.output,users:[]})
  }
  function check(src: string, expected: string, at: string, slot: number) {
    const found=source.get(key(src))
    if (!found) fail('MISSING',at,slot)
    if (found.type !== expected) fail('TYPE',at,slot)
    return found
  }
  const ready:number[]=[], pending:number[]=[]
  for (const [i,node] of g.nodes.entries()) {
    const op=ops.get(node.op)!
    pending[i]=0
    for (const [slot,arg] of node.args.entries()) {
      const input=check(arg,op.inputs[slot],node.id,slot)
      if (input.index === undefined) {
        pending[i]++
        input.users.push(i)
      }
    }
    if (!pending[i]) ready.push(i)
  }
  for (const [slot,out] of g.outputs.entries()) check(out.source,type(out.type),'outputs',slot)

  const rows:Program['rows']=[]
  const offset=(id:string)=>rows.length-1-source.get(id)!.index!
  // The queue contains newly ready nodes too. Never recurse on the graph depth.
  for (let pos=0;pos<ready.length;pos++) {
    const node=g.nodes[ready[pos]]
    const result=source.get(node.id)!
    const args=node.args.map(offset)
    result.index=rows.length
    rows.push({op:node.op,args})
    for (const user of result.users) if (--pending[user]===0) ready.push(user)
  }
  if (rows.length!==g.nodes.length) fail('CYCLE',g.nodes[pending.findIndex(n=>n>0)].id)
  return {rows,outputs:g.outputs.map(o=>offset(o.source))}
}

function sameTypes(a: readonly {type:string}[],b: readonly {type:string}[]) {
  return a.length===b.length && a.every((p,i)=>p.type===b[i].type)
}

/** Compare terms by exact interning in one arena. No probabilistic digest comparison.
 * Only observable outputs participate, after type-checking the entire input.
 */
export function equivalent(sig: Signature,a: OpenGraph,b: OpenGraph): boolean {
  const lhs=lower(sig,a),rhs=lower(sig,b)
  if (!sameTypes(a.inputs,b.inputs) || !sameTypes(a.outputs,b.outputs)) return false
  const arena=new Map<string,number>()
  function intern(parts: (number|string)[]) {
    const shape=JSON.stringify(parts)
    const prior=arena.get(shape)
    if (prior!==undefined) return prior
    const next=arena.size
    arena.set(shape,next)
    return next
  }
  const inputs=a.inputs.map((_,i)=>intern(['input',i]))
  function reduce(p: Program) {
    const values:number[]=[]
    function read(slot:number): number {
      return slot<values.length ? values[values.length-1-slot] : inputs[slot-values.length]
    }
    for (const row of p.rows) values.push(intern(['op',row.op,...row.args.map(read)]))
    return p.outputs.map(read)
  }
  const x=reduce(lhs),y=reduce(rhs)
  return x.every((id,i)=>id===y[i])
}
