import test from 'node:test'
import assert from 'node:assert/strict'
import * as contracts from '@uni/platform-contracts'
import { lookup, fetchPage, packages } from './fixtures.mjs'

const { GrantStore, operationsFor, validatePackages } = contracts
const ops = validatePackages(packages).flatMap(pkg => pkg.operations)
const grant = { id: 'grant-1', operationId: lookup.id, userId: 'alice', permissions: ['read'] }
const caller = { entry: 'vscode', userId: 'alice', workspaceId: 'project', taskId: 'job-1' }
const denied = { code: 'FORBIDDEN' }

test('declaring visibility grants no execution rights in any adapter', () => {
  const store = new GrantStore()
  for (const entry of ['vscode', 'workflow', 'mcp']) {
    assert(operationsFor(ops, entry).some(op => op.id === lookup.id))
    assert.throws(() => store.authorize(lookup, { ...caller, entry }), denied)
  }
  assert.throws(() => store.authorize(lookup, { entry: 'workflow' }), { code: 'UNAUTHORIZED', path: 'userId' })
})

test('user grant covers multiple workspaces but never another user, operation or hidden entry', () => {
  const store = new GrantStore()
  store.grant(grant)
  for (const workspaceId of ['one', 'two']) {
    assert.doesNotThrow(() => store.authorize(lookup, { ...caller, workspaceId }))
  }
  assert.throws(() => store.authorize(lookup, { ...caller, userId: 'bob' }), denied)
  assert.throws(() => store.authorize({ ...lookup, id: 'different' }, caller), denied)
  assert.throws(() => store.authorize({ ...lookup, entries: ['mcp'] }, caller), denied)
})

test('workspace and task grants must match each scoped field and revocation applies immediately', () => {
  const store = new GrantStore()
  store.grant({ ...grant, workspaceId: 'project', taskId: 'job-1' })
  store.authorize(lookup, caller)
  assert.throws(() => store.authorize(lookup, { ...caller, workspaceId: 'other' }), denied)
  assert.throws(() => store.authorize(lookup, { ...caller, taskId: 'other' }), denied)
  assert.throws(() => store.authorize(lookup, { entry: 'mcp', userId: 'alice' }), denied)
  assert.equal(store.revoke('grant-1'), true)
  assert.equal(store.revoke('grant-1'), false)
  assert.throws(() => store.authorize(lookup, caller), denied)
  store.grant({ ...grant, workspaceId: 'project' })
  store.authorize(lookup, { ...caller, taskId: 'other' })
  assert.throws(() => store.authorize(lookup, { ...caller, workspaceId: 'other' }), denied)
})

test('workspace permissions cannot be borrowed from unrelated grants to satisfy a task', () => {
  const store = new GrantStore()
  store.grant({ ...grant, operationId: fetchPage.id, permissions: ['network'] })
  const execute = { ...grant, operationId: fetchPage.id, id: 'runner', permissions: ['execute'] }
  store.grant({ ...execute, workspaceId: 'other' })
  assert.throws(() => store.authorize(fetchPage, caller), denied)
  store.revoke('runner')
  store.grant({ ...execute, workspaceId: 'project' })
  store.authorize(fetchPage, caller)
  store.revoke('grant-1')
  assert.throws(() => store.authorize(fetchPage, caller), denied)
})

test('a delegate can neither enlarge the caller’s grant nor invoke outside a narrowed scope', () => {
  const store = new GrantStore()
  store.grant(grant)
  store.authorize(lookup, { ...caller, delegatedPermissions: ['read'] })
  for (const delegatedPermissions of [[], ['write'], ['read', 'write'], ['read', 'local-admin']]) {
    assert.throws(() => store.authorize(lookup, { ...caller, delegatedPermissions }), denied)
  }
  store.revoke(grant.id)
  assert.throws(() => store.authorize(lookup, { ...caller, delegatedPermissions: ['read'] }), denied)
})

test('local management requires a local, non-delegated management entry even with an explicit grant', () => {
  const op = { ...lookup, id: 'gateway.install', permissions: ['local-admin'],
    entries: ['vscode', 'mcp', 'workflow', 'local-admin'] }
  const store = new GrantStore()
  const admin = { ...caller, entry: 'local-admin', local: true }
  assert.throws(() => store.authorize(op, admin), denied)
  store.grant({ ...grant, operationId: op.id, permissions: ['local-admin'] })
  store.authorize(op, admin)
  for (const entry of ['vscode', 'mcp', 'workflow']) {
    assert.deepEqual(operationsFor([op], entry), [])
    assert.throws(() => store.authorize(op, { ...admin, entry }), denied)
  }
  assert.throws(() => store.authorize(op, { ...admin, local: false }), denied)
  assert.throws(() => store.authorize(op, { ...admin, delegatedPermissions: ['local-admin'] }), denied)
})

test('grant snapshots reject unknown permissions, duplicate IDs, implicit scope widening and prototypes', () => {
  const store = new GrantStore()
  const raw = structuredClone(grant)
  store.grant(raw)
  raw.permissions.push('write')
  assert.throws(() => store.authorize({ ...lookup, permissions: ['write'] }, caller), denied)
  assert.throws(() => store.grant({ ...grant, userId: 'bob' }), { code: 'CONFLICT', path: 'grant.id' })
  store.authorize(lookup, caller)
  for (const bad of [
    Object.create(grant), { ...grant, permissions: ['root'] }, { ...grant, userId: '' },
    { ...grant, taskId: 'job-1' }, { ...grant, workspaceId: '' }, { ...grant, workspace: 'typo' },
  ]) assert.throws(() => store.grant(bad), { code: 'INVALID_PARAMS' })
  assert.throws(() => store.authorize(lookup, Object.create(caller)), { code: 'INVALID_PARAMS' })
  assert.throws(() => store.authorize({ ...lookup, permissions: [] }, caller), { code: 'INVALID_PARAMS' })
})

test('preparing a call keeps request, operation, submission, task and trace independent of auth data', () => {
  const store = new GrantStore()
  const request = {
    id: 'rpc-9', ns: 'search', method: 'local', params: { q: 'hello' }, auth: { token: 'secret' },
    idempotencyKey: 'submission-2', traceId: 'span-5',
  }
  assert.throws(() => store.prepare(ops, request, caller), denied)
  store.grant(grant)
  for (const entry of ['mcp', 'workflow', 'vscode']) {
    const call = store.prepare(ops, request, { ...caller, entry })
    assert.equal(call.operation.id, 'search.local.v1')
    assert.equal(call.requestId, 'rpc-9')
    assert.equal(call.idempotencyKey, 'submission-2')
    assert.equal(call.taskId, 'job-1')
    assert.equal(call.traceId, 'span-5')
    assert.deepEqual(call.params, { q: 'hello' })
    assert(!JSON.stringify(call).includes('secret'))
  }
  assert.throws(() => store.prepare(ops, { ...request, params: { q: null } }, caller),
    { code: 'INVALID_PARAMS', path: 'params.q' })
  assert.throws(() => store.prepare(ops, { ...request, userId: 'alice' }, caller),
    { code: 'INVALID_PARAMS', path: 'userId' })
})

test('a local-admin entry cannot be authorized with a read-only operation and grant', () => {
  const store = new GrantStore()
  store.grant(grant)
  const operation = { ...lookup, entries: ['local-admin'] }
  assert.throws(() => store.authorize(operation, { ...caller, entry: 'local-admin', local: true }), denied)
})
