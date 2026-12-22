import { validateParams, validateResult, type OperationDefinition } from '@uni/platform-contracts'

const read = {
  id: 'notes.read', ns: 'notes', method: 'read', contractVersion: '1.0.0', provider: 'notes',
  mode: 'sync', entries: ['vscode', 'mcp', 'workflow'], permissions: ['read'],
  input: { type: 'object', properties: { q: { type: 'string' }, limit: { type: 'integer' } }, required: ['q'] },
  output: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
} as const satisfies OperationDefinition

const call = validateParams(read, { q: 'hello' })
const query: string = call.q
const limit: number | undefined = call.limit
// @ts-expect-error An optional parameter is not guaranteed to be present.
const count: number = call.limit
// @ts-expect-error Undeclared properties are not available to adapters.
const host = call.host
const result = validateResult(read, [])
const first: string = result[0].text
// @ts-expect-error All three entry points get the same result type.
const wrong: number = result[0].text
