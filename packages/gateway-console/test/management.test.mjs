import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as consoleAPI from '@uni/gateway-console'
import { createGateway, serveGateway } from '@uni/unigateway'
import { data, flow, deployment, environment } from './fixture.mjs'

const caller = { userId: 'alice', workspaceId: 'lab', entry: 'workflow' }
const grant = { id: 'read', operationId: 'edit.v1', permissions: ['read'], userId: 'alice', workspaceId: 'lab' }
const invoke = (session, method = 'edit') => session.call({ ns: 'demo', method, params: {} })

test('fresh offline console confirms installation, scopes grants and independently manages both engines', async t => {
  const { stateDir, config, bytes } = environment(t)
  delete config.offline
  const app = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => app.close())
  const run = app.execute
  assert.deepEqual((await run('status')).engines.map(e => e.status), ['not-installed', 'not-installed'])
  await assert.rejects(run('start', [data]), { code: 'NOT_INSTALLED' })
  await run('import', [], bytes)
  const plan = await run('plan', ['install', data + '@1.0.0'])
  assert.equal(plan.changes[0].to, '1.0.0')
  assert(plan.permissions.includes('read'))
  assert(plan.bytes > 0)
  await assert.rejects(run('apply', ['other']), { code: 'CONFIRMATION_REQUIRED' })
  assert.equal((await run('status')).installed.length, 0)
  await run('apply', [plan.id])
  const session = app.gateway.open(caller)
  await assert.rejects(invoke(session), { code: 'FORBIDDEN' })
  await run('grant', [grant])
  assert.equal(await invoke(session), '1.0.0')
  assert(existsSync(join(stateDir, 'data', data)))
  assert.equal((await run('status')).engines[1].status, 'not-installed')
  const installFlow = await run('plan', ['install', flow])
  await run('apply', [installFlow.id])
  await run('stop', [flow])
  assert.equal(await invoke(session), '1.0.0')
  await run('start', [flow])
  const update = await run('plan', ['update', data])
  await run('apply', [update.id])
  assert.equal(await invoke(session), '2.0.0')
  const rollback = await run('plan', ['rollback', data])
  await run('apply', [rollback.id])
  assert.equal(await invoke(session), '1.0.0')
  await run('revoke', ['read'])
  await assert.rejects(invoke(session), { code: 'FORBIDDEN' })
  const remove = await run('plan', ['remove', data, flow])
  await run('apply', [remove.id])
  assert.equal((await run('status')).installed.length, 0)
  assert.equal((await run('status')).routes.length, 0)
  assert(existsSync(join(stateDir, 'data', data)))
  assert.doesNotMatch(JSON.stringify(await run('logs')), /alice|credential|lab|\/tmp\//)
})

test('startup rejects modified installed code, reports a failure and permits a signed repair', async t => {
  const { stateDir, config } = environment(t)
  const app = await consoleAPI.createManagement({ stateDir, config })
  const next = await app.execute('plan', ['install', data])
  await app.execute('apply', [next.id])
  const file = join(app.manager.list()[0].directory, 'bin/entry.mjs')
  await app.close()
  writeFileSync(file, 'throw Error("must not load")')
  const fresh = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => fresh.close())
  const initial = await fresh.execute('status')
  assert.equal(initial.engines[0].lastError, 'DIGEST_MISMATCH')
  assert.equal(initial.engines[0].alive, false)
  const repair = await fresh.execute('plan', ['repair', data])
  await fresh.execute('apply', [repair.id])
  assert.equal((await fresh.execute('status')).engines[0].status, 'ready')
})

test('configured remote execution is bound to the caller and disconnect never stops local editing', async t => {
  const { stateDir, config } = environment(t)
  const { approved } = deployment(flow)
  const remote = createGateway({ approved })
  const runGrant = { ...grant, operationId: 'run.v1', id: 'run' }
  remote.grant(runGrant)
  remote.register(approved[0], () => 'remote')
  const server = await serveGateway({ gateway: remote, port: 0 })
  t.after(async () => { await server.close(); remote.close() })
  const { token } = server.connect(caller)
  config.remote = [{ id: 'lab-host', url: server.url, token, caller, approved }]
  const app = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => app.close())
  const run = app.execute
  await run('apply', [(await run('plan', ['install', data])).id])
  await run('connect', ['lab-host'])
  for (const item of [grant, runGrant, { ...runGrant, id: 'other', userId: 'eve' }]) await run('grant', [item])
  const session = app.gateway.open(caller)
  assert.equal(await invoke(session, 'run'), 'remote')
  await assert.rejects(invoke(app.gateway.open({ ...caller, userId: 'eve' }), 'run'), { code: 'FORBIDDEN' })
  await run('disconnect', ['lab-host'])
  await assert.rejects(invoke(session, 'run'), { code: 'METHOD_NOT_FOUND' })
  assert.equal(await invoke(session), '2.0.0')
  assert(!JSON.stringify(await run('status')).includes(token))
})

test('an unavailable distribution bundle does not disable already verified local engines', async t => {
  const { stateDir, config } = environment(t)
  const app = await consoleAPI.createManagement({ stateDir, config })
  const plan = await app.execute('plan', ['install', data])
  await app.execute('apply', [plan.id])
  await app.close()
  writeFileSync(config.offline, 'not a catalog')
  const restored = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => restored.close())
  const status = await restored.execute('status')
  assert.equal(status.engines[0].status, 'ready')
  assert.equal(status.catalog.length, 0)
  assert.equal(status.catalogError, 'INVALID_RELEASE')
})

test('uninstall revokes the old operation before another provider can use its grant', async t => {
  const { stateDir, config } = environment(t)
  const app = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => app.close())
  const { execute } = app
  const apply = async mode => execute('apply', [(await execute('plan', [mode, data])).id])
  await apply('install')
  await execute('grant', [grant])
  await apply('remove')
  assert.equal((await execute('status')).grants.length, 0)
  await apply('install')
  await assert.rejects(invoke(app.gateway.open(caller)), { code: 'FORBIDDEN' })
})

test('the console cannot turn a delegated data route into a public workflow operation', async t => {
  const { stateDir, config } = environment(t)
  config.delegatedOnly = ['edit.v1']
  const app = await consoleAPI.createManagement({ stateDir, config })
  t.after(() => app.close())
  const plan = await app.execute('plan', ['install', data])
  await app.execute('apply', [plan.id])
  await app.execute('grant', [grant])
  await assert.rejects(invoke(app.gateway.open(caller)), { code: 'FORBIDDEN' })
})
