import test from 'node:test'
import assert from 'node:assert/strict'
import * as contracts from '@uni/platform-contracts'
import { packages, runtime, lookup, plugin, kernel } from './fixtures.mjs'

const { validateManifest, validatePackages } = contracts

test('plans all five kinds in dependency order without mutating the original JSON', () => {
  const input = structuredClone(packages)
  const plan = validatePackages(input, { platform: 'linux-x64' })
  const ids = plan.map(pkg => pkg.id)
  assert.equal(ids.length, 5)
  assert(ids.indexOf('example.assets') < ids.indexOf('example.view'))
  assert(ids.indexOf('unidataengine') < ids.indexOf('example.search'))
  assert.deepEqual(input, packages)
  const validated = plan.find(pkg => pkg.id === 'example.search')
  input[1].operations[0].permissions.length = 0
  assert.deepEqual(validated.operations[0].permissions, ['read'])
  assert.throws(() => validated.operations[0].entries.push('local-admin'), TypeError)
})

for (const [reason, change, path] of [
  ['unsupported manifest protocol', {schemaVersion: 2}, 'schemaVersion'],
  ['legacy host identity', {host: 'uniengine'}, 'host'],
  ['empty platform list', {platforms: []}, 'platforms'],
  ['unknown kind', {kind: 'exe'}, 'kind'],
  ['invalid ID', {id: '../plugin'}, 'id'],
  ['invalid package version', {version: '1.x'}, 'version'],
  ['unknown dependency operator', {dependencies: {a: '>=1.0.0'}}, 'dependencies.a'],
  ['extra field', {admin: true}, 'admin'],
]) {
  test('rejects ' + reason, () => {
    assert.throws(() => validateManifest({ ...plugin, ...change }), { code: 'INVALID_PARAMS', path })
  })
}

for (const [reason, change, path] of [
  ['unknown permission', {permissions: ['shell']}, 'permissions[0]'],
  ['empty permission list', {permissions: []}, 'permissions'],
  ['duplicate permission', {permissions: ['read', 'read']}, 'permissions[1]'],
  ['unknown entry', {entries: ['web']}, 'entries[0]'],
  ['forged provider', {provider: 'other'}, 'provider'],
  ['missing mode', {mode: undefined}, 'mode'],
  ['invalid semver', {contractVersion: '01.0.0'}, 'contractVersion'],
  ['non-object operation input', {input: {type: 'number'}}, 'input.type'],
  ['unknown result type', {output: {type: 'function'}}, 'output.type'],
  ['unsupported schema constraint', {output: {type: 'number', minimum: 5}}, 'output.minimum'],
  ['undeclared required field', {input: {type: 'object', properties: {}, required: ['x']}}, 'input.required[0]'],
  ['missing array element type', {output: {type: 'array'}}, 'output.items'],
]) {
  test('locates ' + reason + ' before registration', () => {
    const op = { ...lookup, ...change }
    assert.throws(() => validateManifest({ ...plugin, operations: [op] }), {
      code: 'INVALID_PARAMS', path: 'operations[0].' + path,
    })
  })
}

test('rejects inherited fields, getters, sparse lists and cyclic definitions without executing code', () => {
  let invoked = false
  const getter = { ...plugin, get host() { invoked = true; return 'unidataengine' } }
  const recursive = { type: 'array' }
  recursive.items = recursive
  for (const raw of [Object.create(plugin), getter, { ...plugin, operations: Array(1) },
    { ...plugin, operations: [{ ...lookup, output: recursive }] }]) {
    assert.throws(() => validateManifest(raw), { code: 'INVALID_PARAMS' })
  }
  assert.equal(invoked, false)
})

test('rejects duplicate definitions within one package before mounting', () => {
  assert.throws(() => validateManifest({ ...plugin, operations: [lookup, lookup] }),
    { code: 'CONFLICT', path: 'operations[1].id' })
})

const other = { ...kernel, operations: [{ ...lookup, provider: kernel.id, id: 'other.local.v1' }] }
for (const [reason, values, path] of [
  ['duplicate package', [runtime, runtime], 'packages[1].id'],
  ['duplicate provider', [runtime, plugin, other], 'packages[2].operations[0].provider'],
  ['reused operation ID', [runtime, plugin, { ...kernel, operations: [
    { ...kernel.operations[0], id: lookup.id },
  ] }], 'packages[2].operations[0].id'],
  ['missing dependency', [plugin], 'packages[0].dependencies.unidataengine'],
  ['cyclic dependency', [plugin, { ...runtime, dependencies: { 'example.search': '1.2.3' } }],
    'packages[1].dependencies.example.search'],
  ['dependency conflict', [plugin, runtime, { ...runtime, id: 'example.legacy' }], 'packages[0].conflicts[0]'],
  ['incompatible major', [plugin, { ...runtime, version: '2.0.0' }], 'packages[0].dependencies.unidataengine'],
  ['too old', [plugin, { ...runtime, version: '0.9.9' }], 'packages[0].dependencies.unidataengine'],
  ['incompatible platform', [{ ...kernel, platforms: ['android'] }], 'packages[0].platforms'],
]) {
  test('locates ' + reason + ' before activating any package', () => {
    assert.throws(() => validatePackages(values, { platform: 'linux-x64' }), { code: 'CONFLICT', path })
  })
}

test('exact, caret and pre-1.0 dependency constraints use numeric components', () => {
  for (const [range, actual, allowed] of [
    ['1.0.0', '1.0.1', false], ['^1.2.0', '1.10.0', true], ['^1.10.0', '1.2.0', false],
    ['^0.2.1', '0.2.9', true], ['^0.2.1', '0.3.0', false], ['^0.0.1', '0.0.2', false],
  ]) {
    const plan = () => validatePackages([
      { ...runtime, version: actual }, { ...plugin, dependencies: { unidataengine: range } },
    ])
    if (allowed) assert.doesNotThrow(plan)
    else assert.throws(plan, { code: 'CONFLICT', path: 'packages[1].dependencies.unidataengine' })
  }
})

test('a deep dependency chain cannot bypass cycle diagnostics by exhausting the JS stack', () => {
  const chain = Array.from({ length: 5000 }, (_, i) => ({
    ...runtime, id: 'p' + i, dependencies: { ['p' + ((i + 1) % 5000)]: '1.2.3' },
  }))
  assert.throws(() => validatePackages(chain), { code: 'CONFLICT', path: 'packages[4999].dependencies.p0' })
})
