import { basic, isBasicType, readMedium, type Medium } from '../medium/index.js'
import type { TableCellFormat } from '../core/types.js'

export type AxisItem = { id: string; label: string }
export type TensorAxis = { id: string; items: AxisItem[] }
export type TensorCell = { id: string; at: string[]; value: Medium; format?: TableCellFormat }
export type TensorShape = { id: string; axes: TensorAxis[]; cells: TensorCell[] }
export type TensorSnapshot = TensorShape & { v: 1; revision: number }
export type TensorReference = { tensorId: string; elementId: string; revision: number | 'live' }
type Edit =
  | { kind: 'write'; at: string[]; value: Medium; format?: TableCellFormat | null }
  | { kind: 'clear'; at: string[] }
  | { kind: 'insert'; axis: string; at: number; item: AxisItem }
  | { kind: 'move'; axis: string; item: string; to: number }
  | { kind: 'delete'; axis: string; item: string }

function check(test: unknown, code = 'INVALID_TENSOR'): asserts test {
  if (!test) throw new TypeError(code)
}
function id(input: string) {
  check(typeof input === 'string' && input.trim() && !/[\u0000\ud800-\udfff]/u.test(input), 'INVALID_ID')
  return input
}
function position(n: number, size: number) {
  check(Number.isSafeInteger(n) && n >= 0 && n < size, 'OUT_OF_RANGE')
  return n
}
function index<T extends {id:string}>(items: T[]) {
  const result = new Map<string,number>()
  for (const item of items) {
    check(!result.has(id(item.id)), 'DUPLICATE_ID')
    result.set(item.id,result.size)
  }
  return result
}
function freeze<T>(data:T):T {
  if (data && typeof data === 'object' && !Object.isFrozen(data)) {
    for (const child of Object.values(data)) freeze(child)
    Object.freeze(data)
  }
  return data
}
function parseCell(cell:TensorCell):TensorCell {
  const value=readMedium(cell.value)
  check(value.kind !== 'hole','UNRESOLVED')
  const data:TensorCell={id:id(cell.id), at:[...cell.at], value}
  if (cell.format !== undefined) {
    check(value.kind==='value' && value.type==='text','INVALID_CELL_TYPE')
    if (cell.format.kind==='formula') data.format={kind:'formula'}
    else {
      check(cell.format.kind==='code','INVALID_CELL_FORMAT')
      data.format={kind:'code',language:id(cell.format.language)}
    }
  }
  return data
}

/** Sparse, immutable. Axis positions may change. Element IDs never encode a display position. */
export class OrderedTensor {
  readonly #snapshot: TensorSnapshot
  readonly #locations: Map<string,number>[]
  readonly #cells = new Map<string,TensorCell>()
  readonly #byId = new Map<string,TensorCell>()

  constructor(source: TensorSnapshot) {
    check(source.v===1 && Number.isSafeInteger(source.revision) && source.revision>0)
    check(Array.isArray(source.axes) && source.axes.length && Array.isArray(source.cells),'INVALID_RANK')
    index(source.axes)
    const axes=source.axes.map(axis=>{
      check(Array.isArray(axis.items))
      return {id:axis.id,items:axis.items.map(item=>{
        check(typeof item.label==='string','INVALID_LABEL')
        return {id:id(item.id),label:item.label}
      })}
    })
    this.#locations=axes.map(a=>index(a.items))
    const cells:TensorCell[]=[]
    for (const raw of source.cells) {
      check(Array.isArray(raw.at) && raw.at.length===axes.length,'INVALID_RANK')
      const cell=parseCell(raw)
      check(cell.at.every((item,i)=>this.#locations[i].has(item)),'OUT_OF_RANGE')
      const key=JSON.stringify(cell.at)
      check(!this.#cells.has(key) && !this.#byId.has(cell.id),'DUPLICATE_CELL')
      this.#cells.set(key,cell)
      this.#byId.set(cell.id,cell)
      cells.push(cell)
    }
    cells.sort((a,b)=>{
      for (const [i,positions] of this.#locations.entries()) {
        const delta=positions.get(a.at[i])!-positions.get(b.at[i])!
        if (delta) return delta
      }
      return 0
    })
    this.#snapshot=freeze({v:1,id:id(source.id),revision:source.revision,axes,cells})
    Object.freeze(this)
  }
  get id() { return this.#snapshot.id }
  get revision() { return this.#snapshot.revision }
  toJSON() { return this.#snapshot }

  at(...offsets:number[]) {
    const {axes}=this.#snapshot
    check(offsets.length===axes.length,'INVALID_RANK')
    return this.cell(offsets.map((n,i)=>axes[i].items[position(n,axes[i].items.length)].id))
  }
  cell(at:string[]) {
    check(Array.isArray(at) && at.length===this.#locations.length,'INVALID_RANK')
    for (let i=0;i<at.length;i++) check(this.#locations[i].has(at[i]),'OUT_OF_RANGE')
    return this.#cells.get(JSON.stringify(at))
  }
  slice(selection:Record<string,string[]>) {
    const {axes,cells}=this.#snapshot
    const filters=Object.entries(selection).map(([key,items])=>{
      const axis=axes.findIndex(a=>a.id===key)
      check(axis>=0 && Array.isArray(items),'UNKNOWN_AXIS')
      const selected=new Set(items)
      check(selected.size===items.length,'DUPLICATE_ID')
      for (const item of selected) check(this.#locations[axis].has(item),'OUT_OF_RANGE')
      return {axis,selected}
    })
    return cells.filter(cell=>filters.every(({axis,selected})=>selected.has(cell.at[axis])))
  }
  ref(elementId:string, mode:'live'|'pinned'):TensorReference {
    check(this.#byId.has(elementId),'MISSING_ELEMENT')
    check(mode==='live'||mode==='pinned')
    return Object.freeze({tensorId:this.id,elementId,revision:mode==='live'?'live':this.revision})
  }
  resolve(ref:TensorReference) {
    if (ref.tensorId===this.id && (ref.revision==='live'||ref.revision===this.revision)) {
      return this.#byId.get(ref.elementId)
    }
  }
  edit(expectedRevision:number, change:Edit) {
    check(expectedRevision===this.revision,'STALE_REVISION')
    const next=structuredClone(this.#snapshot)
    next.revision++
    if (change.kind==='write'||change.kind==='clear') {
      const prior=this.cell(change.at)
      if (prior) next.cells=next.cells.filter(c=>c.id!==prior.id)
      if (change.kind==='write') {
        const format=change.format===undefined?prior?.format:change.format
        next.cells.push({id:prior?.id??crypto.randomUUID(),at:change.at,value:change.value,
          ...(format && {format})})
      } else check(prior,'MISSING_ELEMENT')
    } else {
      const i=next.axes.findIndex(axis=>axis.id===change.axis)
      check(i>=0,'UNKNOWN_AXIS')
      const items=next.axes[i].items
      if (change.kind==='insert') {
        items.splice(position(change.at,items.length+1),0,change.item)
      } else {
        const old=items.findIndex(member=>member.id===change.item)
        check(old>=0,'MISSING_MEMBER')
        const [item]=items.splice(old,1)
        if (change.kind==='move') items.splice(position(change.to,items.length+1),0,item)
        else {
          check(change.kind==='delete')
          next.cells=next.cells.filter(c=>c.at[i]!==change.item)
        }
      }
    }
    return new OrderedTensor(next)
  }
}

export function createTensor(data:TensorShape) {
  return new OrderedTensor({...data,revision:1,v:1})
}
export function readTensor(data:unknown) {
  return new OrderedTensor(data as TensorSnapshot)
}

type Column = { id:string; key?:string; label?:string; name?:string; type?:string }
type Rows = {columns:Column[]; rows:{id:string; cells:Record<string,unknown>; cellTypes?:Record<string,TableCellFormat>}[]}
type TableInput = (Rows & {id:string}) | {meta:{id:string;version:number};payload:Rows}

function legacyValue(raw:unknown, type?:string):Medium {
  if (raw===null) return {v:1,kind:'value',type:'null',value:null}
  if (typeof raw==='object') {
    const value=readMedium(raw)
    check(value.kind==='ref' && (!type || type==='relation'),'INVALID_CELL_TYPE')
    return value
  }
  const inferred=typeof raw==='boolean'?'boolean':typeof raw==='number'?'number':'text'
  const expected=type==='select'||type==='formula'?'text':type??inferred
  check(isBasicType(expected),'INVALID_CELL_TYPE')
  return {v:1,kind:'value',...basic(expected,raw)}
}

/** Import a flat TableDB or the typed dataset envelope without writing to the original file. */
export function tableTensor(input:TableInput, previous?:OrderedTensor) {
  const typed='payload' in input
  const {rows,columns}=typed?input.payload:input
  const tensorId=typed?input.meta.id:input.id
  check(!previous || previous.id===tensorId,'WRONG_TABLE')
  const revision=typed?input.meta.version:(previous?.revision??0)+1
  check(!previous || revision>previous.revision,'STALE_REVISION')
  const keys=columns.map(c=>id(typed?c.key!:c.id))
  check(new Set(keys).size===columns.length,'DUPLICATE_COLUMN')
  const axes=[
    {id:'rows',items:rows.map(r=>({id:r.id,label:r.id}))},
    {id:'columns',items:columns.map(c=>({id:c.id,label:c.label??c.name??c.id}))},
  ]
  const prior=new Map(previous?.toJSON().cells.map(c=>[JSON.stringify(c.at),c.id]))
  const cells:TensorCell[]=[]
  const byKey=new Map(keys.map((key,i)=>[key,columns[i]]))
  for (const row of rows) {
    for(const key of Object.keys(row.cellTypes??{})) check(Object.hasOwn(row.cells,key),'ORPHAN_FORMAT')
    for(const [key,raw] of Object.entries(row.cells)) {
      const col=byKey.get(key)
      check(col,'MISSING_COLUMN')
      const at=[row.id,col.id]
      const format=row.cellTypes?.[key]??(col.type==='formula'?{kind:'formula' as const}:undefined)
      cells.push({id:prior.get(JSON.stringify(at))??crypto.randomUUID(),at,
        value:legacyValue(raw,format?'text':col.type), ...(format && {format})})
    }
  }
  return new OrderedTensor({v:1,id:tensorId,revision,axes,cells})
}
