import assert from 'node:assert/strict'
import test from 'node:test'
import { createGateway } from '@uni/unigateway'
import * as entries from '@uni/operation-entries'
import * as mcp from '@uni/operation-entries/mcp'
import manifest from '../examples/manifest.json' with { type: 'json' }

const [read, write, submit] = manifest.operations
const allow = manifest.operations.map(op => op.id)
const input = { key: 'n' }
const request = (method, params = {}) => ({ jsonrpc: '2.0', id: '1', method, params })

function setup(t) {
  const gateway = createGateway({ approved: [manifest] })
  t.after(() => gateway.close())
  const userId = 'ada'
  const notes = new Map()
  const submissions = new Map()
  for (const op of manifest.operations) {
    gateway.grant({ id: op.id, userId, operationId: op.id, permissions: op.permissions })
  }
  gateway.register(manifest, (op, params, context) => {
    if (op.id === read.id) return notes.get(params.key) ?? 'empty'
    if (op.id === write.id) {
      notes.set(params.key, params.text)
      context.publish({ revision: 1 })
      return true
    }
    if (!submissions.has(params.operationId)) submissions.set(params.operationId, 'job-' + submissions.size)
    return { taskId: submissions.get(params.operationId) }
  })
  const options = entry => ({ manifests: [manifest], session: gateway.open({ entry, userId }), allow })
  return { gateway, submissions, options }
}

test('all three adapters produce equivalent read, write, task and invalid parameter outcomes', async t => {
  const { options, submissions, gateway } = setup(t)
  const commands = new Map()
  const vscode = entries.mountCommands({ ...options('vscode'), commands: {
    registerCommand(id, run) {
      assert(!commands.has(id))
      commands.set(id, run)
      return { dispose() { commands.delete(id) } }
    },
  } })
  const workflow = entries.workflowNodes(options('workflow'))
  const protocol = mcp.createMcpEntry(options('mcp'))
  const tools = await protocol.dispatcher.handleMessage(request('tools/list'))
  assert.deepEqual(tools.result.tools.map(tool => tool.name), allow)
  assert.deepEqual(tools.result.tools[0].inputSchema.required, ['key'])
  const call = async (id, args) => {
    const { result } = await protocol.dispatcher.handleMessage(request('tools/call', { name: id, arguments: args }))
    const data = JSON.parse(result.content[0].text)
    if (result.isError) throw Object.assign(Error('MCP'), data)
    return data
  }
  for (const invoke of [(id, p) => commands.get(id)(p), (id, p) => workflow.nodes.get(id).run(p), call]) {
    assert.equal(await invoke(write.id, { ...input, text: 'safe' }), true)
    assert.equal(await invoke(read.id, input), 'safe')
    assert.deepEqual(await invoke(submit.id, { ...input, operationId: 's1' }), { taskId: 'job-0' })
    await assert.rejects(invoke(read.id, { key: 1 }), { code: 'INVALID_PARAMS', path: 'params.key' })
    await assert.rejects(invoke(read.id, { ...input, provider: 'elsewhere' }), { code: 'INVALID_PARAMS' })
  }
  assert.equal(submissions.size, 1)
  gateway.revoke(read.id)
  for (const invoke of [commands.get(read.id), workflow.nodes.get(read.id).run, args => call(read.id, args)]) {
    await assert.rejects(invoke(input), { code: 'FORBIDDEN' })
  }
  for (const adapter of [vscode, workflow, protocol]) adapter.dispose()
  assert.equal(commands.size, 0)
})

test('UniMCP policy filters tools and also rejects guessed names after listing', async t => {
  const { options } = setup(t)
  const adapter = mcp.createMcpEntry({ ...options('mcp'), policy: { readOnly: true, deniedTools: [read.id] } })
  assert.deepEqual(adapter.operations, [])
  for (const id of allow) {
    await assert.rejects(adapter.invoke(id, input), { code: 'FORBIDDEN' })
    const { result } = await adapter.dispatcher.handleMessage(request('tools/call', { name: id, arguments: input }))
    assert.equal(result.isError, true)
    assert.equal(JSON.parse(result.content[0].text).code, 'FORBIDDEN')
  }
})

test('an entry cannot switch sessions or request a local manager, undeclared or unsupported operation', async t => {
  const { options } = setup(t)
  const admin = { ...read, id: 'admin', method: 'install', entries: ['vscode','workflow','mcp','local-admin'],
    permissions: ['local-admin'] }
  for (const entry of ['vscode', 'workflow', 'mcp']) {
    const adapter = entries.createEntry({ ...options(entry), entry, allow: [...allow, 'admin'], supported: [read.id,'admin'],
      manifests: [{ ...manifest, operations: [...manifest.operations, admin] }] })
    assert.deepEqual(adapter.operations.map(op => op.id), [read.id])
    await assert.rejects(adapter.invoke(write.id, input), { code: 'METHOD_NOT_FOUND' })
    await assert.rejects(adapter.invoke('admin', input), { code: 'FORBIDDEN' })
    await assert.rejects(adapter.invoke('unknown', {}), { code: 'FORBIDDEN' })
    await assert.rejects(adapter.invoke(read.id, input, { delegatedPermissions: ['write'] }), { code: 'INVALID_PARAMS' })
  }
  assert.throws(() => entries.workflowNodes(options('vscode')), { code: 'FORBIDDEN' })
})

test('a backend must match the declared version. Missing binding has an explicit capability diagnostic', async t => {
  const { options } = setup(t)
  const opts = options('workflow')
  const newer = { ...manifest, operations: [{ ...read, contractVersion: '2.0.0' }] }
  const entry = entries.workflowNodes({ ...opts, manifests: [newer] })
  await assert.rejects(entry.invoke(read.id, input), { code: 'CONFLICT', path: 'contractVersion' })
  const missing = entries.workflowNodes({ ...opts, session: undefined })
  await assert.rejects(missing.invoke(read.id, input), { code: 'NOT_FOUND', path: 'capability' })
})

test('replacement detaches handlers, revokes old adapters and leaves accepted jobs running', async t => {
  const { options, submissions } = setup(t)
  const opts = options('workflow')
  const seen = []
  const old = entries.workflowNodes(opts)
  old.observe(write.id, () => seen.push('old'))
  const pending = old.invoke(submit.id, { ...input, operationId: 's1' })
  old.dispose()
  old.dispose()
  const next = entries.workflowNodes(opts)
  next.observe(write.id, () => seen.push('new'))
  await next.invoke(write.id, { ...input, text: 'next' })
  assert.deepEqual(seen, ['new'])
  assert.deepEqual(await pending, { taskId: 'job-0' })
  assert.equal(submissions.size, 1)
  await assert.rejects(old.invoke(read.id, input), { code: 'FORBIDDEN' })
  next.dispose()
})

test('registration failure releases earlier commands without touching unrelated registrations', t => {
  const { options } = setup(t)
  const active = new Set(['unrelated'])
  assert.throws(() => entries.mountCommands({ ...options('vscode'), commands: {
    registerCommand(id) {
      if (id === write.id) throw Error('occupied')
      active.add(id)
      return { dispose: () => active.delete(id) }
    },
  } }), /occupied/)
  assert.deepEqual([...active], ['unrelated'])
})
