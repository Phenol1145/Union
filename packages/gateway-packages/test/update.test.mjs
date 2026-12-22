import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { install, offline, release, sandbox } from './fixtures.mjs'
import * as updateAPI from '@uni/gateway-packages/update'

const gateway = version => release('gateway', version, { host: 'unigateway' }, 'bin/unigateway.mjs',
  'console.log("gateway-' + version + '")')

async function setup(t) {
  const { root, directory, open, pack } = sandbox(t)
  const manager = open()
  await install(manager, pack(gateway('1.0.0')), 'gateway')
  const bundle = offline(pack(gateway('2.0.0')))
  const plan = manager.plan(await manager.catalog(bundle), [{ id: 'gateway' }])
  const events = []
  const version = () => manager.list()[0].manifest.version
  const updater = overrides => updateAPI.createUpdater({
    manager, root,
    async prepare() { events.push('prepare'); return { drained: true } },
    async probe() { events.push('probe'); return { ready: true, capabilities: true } },
    async switch() { events.push('switch') },
    async rollback() { events.push('rollback') },
    ...overrides,
  })
  return { root, directory, manager, open, plan, updater, events, version, confirm: plan.id }
}

test('分阶段更新 · 候选可用前原路由和版本不动，成功后保留上一个可运行版本', async t => {
  const { updater, plan, confirm, events, version, manager } = await setup(t)
  const next = updater({
    async prepare({ slots }) {
      assert.equal(readFileSync(join(slots[0].directory, 'bin/unigateway.mjs'), 'utf8'), 'console.log("gateway-2.0.0")')
      assert.equal(version(), '1.0.0')
      events.push('paused')
      return { paused: true }
    },
    async probe() {
      assert.equal(version(), '1.0.0')
      events.push('ready')
      return { ready: true, capabilities: true }
    },
  })
  await next.update(plan, { confirm })
  assert.deepEqual(events, ['paused', 'ready', 'switch'])
  assert.equal(version(), '2.0.0')
  const { previous } = manager.list()[0]
  assert.equal(previous.manifest.version, '1.0.0')
  assert.equal(existsSync(join(previous.directory, 'bin/unigateway.mjs')), true)
})

for (const [reason, hooks, code] of [
  ['任务未结束', { prepare: () => ({ drained: false }) }, 'BUSY'],
  ['服务尚未就绪', { probe: () => ({ ready: false, capabilities: true }) }, 'NOT_READY'],
  ['进程存活但能力缺失', { probe: () => ({ ready: true, capabilities: false }) }, 'CAPABILITY_FAILED'],
  ['切换异常', { switch: () => { throw Object.assign(new Error('switch'), { code: 'OFFLINE' }) } }, 'OFFLINE'],
]) {
  test('回退 · ' + reason, async t => {
    const { updater, plan, confirm, events, version } = await setup(t)
    await assert.rejects(updater(hooks).update(plan, { confirm }), { code })
    assert.equal(version(), '1.0.0')
    assert.equal(events.at(-1), 'rollback')
    assert.equal(events.includes('switch'), false)
  })
}

test('空间不足在暂停前停止，旧注册表和路由保持可用', async t => {
  const { updater, plan, confirm, version, events } = await setup(t)
  await assert.rejects(updater({ reserveBytes: Number.MAX_SAFE_INTEGER }).update(plan, { confirm }), { code: 'ENOSPC' })
  assert.equal(version(), '1.0.0')
  assert.deepEqual(events, [])
})

test('同一安装只能执行一次更新，恢复入口不能中断仍然活跃的更新进程', async t => {
  const { root, updater, plan, confirm, manager } = await setup(t)
  await updater({
    async probe() {
      assert.throws(() => updateAPI.recoverLocal(root), { code: 'BUSY' })
      assert.throws(() => manager.pin('gateway', '1.0.0'), /UPDATE_PENDING/)
      await assert.rejects(updater().update(plan, { confirm }), { code: 'UPDATE_PENDING' })
      return { ready: true, capabilities: true }
    },
  }).update(plan, { confirm })
  assert.deepEqual(updateAPI.recoverLocal(root), { restored: false })
})

function workspace(directory) {
  const path = join(directory, 'workspace.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1;
    CREATE TABLE records(kind TEXT PRIMARY KEY, body TEXT);
    INSERT INTO records VALUES ('revision','rev1'),('draft','未提交'),('artifact','图一'),('receipt','op-1')`)
  db.close()
  return path
}

function rows(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return [db.prepare('PRAGMA user_version').get().user_version,
      Object.fromEntries(db.prepare('SELECT * FROM records').all().map(r => [r.kind, r.body]))]
  } finally { db.close() }
}

const original = { revision: 'rev1', draft: '未提交', artifact: '图一', receipt: 'op-1' }
function migrate(database, changes = {}) {
  return updateAPI.planMigration({
    database, from: 1, to: 2, irreversible: true, impact: '旧客户端无法读取新版格式',
    apply(db) { db.exec("ALTER TABLE records ADD COLUMN format TEXT DEFAULT 'v2'") },
    ...changes,
  })
}

test('数据库迁移 · 不兼容或未独立确认则不写入，切换失败保留新增数据与原备份', async t => {
  const { root, directory, updater, plan, confirm, events, version } = await setup(t)
  const database = workspace(directory)
  assert.throws(() => migrate(database, { from: 0 }), { code: 'FORMAT_MISMATCH' })
  const migration = migrate(database)
  await assert.rejects(updater().update(plan, { confirm, migration }), { code: 'MIGRATION_CONFIRMATION_REQUIRED' })
  assert.deepEqual(events, [])
  assert.deepEqual(rows(database), [1, original])
  const next = updater({
    async switch() {
      assert.deepEqual(rows(database), [2, original])
      const db = new DatabaseSync(database)
      db.exec("INSERT INTO records(kind,body) VALUES ('new-draft','保留我')")
      db.close()
      throw Error('route failed')
    },
  })
  await assert.rejects(next.update(plan, { confirm, migration, confirmMigration: migration.id }), /route failed/)
  assert.equal(version(), '1.0.0')
  assert.deepEqual(rows(database), [1, original])
  const dir = join(root, 'recovery', plan.id)
  assert.deepEqual(rows(join(dir, 'before.sqlite')), [1, original])
  const saved = readdirSync(dir).find(name => name.startsWith('interrupted-'))
  assert.deepEqual(rows(join(dir, saved)), [2, { ...original, 'new-draft': '保留我' }])
})

test('升级成功 · 备份可读，四类数据与新版字段同时可用', async t => {
  const { root, directory, updater, plan, confirm } = await setup(t)
  const database = workspace(directory)
  const migration = migrate(database)
  await updater().update(plan, { confirm, migration, confirmMigration: migration.id })
  assert.deepEqual(rows(database), [2, original])
  const db = new DatabaseSync(database, { readOnly: true })
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM records WHERE format='v2'").get().n, 4)
  db.close()
  assert.deepEqual(rows(join(root, 'recovery', plan.id, 'before.sqlite')), [1, original])
})

test('Gateway 自更新在激活后进程中断，无后端、无仓库依赖的离线启动器验证旧内容再恢复', async t => {
  const { root, directory, manager } = await setup(t)
  const original = join(manager.list()[0].directory, 'bin/unigateway.mjs')
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('interrupted.mjs', import.meta.url)), root])
  assert.equal(child.status, 23, child.stderr.toString())
  assert.equal(manager.list()[0].manifest.version, '2.0.0')
  const launcher = join(directory, 'recover.mjs')
  copyFileSync(new URL('../src/recover.mjs', import.meta.url), launcher)
  const recover = () => spawnSync(process.execPath, [launcher, root, '--start'], { cwd: directory, encoding: 'utf8' })
  const trusted = readFileSync(original)
  writeFileSync(original, 'console.log("untrusted")')
  const bad = recover()
  assert.notEqual(bad.status, 0)
  assert.doesNotMatch(bad.stdout, /untrusted|gateway-2/)
  writeFileSync(original, trusted)
  renameSync(manager.list()[0].directory, join(directory, 'broken-candidate'))
  const restored = recover()
  assert.equal(restored.status, 0, restored.stderr)
  assert.match(restored.stdout, /gateway-1.0.0/)
  assert.equal(manager.list()[0].manifest.version, '1.0.0')
  assert.equal(recover().status, 0)
})
