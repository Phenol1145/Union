import test from 'node:test'
import assert from 'node:assert/strict'
import * as contracts from '@uni/platform-contracts'
import { lookup, plugin } from './fixtures.mjs'

const { resolveOperation, validateParams, validateResult, operationsFor, validateManifest } = contracts
const v2 = { ...lookup, id: 'search.local.v2', contractVersion: '2.0.0', entries: ['vscode'] }
const { operations } = validateManifest({ ...plugin, operations: [v2, lookup] })
const legacy = { id: 'rpc-1', ns: 'search', method: 'local', params: { q: '', limit: 0, draft: false } }

test('all entry points consume the very same versioned operation and preserve falsy values', () => {
  for (const entry of ['vscode', 'workflow', 'mcp']) {
    const catalog = operationsFor(operations, entry)
    const operation = resolveOperation(catalog, legacy)
    assert.equal(operation, operations[1])
    assert.deepEqual(validateParams(operation, legacy.params), { q: '', limit: 0, draft: false })
  }
  assert.equal(operationsFor(operations, 'mcp').length, 1)
})

test('explicit versions dispatch independently of order, with no fallback across incompatible versions', () => {
  assert.equal(resolveOperation(operations, { ...legacy, contractVersion: '2.0.0' }), operations[0])
  assert.equal(resolveOperation(operations, { ...legacy, contractVersion: '1.0.0' }), operations[1])
  const conflict = { code: 'CONFLICT', path: 'contractVersion' }
  assert.throws(() => resolveOperation(operations, { ...legacy, contractVersion: '3.0.0' }), conflict)
  assert.throws(() => resolveOperation([operations[0]], legacy), conflict)
  assert.throws(() => resolveOperation([lookup, { ...lookup, contractVersion: '1.1.0' }], legacy), conflict)
})

test('legacy gateway diagnostics distinguish invalid request, unknown method and bad version', () => {
  assert.throws(() => resolveOperation(operations, { ...legacy, method: 'unknown' }), {
    code: 'METHOD_NOT_FOUND', path: 'method', details: { path: 'method' },
  })
  for (const [key, value] of [['ns', ''], ['method', null], ['provider', 'guest'], ['contractVersion', '1.x']]) {
    assert.throws(() => resolveOperation(operations, { ...legacy, [key]: value }), {
      code: 'INVALID_PARAMS', path: key,
    })
  }
  assert.throws(() => resolveOperation(operations, Object.create(legacy)), { code: 'INVALID_PARAMS' })
})

test('legacy omission is an empty object only when every field is optional', () => {
  assert.deepEqual(validateParams({ ...lookup, input: { type: 'object', properties: {} } }), {})
  assert.throws(() => validateParams(lookup), { code: 'INVALID_PARAMS', path: 'params.q' })
})

for (const [params, path] of [
  [null, 'params'], [[], 'params'], [Object.create({ q: 'inherited' }), 'params'],
  [{ q: 0 }, 'params.q'], [{ q: null }, 'params.q'], [{ q: 'x', limit: 1.5 }, 'params.limit'],
  [{ q: 'x', limit: Number.MAX_SAFE_INTEGER + 1 }, 'params.limit'],
  [{ q: 'x', draft: 'false' }, 'params.draft'], [{ q: 'x', stale: true }, 'params.stale'],
  [JSON.parse('{"q":"x","__proto__":{"admin":true}}'), 'params.__proto__'],
]) {
  test('strictly validates ' + path + ' without coercion or dropping unknown fields', () => {
    assert.throws(() => validateParams(lookup, params), { code: 'INVALID_PARAMS', path })
  })
}

test('nested snapshots preserve arrays and explicit null, reject getters and sparse arrays', () => {
  const op = { ...lookup, input: { type: 'object', properties: {
    rows: { type: 'array', items: { type: 'null' } },
  } } }
  const rows = [null]
  const params = validateParams(op, { rows })
  rows[0] = false
  assert.deepEqual(params, { rows: [null] })
  for (const input of [[undefined], [0], [{ get a() { throw Error('getter called') } }]]) {
    assert.throws(() => validateParams(op, { rows: input }), { code: 'INVALID_PARAMS', path: 'params.rows[0]' })
  }
  assert.throws(() => validateParams(op, { rows: Array(2) }), { code: 'INVALID_PARAMS' })
  assert.throws(() => validateParams(op, { get rows() { throw Error('getter called') } }), {
    code: 'INVALID_PARAMS', path: 'params.rows',
  })
})

test('bad provider output reports INTERNAL at a nested field without exposing the payload', () => {
  const rows = [{ text: 'result', score: 0.7 }]
  assert.deepEqual(validateResult(lookup, rows), rows)
  for (const score of [NaN, Infinity, 'private-value']) {
    assert.throws(() => validateResult(lookup, [...rows, { text: 'result', score }]), error => {
      assert.equal(error.code, 'INTERNAL')
      assert.equal(error.path, 'result[1].score')
      assert(!error.message.includes('private-value'))
      return true
    })
  }
})
