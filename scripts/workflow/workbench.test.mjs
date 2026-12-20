import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startWorkbench } from './workbench.mjs'

async function sandbox(t) {
  const directory = await mkdtemp(join(tmpdir(), 'union-desk-test-'))
  const open = () => startWorkbench({ directory })
  let host
  t.after(async () => {
    try { await host?.close() } finally { await rm(directory, { recursive: true, force: true }) }
  })
  async function restart() {
    await host?.close()
    host = await open()
    assert.match(host.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  }
  await restart()

  // Use node:http so Host can be varied while the TCP destination stays on loopback.
  function send(path, { method = 'POST', raw = '{}', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(host.origin, {
        path, method, headers: { origin: host.origin, 'content-type': 'application/json;charset=UTF-8',
          'x-union-workbench': '1', ...headers },
      }, res => {
        const chunks = []
        res.on('error', reject)
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks).toString() }))
      })
      req.on('error', reject)
      req.end(raw)
    })
  }
  async function api(action, body = {}, status = 200, error) {
    const res = await send('/api/' + action, { raw: JSON.stringify(body) })
    assert.equal(res.status, status, res.raw)
    assert.match(res.headers['content-type'], /^application\/json/)
    const data = JSON.parse(res.raw)
    if (error) assert.deepEqual(data, { error })
    return data
  }
  return { send, api, restart }
}

const ref = ({ id, version }) => ({ id, version })

test('只允许当前工作台来源与明确的 JSON 请求，拒绝路径、额外操作和畸形正文', async t => {
  const { send, api } = await sandbox(t)
  for (const [path, request, status, error] of [
    ['/api/list', { headers: { host: 'example.invalid' } }, 403, 'FORBIDDEN'],
    ['/api/list', { headers: { origin: 'http://127.0.0.1:1' } }, 403, 'FORBIDDEN'],
    ['/api/list', { headers: { origin: 'null' } }, 403, 'FORBIDDEN'],
    ['/api/list', { headers: { 'x-union-workbench': '' } }, 415, 'INVALID_INPUT'],
    ['/api/list', { headers: { 'content-type': 'text/plain' } }, 415, 'INVALID_INPUT'],
    ['/api/list', { headers: { 'content-type': 'application/jsonp' } }, 415, 'INVALID_INPUT'],
    ['/api/list', { method: 'GET', raw: '' }, 404, 'NOT_FOUND'],
    ['/api/close', {}, 404, 'NOT_FOUND'],
    ['/api/__proto__', {}, 404, 'NOT_FOUND'],
    ['/api/search?query=x', {}, 404, 'NOT_FOUND'],
    ['/assets/../research/research.sqlite', { method: 'GET', raw: '' }, 404, 'NOT_FOUND'],
    ['/views/constructor', { method: 'GET', raw: '' }, 404, 'NOT_FOUND'],
    ['/api/list', { raw: '[{}]' }, 400, 'INVALID_INPUT'],
    ['/api/list', { raw: '{' }, 400, 'INVALID_INPUT'],
    ['/api/list', { raw: Buffer.from([0xff]) }, 400, 'INVALID_INPUT'],
    ['/api/list', { raw: ' '.repeat(128 * 1024) + '{}' }, 400, 'INVALID_INPUT'],
  ]) {
    const res = await send(path, request)
    assert.equal(res.status, status, path)
    assert.deepEqual(JSON.parse(res.raw), { error })
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['access-control-allow-origin'], undefined)
  }
  for (const action of ['search', 'lookup']) {
    await api(action, { query: 'x'.repeat(257) }, 400, 'INVALID_INPUT')
    await api(action, { query: '', path: '../other' }, 400, 'INVALID_INPUT')
  }
  assert.deepEqual(await api('list'), { jobs: [] })
})

test('HTTP 检索、选择、批注、制卡及 CSV，重开后保留结果并撤销旧选择', async t => {
  const { api, restart } = await sandbox(t)
  const [first, second] = await api('search', { query: '光合作用' })
  const old = await api('select', ref(first))
  const { selection } = await api('select', ref(second))
  await api('annotate', { selection: old.selection, text: '错源' }, 409, 'INVALID_SELECTION')
  await api('annotate', { selection, text: '替换', source: first.source }, 400, 'INVALID_INPUT')
  const note = await api('annotate', { selection, text: '观察色素' })
  const input = { selection, front: '哪种色素？', back: '叶绿素' }
  const card = await api('makeCard', input)
  assert.deepEqual(await api('makeCard', input), card)
  assert.equal(card.source, second.source)
  await api('export', { ...ref(card), path: 'x.csv' }, 400, 'INVALID_INPUT')
  await api('export', { id: card.id, version: note.version }, 409, 'STALE_SOURCE')
  const { raw, sha256 } = await api('export', ref(card))
  assert.equal(createHash('sha256').update(raw).digest('hex'), sha256)
  assert.ok(raw.includes(second.source) && raw.includes(input.front) && !raw.includes(first.source))
  assert.doesNotMatch(raw, /禁止投影|错源/)
  await restart()
  await api('makeCard', input, 409, 'INVALID_SELECTION')
  assert.deepEqual(await api('lookup', { query: '色素' }), [card, note])
  assert.equal((await api('search', { query: '' })).length, 3)
})

test('HTTP 任务按操作号去重，重开画板，拒绝冲突与越权，取消独立计时任务', async t => {
  const { api, restart } = await sandbox(t)
  const key = { operation: randomUUID() }
  const board = { title: '实验装置', width: 640, height: 400 }
  const input = { ...key, kind: 'design', ...board }
  await api('status', key, 404, 'NOT_FOUND')
  await api('submit', { ...input, path: '../outside.svg' }, 400, 'INVALID_INPUT')
  const receipt = await api('submit', input)
  assert.equal(receipt.status, 'succeeded')
  await api('submit', { ...input, width: 800 }, 409, 'OPERATION_CONFLICT')
  assert.deepEqual(await api('list'), { jobs: [receipt] })
  await restart()
  assert.deepEqual(await api('submit', input), receipt)
  assert.deepEqual(await api('status', key), receipt)
  assert.deepEqual(await api('reopen', key), board)
  const { svg, sha256 } = await api('exportSvg', key)
  assert.equal(createHash('sha256').update(svg).digest('hex'), sha256)
  const timer = { operation: randomUUID() }
  assert.equal((await api('submit', { ...timer, kind: 'time', title: '计时', seconds: 60 })).status, 'running')
  await api('reopen', timer, 409, 'NOT_READY')
  assert.equal((await api('cancel', timer)).status, 'cancelled')
  assert.deepEqual(await api('status', key), receipt)
})
