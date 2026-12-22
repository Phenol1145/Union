import { field, invalid, record, unique } from './checks.js'

export interface ObjectSchema {
  readonly type: 'object'
  readonly properties: Readonly<Record<string, ValueSchema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: false
}

export type ValueSchema =
  | ObjectSchema
  | { readonly type: 'array', readonly items: ValueSchema }
  | { readonly type: 'integer' | 'number' | 'boolean' | 'string' | 'null' }

export function readSchema(raw: unknown, path: string, depth = 0): ValueSchema {
  if (depth > 32) invalid(path, '类型嵌套过深')
  const schema = record(raw, path)
  switch (schema.type) {
    case 'object': {
      record(schema, path, ['type', 'properties', 'required', 'additionalProperties'])
      if ('additionalProperties' in schema && schema.additionalProperties !== false) {
        invalid(path + '.additionalProperties')
      }
      const fields = record(schema.properties, path + '.properties')
      const properties = Object.fromEntries(Object.entries(fields).map(([key, value]) => {
        const childPath = field(path + '.properties', key)
        if (!key) invalid(childPath)
        return [key, readSchema(value, childPath, depth + 1)]
      }))
      const required = unique('required' in schema ? schema.required : [], path + '.required', (key, index) => {
        if (typeof key !== 'string' || !Object.hasOwn(properties, key)) invalid(index, '字段未声明')
        return key
      }, true)
      return Object.freeze({ type: 'object', properties: Object.freeze(properties), required, additionalProperties: false })
    }
    case 'array': {
      record(schema, path, ['type', 'items'])
      return Object.freeze({ type: 'array', items: readSchema(schema.items, path + '.items', depth + 1) })
    }
    case 'integer': case 'number': case 'boolean': case 'string': case 'null':
      record(schema, path, ['type'])
      return Object.freeze({ type: schema.type })
    default: invalid(path + '.type', '未知数据类型')
  }
}
