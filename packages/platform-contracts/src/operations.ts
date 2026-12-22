import { ContractError, conflict, field, id, invalid, list, record, version } from './checks.js'
import type { EntryPoint, OperationDefinition } from './manifest.js'
import type { ObjectSchema, ValueSchema } from './schema.js'

/** Literal schemas infer one shared static type for all adapters. Loaded JSON still needs runtime validation. */
export type SchemaValue<S extends ValueSchema> =
  ValueSchema extends S ? unknown :
  S extends ObjectSchema ? ObjectSchema extends S ? Record<string, unknown> :
    S extends { required: readonly (infer K)[] } ? (
      { [P in keyof S['properties'] & K]: SchemaValue<S['properties'][P]> }
      & { [P in Exclude<keyof S['properties'], K>]?: SchemaValue<S['properties'][P]> }
    ) : { [P in keyof S['properties']]?: SchemaValue<S['properties'][P]> } :
  S extends { type: 'array', items: infer Item extends ValueSchema } ? readonly SchemaValue<Item>[] :
  S extends { type: 'integer' | 'number' } ? number :
  S extends { type: 'string' } ? string :
  S extends { type: 'boolean' } ? boolean :
  S extends { type: 'null' } ? null : unknown

export interface OperationRequest {
  id?: string
  ns: string
  method: string
  params?: Record<string, unknown>
  contractVersion?: string
  traceId?: string
  idempotencyKey?: string
  auth?: { token?: string }
  client?: string
  ts?: number
}

/** Visibility is metadata, not authorization. Never expose management via a business adapter. */
export function operationsFor(operations: readonly OperationDefinition[], entry: EntryPoint): OperationDefinition[] {
  return operations.filter(op => op.entries.includes(entry)
    && (entry === 'local-admin' || !op.permissions.includes('local-admin')))
}

export function resolveOperation(operations: readonly OperationDefinition[], request: unknown): OperationDefinition {
  const raw = record(request, '', [
    'id', 'ns', 'method', 'params', 'auth', 'client', 'ts', 'contractVersion', 'traceId', 'idempotencyKey',
  ])
  const ns = id(raw.ns, 'ns')
  const method = id(raw.method, 'method')
  const requested = 'contractVersion' in raw ? version(raw.contractVersion, 'contractVersion') : undefined
  const matches = operations.filter(op => op.ns === ns && op.method === method)
  if (!matches.length) throw new ContractError('METHOD_NOT_FOUND', 'method', '网关方法未注册')
  // An unversioned legacy RPC may select a single v1, never a newer major or a registration-order winner.
  const compatible = matches.filter(op => requested === undefined
    ? op.contractVersion.startsWith('1.') : op.contractVersion === requested)
  if (compatible.length !== 1) conflict('contractVersion', '没有唯一匹配的接口版本')
  return compatible[0]
}

function valueFor(schema: ValueSchema, raw: unknown, path: string): unknown {
  switch (schema.type) {
    case 'object': {
      const data = record(raw, path)
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(data, key)) invalid(field(path, key), '缺少必填字段')
      }
      return Object.freeze(Object.fromEntries(Object.entries(data).map(([key, value]) => {
        const child = field(path, key)
        if (!Object.hasOwn(schema.properties, key)) invalid(child, '字段未声明')
        return [key, valueFor(schema.properties[key], value, child)]
      })))
    }
    case 'array':
      return Object.freeze(list(raw, path, (item, index) => valueFor(schema.items, item, index)))
    case 'integer': if (Number.isSafeInteger(raw)) return raw; break
    case 'number': if (Number.isFinite(raw)) return raw; break
    case 'string': case 'boolean': if (typeof raw === schema.type) return raw; break
    case 'null': if (raw === null) return null; break
  }
  invalid(path, '数据与声明类型不符')
}

export function validateParams<Op extends OperationDefinition>(op: Op, params: unknown = {}): SchemaValue<Op['input']> {
  return valueFor(op.input, params, 'params') as SchemaValue<Op['input']>
}

export function validateResult<Op extends OperationDefinition>(op: Op, result: unknown): SchemaValue<Op['output']> {
  try {
    return valueFor(op.output, result, 'result') as SchemaValue<Op['output']>
  } catch (error) {
    if (!(error instanceof ContractError)) throw error
    throw new ContractError('INTERNAL', error.path, '提供者返回值与声明不符')
  }
}
