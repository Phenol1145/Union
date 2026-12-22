// Same wire codes as @uni/gateway-client. Never copy request values into diagnostics.
export type ContractErrorCode =
  | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'METHOD_NOT_FOUND'
  | 'INVALID_PARAMS' | 'CONFLICT' | 'TIMEOUT' | 'INTERNAL'

export type ManagementWireErrorCode =
  | 'UNSUPPORTED_API_VERSION' | 'INSTANCE_MISMATCH'
  | 'UNAUTHORIZED' | 'FORBIDDEN' | 'LOCAL_CLI_ONLY'
  | 'BUSINESS_RPC_FORBIDDEN' | 'SCOPE_VIOLATION'
  | 'PLAN_EXPIRED' | 'PLAN_INVALID' | 'PLAN_CONFLICT'
  | 'INVALID_REQUEST' | 'NOT_FOUND' | 'TIMEOUT' | 'INTERNAL'

export type AnyContractErrorCode = ContractErrorCode | ManagementWireErrorCode

export class ContractError<C extends AnyContractErrorCode = ContractErrorCode> extends Error {
  readonly code: C
  readonly path: string
  readonly details: { readonly path: string }

  constructor(code: C, path: string, message: string) {
    super(message + ' (' + path + ')')
    this.name = 'ContractError'
    this.code = code
    this.path = path
    this.details = { path }
  }

  toJSON() {
    return { code: this.code, message: this.message, details: this.details }
  }
}

export function invalid(path: string, message = '字段格式无效'): never {
  throw new ContractError('INVALID_PARAMS', path || '$', message)
}

export function conflict(path: string, message: string): never {
  throw new ContractError('CONFLICT', path, message)
}

export function field(path: string, key: string) {
  return path ? path + '.' + key : key
}

// Capture own enumerable data once. Optional fields must not resolve through a prototype.
export function record(raw: unknown, path: string, keys?: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid(path)
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) invalid(path)
  const data = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') invalid(path)
    const prop = Object.getOwnPropertyDescriptor(raw, key)
    if (!prop?.enumerable || !('value' in prop) || ['__proto__', 'constructor', 'prototype'].includes(key)
      || (keys && !keys.includes(key))) invalid(field(path, key), '禁止或未声明的字段')
    data[key] = prop.value
  }
  return data
}

type Reader<T> = (raw: unknown, path: string) => T

export function list<T>(raw: unknown, path: string, read: Reader<T>): T[] {
  if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype
    || Reflect.ownKeys(raw).length !== raw.length + 1) invalid(path)
  const result: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const index = path + '[' + i + ']'
    if (!prop?.enumerable || !('value' in prop)) invalid(index)
    result.push(read(prop.value, index))
  }
  return result
}

export function unique<T>(raw: unknown, path: string, read: Reader<T>, allowEmpty = false): readonly T[] {
  const seen = new Set<T>()
  const result = list(raw, path, (value, index) => {
    const item = read(value, index)
    if (seen.has(item)) invalid(index, '重复条目')
    seen.add(item)
    return item
  })
  if (!allowEmpty && !result.length) invalid(path, '需要至少一项')
  return Object.freeze(result)
}

export function oneOf<const T extends string>(...choices: T[]): Reader<T> {
  return (raw, path) => {
    const match = choices.find(option => raw === option)
    if (match === undefined) invalid(path, '未知选项')
    return match
  }
}

export function id(raw: unknown, path: string): string {
  if (typeof raw !== 'string' || !/^[a-zA-Z0-9][\w-]*(?:[.:][\w-]+)*$/.test(raw)) invalid(path, '无效标识')
  return raw
}

export function version(raw: unknown, path: string): string {
  if (typeof raw !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(raw)
    || !raw.split('.').every(n => Number.isSafeInteger(Number(n)))) invalid(path, '无效的三段版本号')
  return raw
}
