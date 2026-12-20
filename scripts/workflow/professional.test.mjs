import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parseSvgToNodes } from '../../packages/uniengine/dist/design/index.js'
import { openProfessional } from './professional.mjs'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'union-professional-'))
  const queues = []
  const open = () => {
    const queue = openProfessional({ directory })
    queues.push(queue)
    return queue
  }
  function inspect(callback) {
    const db = new DatabaseSync(join(directory, 'professional.sqlite'))
    try {
      return callback(db)
    } finally {
      db.close()
    }
  }
  const rows = sql => inspect(db => db.prepare(sql).all().map(row => ({ ...row })))
  t.after(() => {
    for (const queue of queues) queue.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return { directory, open, inspect, rows }
}

async function until(get) {
  const timeout = Date.now() + 20000
  while (Date.now() < timeout) {
    const result = get()
    if (result) return result
    await delay(20)
  }
  assert.fail('No background progress within 20 seconds')
}

test('UniDesign reopens the persisted board and exports an independent SVG after restart', t => {
  const { open, rows, inspect } = fixture(t)
  const writer = open()
  const key = { operation: randomUUID() }
  const input = { title: '日光 & "叶" </text><script>bad()</script> 🌿', width: 880, height: 350 }
  const body = { ...key, kind: 'design', ...input }
  const receipt = writer.submit(body)
  assert.equal(receipt.status, 'succeeded')
  writer.close()
  const reader = open()
  assert.deepEqual(reader.submit(body), receipt)
  assert.deepEqual(reader.reopen(key), input)
  const { svg, sha256 } = reader.exportSvg(key)
  assert.doesNotMatch(svg, /<script|<image|\shref=|<foreignObject/i)
  assert.equal(createHash('sha256').update(svg).digest('hex'), sha256)
  const { nodes, width, height } = parseSvgToNodes(svg)
  assert.deepEqual({ width, height, title: nodes.find(node => node.type === 'text').text }, input)
  assert.equal(rows('SELECT id FROM design_boards').length, 1)
  assert.throws(() => reader.submit({ ...body, width: 640 }), { code: 'OPERATION_CONFLICT' })
  inspect(db => db.exec('UPDATE design_boards SET width = 100'))
  for (const fn of [reader.reopen, reader.exportSvg]) {
    assert.throws(() => fn(key), { code: 'OPERATION_CONFLICT' })
  }
})

test('UniChem original site indices exclude repeated boundary atoms, and errors survive a remount', t => {
  const { open } = fixture(t)
  const queue = open()
  for (const [sample, a, b, distance] of [
    ['nacl', 0, 4, 2.82], ['graphene', 0, 1, 1.42028], ['si', 0, 4, 2.35169], ['srtio3', 1, 2, 1.9525],
  ]) {
    const { result } = queue.submit({ operation: randomUUID(), kind: 'chem', sample, a, b })
    assert.ok(Math.abs(result.distance - distance) < 0.00001)
    assert.equal(result.labels.length, 2)
  }
  const key = { operation: randomUUID() }
  const body = { ...key, kind: 'chem', sample: 'graphene', a: 0, b: 9 }
  const bad = queue.submit(body)
  assert.equal(bad.status, 'failed')
  assert.equal(bad.error, 'ATOM_NOT_FOUND')
  assert.equal(queue.submit({ ...body, operation: randomUUID(), b: 0 }).error, 'ATOM_PAIR_REQUIRED')
  queue.close()
  const remounted = open()
  assert.deepEqual(remounted.submit(body), bad)
  assert.deepEqual(remounted.cancel(key), bad)
  assert.deepEqual(remounted.list().jobs[1], bad)
  assert.throws(() => remounted.reopen(key), { code: 'NOT_READY' })
})

test('UniTime completes with no observer. Cancellation is durable and cannot interrupt another clock', async t => {
  const { open, rows } = fixture(t)
  const host = open()
  const first = { operation: randomUUID(), kind: 'time', title: '草稿', seconds: 30 }
  const cancelledKey = { operation: first.operation }
  assert.equal(host.submit(first).status, 'running')
  assert.equal(host.submit({ ...first, operation: randomUUID() }).error, 'CLOCK_BUSY')
  const cancelling = open()
  const cancelled = cancelling.cancel(cancelledKey)
  assert.equal(cancelled.status, 'cancelled')
  assert.deepEqual(host.submit(first), cancelled)
  const next = { ...first, operation: randomUUID(), seconds: 1 }
  const key = { operation: next.operation }
  assert.equal(host.submit(next).status, 'running')
  assert.deepEqual(cancelling.cancel(cancelledKey), cancelled)
  cancelling.close()
  await delay(150)
  assert.ok(host.status(key).progress > 0)
  // No queue method, browser connection or view is driving the clock.
  await until(() => rows('SELECT id FROM time_entries').length)
  const done = host.status(key)
  assert.equal(done.status, 'succeeded')
  assert.equal(done.progress, 100)
  assert.deepEqual(host.cancel(key), done)
  assert.deepEqual(rows('SELECT id, duration_sec, note FROM time_entries'),
    [{ id: done.result.entryId, duration_sec: 1, note: next.operation }])
  assert.deepEqual(rows('SELECT * FROM time_active_session'), [])
})

test('UniLab computes population statistics. A cancelled bootstrap discards batches and records one trace', async t => {
  const { open, rows } = fixture(t)
  const host = open()
  const { result } = host.submit({ kind: 'lab', operation: randomUUID(), values: [2, 4, 6] })
  assert.deepEqual(result, { count: 3, min: 2, max: 6, mean: 4, stddev: Math.sqrt(8 / 3) })
  const key = { operation: randomUUID() }
  const body = { ...key, kind: 'lab', values: [1, 2, 3, 4, 5], resamples: 100000 }
  assert.equal(host.submit(body).status, 'running')
  await until(() => host.status(key).progress > 0)
  const receipt = host.cancel(key)
  assert.equal(receipt.status, 'cancelled')
  assert.ok(receipt.progress > 0 && receipt.progress < 100)
  const second = open()
  assert.deepEqual(second.submit(body), receipt)
  assert.deepEqual(rows('SELECT * FROM professional_batches'), [])
  assert.deepEqual(rows('SELECT ok, error FROM lab_tool_traces ORDER BY rowid'),
    [{ ok: 1, error: null }, { ok: 0, error: 'CANCELLED' }])
})

test('SIGKILL after a committed batch and manager write. Jobs resume with no duplicate effects', async t => {
  const { directory, open, rows } = fixture(t)
  const manager = { operation: randomUUID(), kind: 'manager', title: '复核样本' }
  const lab = { operation: randomUUID(), kind: 'lab', values: [7, 7, 7], resamples: 100000 }
  const time = { operation: randomUUID(), kind: 'time', title: '观察', seconds: 1 }
  const worker = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { openProfessional } from './professional.mjs'
    import { setTimeout as delay } from 'node:timers/promises'
    const [directory, lab, time, manager] = JSON.parse(process.argv[1])
    const queue = openProfessional({ directory })
    queue.submit(time)
    queue.submit(lab)
    while (queue.status({ operation: lab.operation }).progress < 2) await delay(10)
    queue.submit(manager)
    process.kill(process.pid, 'SIGKILL')
  `, JSON.stringify([directory, lab, time, manager])], { cwd: import.meta.dirname, timeout: 30000 })
  assert.equal(worker.signal, 'SIGKILL', worker.stderr.toString())
  const [{ completed }] = rows('SELECT MAX(completed) AS completed FROM professional_batches')
  assert.ok(completed > 0 && completed < lab.resamples)
  // Let the timer expire with no host. Only the requested second should be booked.
  await delay(1100)
  const host = open()
  assert.equal(host.status({ operation: time.operation }).status, 'succeeded')
  const host2 = open()
  const live = host.submit(lab)
  assert.ok(live.progress >= 2 && live.progress < 100)
  const receipt = host.submit(manager)
  assert.equal(receipt.result.identifier, 'PRO-1')
  assert.deepEqual(host2.submit(manager), receipt)
  for (const conflict of [{ title: '改动' }, { kind: 'time', seconds: 5 }]) {
    assert.throws(() => host2.submit({ ...manager, ...conflict }), { code: 'OPERATION_CONFLICT' })
  }
  await until(() => rows('SELECT id FROM lab_tool_traces').length && rows('SELECT id FROM time_entries').length)
  assert.deepEqual(host.submit(lab).result.ci95, [7, 7])
  assert.equal(host2.submit(time).result.seconds, 1)
  assert.equal(host2.list().jobs.length, 3)
  assert.deepEqual(rows('SELECT id, title FROM manager_issues'), [{ id: receipt.result.issueId, title: manager.title }])
  assert.deepEqual(rows('SELECT operation_id FROM manager_workflow_operations'), [{ operation_id: manager.operation }])
  assert.deepEqual(rows('SELECT id FROM lab_tool_traces'), [{ id: lab.operation }])
  assert.deepEqual(rows('SELECT duration_sec FROM time_entries'), [{ duration_sec: 1 }])
  assert.deepEqual(rows('SELECT * FROM professional_batches'), [])
})

test('a rejected manager receipt rolls the issue back and keeps a redacted failure', t => {
  const { open, inspect, rows } = fixture(t)
  const host = open()
  inspect(db => db.exec(`CREATE TRIGGER reject_receipt BEFORE INSERT ON manager_workflow_operations
    BEGIN SELECT RAISE(ABORT, 'internal-storage-details'); END`))
  const body = { kind: 'manager', operation: randomUUID(), title: '受控失败' }
  const failed = host.submit(body)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'ENGINE_ERROR')
  assert.doesNotMatch(JSON.stringify(failed), /internal-storage-details/)
  inspect(db => db.exec('DROP TRIGGER reject_receipt'))
  assert.deepEqual(host.submit(body), failed)
  assert.deepEqual(rows('SELECT id FROM manager_issues'), [])
  assert.equal(host.submit({ ...body, operation: randomUUID() }).result.identifier, 'PRO-1')
})

test('input validation rejects code, paths, unknown fields and unbounded workloads before creating jobs', t => {
  const { open } = fixture(t)
  const queue = open()
  const operation = randomUUID()
  for (const input of [
    { kind: 'lab', values: [2], code: '2+2' }, { kind: 'lab', values: [NaN] },
    { kind: 'lab', values: [null] }, { kind: 'lab', values: [1], resamples: 100001 },
    { kind: 'lab', values: Array(4097).fill(1) }, { kind: 'time', title: '专注', seconds: 86401 },
    { kind: 'time', title: '专注', seconds: 0 }, { kind: 'chem', sample: '/private/data.cif', a: 0, b: 1 },
    { kind: 'design', title: 'a', height: 20, width: 0 }, { kind: 'design', title: 'a', height: 1, width: 2, path: 'x.svg' },
    { kind: 'manager', title: 'line\nbreak' }, { kind: 'manager', title: 'a', projectKey: 'B' },
    { kind: 'manager', title: 'a', operation: '../../x' }, { kind: '__proto__' },
  ]) assert.throws(() => queue.submit({ operation, ...input }), { code: 'INVALID_INPUT' })
  assert.deepEqual(queue.list(), { jobs: [] })
  for (const fn of [queue.status, queue.cancel, queue.reopen, queue.exportSvg]) {
    assert.throws(() => fn({ operation, path: 'x' }), { code: 'INVALID_INPUT' })
    assert.throws(() => fn({ operation }), { code: 'NOT_FOUND' })
  }
})

test('a failing Lab trace cannot leave a job retrying forever', async t => {
  const { open, inspect, rows } = fixture(t)
  const host = open()
  inspect(db => db.exec(`CREATE TRIGGER reject_trace BEFORE INSERT ON lab_tool_traces
    BEGIN SELECT RAISE(ABORT, 'internal-error'); END`))
  const body = { kind: 'lab', operation: randomUUID(), values: [2, 4], resamples: 2048 }
  host.submit(body)
  const state = () => host.status({ operation: body.operation })
  await until(() => state().status !== 'running')
  assert.equal(state().status, 'failed')
  assert.equal(state().error, 'ENGINE_ERROR')
  assert.deepEqual(rows('SELECT * FROM professional_batches'), [])
  assert.deepEqual(host.submit(body), state())
})

test('a failed time entry cannot strand a running clock or generate an unrequested entry', async t => {
  const { open, inspect, rows } = fixture(t)
  const host = open()
  const body = { kind: 'time', operation: randomUUID(), title: '试验', seconds: 1 }
  host.submit(body)
  inspect(db => db.exec(`CREATE TRIGGER reject_entry BEFORE INSERT ON time_entries
    BEGIN SELECT RAISE(ABORT, 'internal-error'); END`))
  await until(() => host.status({ operation: body.operation }).status === 'failed')
  assert.deepEqual(rows('SELECT note FROM time_active_session'), [])
  assert.deepEqual(rows('SELECT * FROM time_entries'), [])
  const replacement = host.submit({ ...body, operation: randomUUID() })
  assert.equal(replacement.status, 'running')
  host.cancel({ operation: replacement.operation })
})

test('serializing signed zero cannot turn replay into a conflict', t => {
  const { open } = fixture(t)
  const host = open()
  const body = { kind: 'lab', operation: randomUUID(), values: [-0, 1] }
  const initial = host.submit(body)
  assert.deepEqual(host.submit(body), initial)
  assert.deepEqual(host.submit({ ...body, values: [0, 1] }), initial)
})

test('an externally replaced active clock remains untouched', t => {
  const { open, inspect, rows } = fixture(t)
  const host = open()
  const key = { operation: randomUUID() }
  host.submit({ ...key, kind: 'time', title: '先前活动', seconds: 60 })
  inspect(db => db.exec("UPDATE time_active_session SET note = 'another-activity'"))
  const result = host.cancel(key)
  assert.equal(result.status, 'failed')
  assert.equal(result.error, 'CLOCK_LOST')
  assert.deepEqual(rows('SELECT note FROM time_active_session'), [{ note: 'another-activity' }])
})
