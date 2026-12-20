import assert from 'node:assert/strict'
import test from 'node:test'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile } from '../../packages/unimap-engine/dist/index.js'
import { createRoundtrip, deliverTwice, nodeGrant, selectNode } from './typed-roundtrip.mjs'
import { openForms } from './forms-core.mjs'
import { startFixture, sourceFixture } from './typed-roundtrip.fixture.mjs'

function external(text = '007', data = {}) {
  const root = createMindMapNode({ id: 'private', text: 'NEIGHBOR_SENTINEL', children: [
    createMindMapNode({ id: 'chosen', text, data }),
  ] })
  return serializeUmFile(createMindMapDocument({ root }), { format: 'json' })
}

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'typed-roundtrip-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

async function setup(t, options = {}) {
  const directory = workspace(t)
  const server = await startFixture(directory)
  t.after(() => server.close())
  const scope = { generation: 1, currentGeneration: () => 1, grants: [] }
  const host = {
    ...server.config, scope,
    authorize: (_action, target) =>
      ['projectId', 'projectKey', 'flowId'].every(key => target[key] === server.config[key]),
    ...options,
  }
  const workflow = createRoundtrip(host)
  const preview = (raw, operationId, nodeId = 'chosen') => {
    scope.grants.push(nodeGrant(raw, nodeId))
    return workflow.preview({ format: 'um', raw, nodeId, operationId })
  }
  return { directory, server, scope, host, workflow, preview }
}

test('检索授权单元格 → 冻结选区 → 独立 .um，断开原集合后可再选择', async t => {
  const directory = workspace(t)
  const source = sourceFixture(directory)
  const file = join(directory, 'one.um')
  try {
    const [choice] = source.search('007')
    const { raw, snapshot } = await source.ingest(choice, async (body, run) => {
      assert.deepEqual(Object.keys(body), ['job'])
      return run(body)
    })
    assert.ok(Object.isFrozen(snapshot.content))
    assert.deepEqual(snapshot.origin.selection, { kind: 'cells', rows: ['r1'], columns: ['k1'] })
    assert.doesNotMatch(raw, /SENTINEL|sqlite|sample-table|pointerRef/)
    writeFileSync(file, raw)
    await assert.rejects(source.ingest({ ...choice, selection: { ...choice.selection, columns: ['k3'] } }),
      { code: 'ACCESS_DENIED' })
  } finally { source.close() }
  const raw = readFileSync(file, 'utf8')
  const { id, text } = parseUmFile(raw).document.root
  assert.equal(text, '007')
  const { workflow, preview } = await setup(t)
  const plan = await preview(raw, randomUUID(), id)
  assert.equal(plan.diff.title, '007')
  assert.equal((await deliverTwice(workflow.confirm(plan))).newRecords, 1)
})

test('外来 .um 仅选择节点正文，预览、篡改、取消均不写库', async t => {
  const { server, scope, workflow, preview } = await setup(t)
  const raw = external('007', { pointerRef: { pointerId: 'original:SENTINEL', projection: 'card' } })
  const choice = { format: 'um', raw, nodeId: 'chosen' }
  assert.throws(() => selectNode(choice, scope), { code: 'ACCESS_DENIED' })
  const plan = await preview(raw, randomUUID())
  assert.deepEqual(plan.diff, { intent: 'insert', title: '007' })
  assert.equal(plan.projectId, server.config.projectId)
  assert.match(plan.targetVersion, /^[a-f0-9]{64}$/)
  assert.match(plan.inputVersion, /^[a-f0-9]{64}$/)
  assert.ok(plan.losses.length && plan.losses.every(loss => loss.field && loss.reason && loss.replacement))
  assert.doesNotMatch(JSON.stringify(plan), /SENTINEL|original/)
  const { origin } = selectNode(choice, scope)
  assert.ok(origin.artifactDigest && !('target' in origin))
  assert.deepEqual(origin.selection, { kind: 'cells', rows: ['chosen'], columns: ['text'] })
  assert.throws(() => workflow.confirm({ ...plan, diff: { title: 'forged' } }), { code: 'ACCESS_DENIED' })
  workflow.cancel(plan)
  assert.throws(() => workflow.confirm(plan), { code: 'ACCESS_DENIED' })
  assert.deepEqual(server.counts(), { issues: 0, receipts: 0 })
})

test('确认后只交给编排器任务号，重复投递和重启后对账读回同一条记录', async t => {
  const jobs = []
  const { server, directory, workflow, preview } = await setup(t, {
    async dispatch(body, run) {
      jobs.push(body)
      assert.deepEqual(Object.keys(body), ['job'])
      await assert.rejects(run({ ...body, title: 'forged' }), { code: 'ACCESS_DENIED' })
      await assert.rejects(run({ job: randomUUID() }), { code: 'ACCESS_DENIED' })
      const result = await run(body)
      assert.deepEqual(result, { job: body.job, done: true })
      return result
    },
  })
  const plan = await preview(external(), randomUUID())
  const sameOperation = workflow.confirm(plan)
  const report = await deliverTwice(sameOperation)
  assert.equal(report.newRecords, 1)
  assert.equal(jobs.length, 2)
  assert.doesNotMatch(JSON.stringify(jobs), /SENTINEL|title|Bearer/)
  assert.deepEqual(server.counts(), { issues: 1, receipts: 1 })
  await server.close()
  const child = fork(new URL('./typed-roundtrip.fixture.mjs', import.meta.url), [directory, plan.operationId], {
    execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 15000,
  })
  let result
  child.once('message', receipt => { result = receipt })
  assert.equal((await once(child, 'exit'))[0], 0)
  assert.deepEqual(result, report.receipt)
  assert.equal(result.title, '007')
  assert.equal(result.inputVersion, plan.inputVersion)
  assert.equal(result.targetVersion, plan.targetVersion)
})

test('复用操作号配其他载荷、并发目标变化、撤权均拒绝', async t => {
  const { server, workflow, preview, scope } = await setup(t)
  const op = randomUUID()
  const first = workflow.confirm(await preview(external(), op))
  const altered = workflow.confirm(await preview(external('altered'), op))
  const race = workflow.confirm(await preview(external('racing'), randomUUID()))
  await first.deliver()
  await assert.rejects(altered.deliver(), { code: 'OPERATION_CONFLICT' })
  await assert.rejects(race.deliver(), { code: 'STALE_TARGET' })
  assert.equal((await workflow.reconcile(race.operationId)).status, 'stale')
  const latest = workflow.confirm(await preview(external('revoked'), randomUUID()))
  scope.currentGeneration = () => 2
  await assert.rejects(latest.deliver(), { code: 'ACCESS_DENIED' })
  assert.deepEqual(server.counts(), { issues: 1, receipts: 2 })
})

test('同一确认经 HTTP 并发投递只写一次，删除后只返回未知状态，不补建任务', async t => {
  const { server, workflow, preview } = await setup(t)
  const { manager, kernels: { db } } = server.gateway.services
  const op = workflow.confirm(await preview(external('PRIVATE_TITLE_SENTINEL'), randomUUID()))
  const results = await Promise.all(Array.from({ length: 3 }, () => op.deliver()))
  assert.equal(results.filter(row => !row.replayed).length, 1)
  for (const row of results) assert.deepEqual(row.receipt, results[0].receipt)
  assert.deepEqual(server.counts(), { issues: 1, receipts: 1 })
  assert.equal(manager.getProject(op.projectId).issueSeqCounter, 1)
  const { identifier } = results[0].receipt
  manager.deleteIssue(identifier)
  assert.deepEqual(await workflow.reconcile(op.operationId), { operationId: op.operationId, status: 'unknown' })
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  assert.deepEqual(server.counts(), { issues: 0, receipts: 1 })
  assert.equal(manager.getProject(op.projectId).issueSeqCounter, 1)
  const entries = db.sqlQuery('SELECT * FROM manager_workflow_audit ORDER BY rowid')
  assert.deepEqual(entries.map(row => row.outcome), ['committed', 'replayed', 'replayed', 'unknown'])
  assert.ok(entries.every(row => row.operation_id === op.operationId && row.flow_id === op.flowId &&
    row.project_id === op.projectId && row.project_key === op.projectKey))
  const logs = JSON.stringify([entries, server.gateway.getAuditLog(), db.sqlQuery('SELECT * FROM manager_workflow_operations')])
  assert.doesNotMatch(logs, /SENTINEL/)
  assert.equal(logs.includes(server.config.gatewayToken), false)
})

test('不导出只读选区，不解析未声明格式、错误节点、歧义或非文本载荷', async t => {
  const source = sourceFixture(workspace(t), () => false)
  try {
    await assert.rejects(source.ingest(source.search('007')[0]), { code: 'ACCESS_DENIED' })
  } finally { source.close() }
  const original = external()
  const duplicate = JSON.parse(original)
  duplicate.document.root.id = 'chosen'
  const choice = (raw, format = 'um', nodeId = 'chosen') => selectNode({ format, raw, nodeId }, {
    generation: 1, currentGeneration: () => 1, grants: [nodeGrant(raw, nodeId)],
  })
  for (const format of ['html', 'pdf', 'svg', 'docx', 'unknown']) {
    assert.throws(() => choice(original, format), { code: 'UNSUPPORTED_FORMAT' })
  }
  for (const raw of ['{}', '<html>', JSON.stringify(duplicate), external('007', { valueType: 'integer' })]) {
    assert.throws(() => choice(raw), { code: 'SOURCE_MISMATCH' })
  }
  assert.throws(() => choice(original, 'um', 'missing'), { code: 'SOURCE_MISMATCH' })
  assert.throws(() => selectNode({ format: 'um', raw: external('changed'), nodeId: 'chosen' }, {
    generation: 1, currentGeneration: () => 1, grants: [nodeGrant(original, 'chosen')],
  }), { code: 'ACCESS_DENIED' })
})

test('绑定网关、项目和授权角色，拒绝替换目标、附加参数与无效标题', async t => {
  const { server, host, workflow, preview } = await setup(t)
  const raw = external()
  const input = { raw, format: 'um', nodeId: 'chosen', operationId: randomUUID() }
  for (const gatewayUrl of ['auto', 'http://example.org', host.gatewayUrl + '/rpc', host.gatewayUrl + '?token=x']) {
    assert.throws(() => createRoundtrip({ ...host, gatewayUrl }))
  }
  await assert.rejects(workflow.preview({ ...input, projectKey: 'OTHER' }), { code: 'INVALID_INPUT' })
  await assert.rejects(preview(raw, ''), { code: 'INVALID_OPERATION' })
  await assert.rejects(preview(external(' \n '), randomUUID()), { code: 'INVALID_TITLE' })
  const readOnly = createRoundtrip({ ...host, authorize: action => action === 'read' })
  await assert.rejects(readOnly.preview(input), { code: 'ACCESS_DENIED' })
  await assert.rejects(readOnly.reconcile(input.operationId), { code: 'ACCESS_DENIED' })
  const writeOnly = createRoundtrip({ ...host, authorize: action => action === 'create' })
  await assert.rejects(writeOnly.preview(input), { code: 'ACCESS_DENIED' })
  assert.equal((await workflow.reconcile(input.operationId)).status, 'not_found')
  for (const changes of [{ projectKey: 'OTHER' }, { flowId: 'other-flow' }]) {
    await assert.rejects(createRoundtrip({ ...host, ...changes }).preview(input), { code: 'ACCESS_DENIED' })
  }
  // A misconfigured host grant cannot make a mismatched ID/key pair resolve at the gateway.
  const mismatch = createRoundtrip({ ...host, projectKey: 'OTHER', authorize: () => true })
  await assert.rejects(mismatch.preview(input), { code: 'STALE_TARGET' })
  await assert.rejects(createRoundtrip({ ...host, gatewayToken: randomUUID() }).preview(input), { code: 'GATEWAY_FAILURE' })
  assert.deepEqual(server.counts(), { issues: 0, receipts: 0 })
})

test('HTTP 200 业务失败、错配回执和缺失的读回记录都不能报告完成', async t => {
  const { server, workflow, preview } = await setup(t)
  let fault = 'workflowIssueCreate'
  server.gateway.use(async (ctx, next) => {
    await next()
    if (ctx.request.method !== fault) return
    if (fault === 'workflowIssueCreate') throw Error('PRIVATE_SENTINEL')
    if (fault === 'workflowStatus') ctx.result.inputVersion = '0'.repeat(64)
    if (fault === 'issueGet') ctx.result = null
  })
  const op = workflow.confirm(await preview(external(), randomUUID()))
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  assert.ok(server.gateway.getAuditLog().some(e => e.method === fault && !e.ok))
  assert.equal((await workflow.reconcile(op.operationId)).status, 'committed')
  fault = 'workflowStatus'
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  fault = 'issueGet'
  await assert.rejects(op.deliver(), { code: 'INVALID_RESULT' })
  fault = ''
  assert.equal((await deliverTwice(op)).newRecords, 0)
  assert.deepEqual(server.counts(), { issues: 1, receipts: 1 })
  // Neither the thrown private message nor the neighbouring node text may reach the audit trail.
  const audit = server.gateway.getAuditLog()
  assert.ok(audit.length > 0)
  assert.doesNotMatch(JSON.stringify(audit), /SENTINEL/)
})

test('伪造完成消息、过期任务和丢失回复后都要核对真实回执', async t => {
  let late, attempts = 0
  const { workflow, server, preview, scope } = await setup(t, {
    async dispatch(body, run) {
      late = () => run(body)
      if (++attempts === 1) return { ...body, done: true }
      const [ack] = await Promise.all([run(body), run(body)])
      if (attempts === 2) throw Error('Lost acknowledgement')
      scope.currentGeneration = () => 2
      return ack
    },
  })
  const op = workflow.confirm(await preview(external(), randomUUID()))
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  await assert.rejects(late(), { code: 'ACCESS_DENIED' })
  assert.deepEqual(server.counts(), { issues: 0, receipts: 0 })
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  assert.equal((await workflow.reconcile(op.operationId)).status, 'committed')
  await assert.rejects(op.deliver(), { code: 'ACCESS_DENIED' })
  assert.deepEqual(server.counts(), { issues: 1, receipts: 1 })
})

test('两次不同操作争用同一目标版本，最多写入一条', async t => {
  const { server, workflow, preview } = await setup(t)
  const [a, b] = await Promise.all(['one', 'two'].map(title => preview(external(title), randomUUID())))
  assert.equal(a.targetVersion, b.targetVersion)
  const results = await Promise.allSettled([a, b].map(plan => workflow.confirm(plan).deliver()))
  assert.deepEqual(results.map(r => r.reason?.code ?? r.value.receipt.status).sort(), ['STALE_TARGET', 'committed'])
  assert.deepEqual(server.counts(), { issues: 1, receipts: 2 })
})

test('显式直连 #11 时检查已注册的协议，缺失写入方法时禁止改走普通新建', async t => {
  const { server, host, scope } = await setup(t)
  const { gatewayUrl, ...direct } = host
  const workflow = createRoundtrip({ ...direct, gateway: server.gateway })
  const raw = external()
  const input = { raw, nodeId: 'chosen', format: 'um', operationId: randomUUID() }
  scope.grants.push(nodeGrant(raw, input.nodeId))
  const op = workflow.confirm(await workflow.preview(input))
  const attempts = []
  server.gateway.registerMethod('manager', 'workflowIssueCreate', () => { throw Error('unavailable') })
  server.gateway.registerMethod('manager', 'issueCreate', () => { attempts.push('unguarded') })
  await assert.rejects(op.deliver(), { code: 'OUTCOME_UNKNOWN' })
  assert.deepEqual(attempts, [])
  assert.deepEqual(server.counts(), { issues: 0, receipts: 0 })
})

test('工作台导出的文本导图可在正式任务网关重选，整数不会被当作标题', async t => {
  const forms = openForms({directory:workspace(t), seed:true})
  const pick = column => {
    const [{ id, version }] = forms.search('',column)
    const {raw} = forms.ingest({id,version,column})
    return {raw,nodeId:parseUmFile(raw).document.root.id}
  }
  const text = pick('label')
  const count = pick('count')
  forms.close()
  const {server,workflow,preview} = await setup(t)
  await assert.rejects(preview(count.raw,randomUUID(),count.nodeId), {code:'SOURCE_MISMATCH'})
  assert.deepEqual(server.counts(), {issues:0, receipts:0})
  const plan = await preview(text.raw,randomUUID(),text.nodeId)
  assert.equal(plan.diff.title,'光合作用')
  assert.doesNotMatch(JSON.stringify(plan), /unidataset:|隐藏备注|细胞呼吸/)
  assert.equal((await deliverTwice(workflow.confirm(plan))).newRecords,1)
  assert.deepEqual(server.counts(), {issues:1,receipts:1})
})

test('新内核的独立导图可在无源表的工作台写入笔记，文本前导零不丢失', async t => {
  const source = sourceFixture(workspace(t))
  const {raw} = await source.ingest(source.search('007')[0])
  source.close()
  const forms = openForms({directory:workspace(t)})
  t.after(() => forms.close())
  const [{id:nodeId}] = forms.nodes(raw)
  const operation = randomUUID()
  const plan = forms.preview({raw,nodeId,operation,target:'notes'})
  assert.deepEqual(plan.medium.value,{type:'text',value:'007'})
  const first = forms.confirm(plan)
  assert.deepEqual(forms.confirm(forms.recover({operation})),{...first,replayed:true})
  const rows = forms.lookup('')
  assert.equal(rows.length,1)
  assert.equal(rows[0].text,'007')
  assert.doesNotMatch(JSON.stringify(rows), /SENTINEL|sample-table/)
})
