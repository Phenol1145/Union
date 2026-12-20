/** Portable, versioned representation for a single selection. No file or database access. */
import { parsePointerUri } from '../pointer/uri.js'

import type { Scalar } from './types.js'

export type BasicType = Scalar['type']
export type BasicValue<T extends BasicType = BasicType> = Readonly<Extract<Scalar, { type: T }>>

export type ValueMedium = Readonly<{
  version: 1
  value: BasicValue
  source?: Readonly<{uri: string; version: string}>
  typeId?: string
}>
export type ReferenceMedium = Readonly<{version: 1; ref: string}>
export type SelectionMedium = ValueMedium | ReferenceMedium

function fail(code = 'INVALID_VALUE'): never {
  throw Object.assign(new TypeError(code), {code})
}

function record(input: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
      Reflect.ownKeys(input).some(key => {
        const descriptor = Object.getOwnPropertyDescriptor(input, key)!
        return typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)
      }) ||
      !required.every(key => Object.prototype.hasOwnProperty.call(input, key)) ||
      Object.keys(input).some(key => !required.includes(key) && !optional.includes(key))) fail()
  return input as Record<string, unknown>
}

function validText(input: unknown): input is string {
  // Exclude isolated UTF-16 surrogates that change on UTF-8 encoding.
  return typeof input === 'string' && !/[\ud800-\udfff]/u.test(input)
}
function calendar(input: unknown): input is string {
  if (typeof input !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(input) || input.startsWith('0000')) return false
  const date = new Date(input + 'T00:00:00.000Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input
}
const validators: Readonly<Record<BasicType,(input: unknown) => boolean>> = {
  text: validText, integer: Number.isSafeInteger, number: Number.isFinite,
  boolean: input => typeof input === 'boolean', date: calendar, null: input => input === null,
}
export function isBasicType(input: unknown): input is BasicType {
  return typeof input === 'string' && Object.prototype.hasOwnProperty.call(validators, input)
}

/** No coercion. Both numeric types use JS numbers, with -0 normalized for JSON. */
export function basic<T extends BasicType>(type: T, input: unknown): BasicValue<T> {
  if (!isBasicType(type) || !validators[type](input)) fail()
  return Object.freeze({type, value: input === 0 ? 0 : input}) as BasicValue<T>
}
export function readBasic(input: unknown): BasicValue {
  const {type,value} = record(input, ['type','value'])
  if (!isBasicType(type)) fail()
  return basic(type,value)
}

/** Parse only at an explicit text boundary. A string never selects its own type. */
export function parseBasic<T extends BasicType>(type: T, text: string): BasicValue<T> {
  if (!validText(text)) fail()
  let value: unknown = text
  switch (type) {
    case 'integer':
      if (!/^-?(?:0|[1-9]\d*)$/.test(text)) fail()
      value = Number(text)
      break
    case 'number':
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) fail()
      value = Number(text)
      if (value === 0 && /[1-9]/.test(text.split(/[Ee]/)[0])) fail()
      break
    case 'boolean':
      if (text !== 'true' && text !== 'false') fail()
      value = text === 'true'
      break
    case 'null':
      if (text !== 'null') fail()
      value = null
      break
  }
  return basic(type,value)
}

export function formatBasic(input: BasicValue): string {
  return String(readBasic(input).value)
}

function reference(input: unknown): string {
  if (!validText(input) || input.length > 4096 || /[\s\x00-\x1f\x7f]/.test(input)) fail()
  // The general UniPointer parser also supports collection-level links and
  // ignores unknown parameters. Medium needs exactly one explicit selection.
  if (!/^(?:(?:unimap|onelook):\/\/doc\/[^?#]+\?|unidataset:\/\/(?:tables|literature|code)\/[^?#]+#|unidoc:\/\/doc\/[^?#]+#)[^?#&]+$/.test(input)) fail()
  const parsed = parsePointerUri(input)
  const present = (id: string) => !!id?.trim() && !/[\x00-\x1f\x7f]/.test(id)
  if (!parsed || !present(parsed.containerId)) fail()
  const [[key, anchor] = []] = Object.entries(parsed.params)
  if (!key || !anchor || !present(anchor)) fail()
  switch (parsed.kind) {
    case 'map_node': if (key !== 'node') fail(); break
    case 'map_tree': if (key !== 'tree') fail(); break
    case 'unidoc_block': if (key !== 'block') fail(); break
    case 'table_cell': {
      const separator = anchor.indexOf(':')
      if (separator < 1 || !present(anchor.slice(0,separator)) || !present(anchor.slice(separator+1))) fail()
      break
    }
    case 'table_slice':
      if (!['slice','view','row'].includes(key)) fail()
      break
    case 'literature_clip':
      if (key !== 'clip' && !(key === 'page' && /^\d+$/.test(anchor) && Number.isSafeInteger(Number(anchor)))) fail()
      break
    case 'code_slice': {
      const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(parsed.fragment ?? '')
      if (!lines || !Number.isSafeInteger(Number(lines[2] ?? lines[1])) ||
          (lines[2] && Number(lines[2]) < Number(lines[1]))) fail()
      break
    }
  }
  return input
}

/** Keep identity/version separate from content. Never copy pointer snapshots or extra fields. */
export function readSelectionMedium(input: unknown): SelectionMedium {
  const data = record(input, ['version'], ['ref','value','typeId','source'])
  if (data.version !== 1) fail()
  if (Object.prototype.hasOwnProperty.call(data,'ref')) {
    record(input,['version','ref'])
    return Object.freeze({version:1, ref:reference(data.ref)})
  }
  if (!Object.prototype.hasOwnProperty.call(data,'value')) fail()
  const value = readBasic(data.value)
  let source: ValueMedium['source']
  if (Object.prototype.hasOwnProperty.call(data,'source')) {
    const {uri,version} = record(data.source,['uri','version'])
    if (!validText(version) || !version.trim() || version.length > 256) fail()
    source = Object.freeze({uri:reference(uri),version})
  }
  let typeId: string | undefined
  if (Object.prototype.hasOwnProperty.call(data,'typeId')) {
    if (!validText(data.typeId) || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.:-]{0,127}$/u.test(data.typeId)) fail()
    typeId = data.typeId
  }
  return Object.freeze({version:1,value,...(source && {source}),...(typeId && {typeId})})
}

export function requireValue(input: unknown): BasicValue {
  const medium = readSelectionMedium(input)
  if ('ref' in medium) fail('UNRESOLVED_REFERENCE')
  return medium.value
}
