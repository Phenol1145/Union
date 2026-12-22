import assert from 'node:assert/strict'
import test from 'node:test'
import { GrantStore, validateManifest, validateResult } from '@uni/platform-contracts'
import { runtime, workflowWrite } from './fixtures.mjs'

const { operations } = validateManifest({
  ...runtime, id: 'example.manager', kind: 'plugin', operations: [workflowWrite],
})
const user = { userId: 'alice', entry: 'workflow', workspaceId: 'project', taskId: 'job-8' }
const scope = {
  projectId: 'proj_' + '0'.repeat(26), projectKey: 'FLOW', flowId: 'synthetic-flow',
  inputVersion: 'a'.repeat(64), targetVersion: 'b'.repeat(64),
  operationId: 'ad31d1cb-1fd0-4270-8997-ab6e86a6b755',
}
const request = {
  id: 'rpc-9', ns: 'manager', method: 'workflowIssueCreate', params: { ...scope, title: 'Review' },
}

test('a legacy write preserves the business replay ID across retries and distinct request IDs', () => {
  const store = new GrantStore()
  const grant = { id: 'gate', operationId: 'manager.issueCreate.v1', userId: 'alice' }
  store.grant({ ...grant, permissions: ['read'] })
  assert.throws(() => store.prepare(operations, request, user), { code: 'FORBIDDEN' })
  store.revoke('gate')
  store.grant({ ...grant, permissions: ['write'] })
  for (const [id, replayed] of [['rpc-9', false], ['rpc-10', true]]) {
    const call = store.prepare(operations, { ...request, id }, user)
    assert.equal(call.requestId, id)
    assert.equal(call.operation.id, 'manager.issueCreate.v1')
    assert.equal(call.taskId, 'job-8')
    assert.deepEqual(call.params, { ...scope, title: 'Review' })
    assert.equal(call.traceId, undefined)
    const result = { ...scope, replayed, status: 'committed', issueId: 'issue-1', identifier: 'FLOW-1' }
    assert.deepEqual(validateResult(call.operation, result), result)
  }
})

test('a JSON error retains the fields required by the legacy /rpc client, even under HTTP 200', () => {
  const store = new GrantStore()
  assert.throws(() => store.prepare(operations, request, user), error => {
    const { id, ns, method } = request
    const body = JSON.parse(JSON.stringify({ id, ns, method, ok: false, error, durationMs: 0 }))
    assert.deepEqual(body.error, {
      code: 'FORBIDDEN', message: error.message, details: { path: 'permissions' },
    })
    return true
  })
})
