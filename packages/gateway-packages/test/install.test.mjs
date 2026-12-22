import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { apply, install, offline, release, sandbox, server } from './fixtures.mjs'

const data = release('data', '1.0.0', {
  dependencies: { core: '^1.0.0' },
  operations: [{
    id: 'data.read', ns: 'data', method: 'read', contractVersion: '1.0.0', provider: 'data',
    input: { type: 'object', properties: {} }, output: { type: 'string' },
    mode: 'sync', permissions: ['read'], entries: ['vscode'],
  }],
})
const core = release('core', '1.2.0', { kind: 'kernel' })
const flow = release('flow', '1.0.0', { host: 'uniflowengine' })
const versions = manager => manager.list().map(p => p.manifest.id + '@' + p.manifest.version).sort()

test('离线首装 · 显式确认版本、权限、空间和依赖后仅激活所选引擎', async t => {
  const { pack, open } = sandbox(t)
  const manager = open()
  const catalog = await manager.catalog(offline(pack(data, flow, core)))
  const plan = manager.plan(catalog, [{ id: 'data' }])
  assert.deepEqual(plan.changes.map(c => [c.id, c.from, c.to]), [['core', null, '1.2.0'], ['data', null, '1.0.0']])
  assert.deepEqual(plan.permissions, ['read'])
  assert.equal(plan.bytes, data.bytes.length + core.bytes.length)
  assert.deepEqual(versions(manager), [])
  await assert.rejects(manager.apply(plan, {}), { code: 'CONFIRMATION_REQUIRED' })
  await assert.rejects(manager.apply({ ...plan }, { confirm: plan.id }), { code: 'INVALID_HANDLE' })
  assert.deepEqual(versions(manager), [])
  const pending = await manager.download(plan, { confirm: plan.id })
  const verified = manager.verify(pending)
  const staged = manager.stage(verified)
  assert.deepEqual(versions(manager), [])
  const entry = staged.slots.find(s => s.id === 'data')
  assert.equal(readFileSync(join(entry.directory, 'bin/entry.mjs'), 'utf8'), 'data@1.0.0')
  manager.activate(staged)
  const reopened = open()
  assert.deepEqual(versions(reopened), ['core@1.2.0', 'data@1.0.0'])
  assert.deepEqual(reopened.list().find(p => p.manifest.id === 'data').manifest.dependencies, { core: '^1.0.0' })
  assert.throws(() => manager.activate(staged), { code: 'STALE_PLAN' })
})

test('候选被替换或计划过期时，重开后仍指向原版本', async t => {
  const { open, pack } = sandbox(t)
  const manager = open()
  const first = release('data')
  await install(manager, pack(first), 'data')
  const old = manager.list()[0]
  const catalog = await manager.catalog(offline(pack(release('data', '2.0.0'))))
  const plan = manager.plan(catalog, [{ id: 'data' }])
  const ready = manager.verify(await manager.download(plan, { confirm: plan.id }))
  const slots = manager.stage(ready)
  writeFileSync(join(slots.slots[0].directory, 'bin/entry.mjs'), 'corrupted')
  assert.throws(() => manager.activate(slots), { code: 'DIGEST_MISMATCH' })
  assert.deepEqual(versions(open()), ['data@1.0.0'])
  const retry = manager.stage(ready)
  open().pin('data', '1.0.0')
  assert.throws(() => manager.activate(retry), { code: 'STALE_PLAN' })
  assert.equal(readFileSync(join(old.directory, 'bin/entry.mjs'), 'utf8'), 'data@1.0.0')
})

test('签名、发布者、文件摘要和平台约束均在安装前核验', async t => {
  const { open, pack } = sandbox(t)
  const manager = open()
  const forged = pack(core)
  forged.catalog.payload = forged.catalog.payload.replace('1.2.0', '1.3.0')
  await assert.rejects(manager.catalog(offline(forged)), { code: 'BAD_SIGNATURE' })
  const unknown = pack(core)
  unknown.catalog.publisher = 'unknown'
  await assert.rejects(manager.catalog(offline(unknown)), { code: 'UNKNOWN_PUBLISHER' })
  const bad = pack(core)
  bad.files[core.files[0].sha256] = Buffer.alloc(core.bytes.length).toString('base64')
  await assert.rejects(install(manager, bad, 'core'), { code: 'DIGEST_MISMATCH' })
  await assert.rejects(install(manager, pack(release('data', '1.0.0', { platforms: ['unsupported'] })), 'data'),
    { code: 'CONFLICT' })
  assert.deepEqual(versions(manager), [])
})

test('拒绝签过名的越界路径、目录别名和大小写冲突', async t => {
  const { open, pack, directory } = sandbox(t)
  const manager = open()
  for (const path of ['../escape', '/escape', 'bin/../../escape', 'c:\\outside', 'x\\..\\escape',
    'bin//file', '.', '..', 'file:stream', 'a/CON.txt', 'file.', 'x/%2e%2e/b']) {
    const bundle = pack(release('bad', '1.0.0', {}, path))
    await assert.rejects(manager.catalog(offline(bundle)), { code: 'UNSAFE_PATH' }, path)
  }
  for (const path of ['Bin/entry.mjs', 'bin', 'bin/entry.mjs/extra']) {
    const clash = release('bad')
    clash.files.push({ ...clash.files[0], path })
    await assert.rejects(manager.catalog(offline(pack(clash))), { code: 'UNSAFE_PATH' })
  }
  assert.equal(existsSync(join(directory, 'escape')), false)
  assert.deepEqual(versions(manager), [])
})

test('依赖求解 · 回退到兼容小版本、拒绝冲突与循环、固定版本跨重启生效', async t => {
  const { open, pack } = sandbox(t)
  const manager = open()
  const theme = release('theme', '1.0.0', { kind: 'frontend', dependencies: { core: '1.2.0' } })
  const catalog = await manager.catalog(offline(pack(data, theme, core, release('core', '1.8.0'))))
  await apply(manager, manager.plan(catalog, [{ id: 'data' }, { id: 'theme' }]))
  assert.deepEqual(versions(manager), ['core@1.2.0', 'data@1.0.0', 'theme@1.0.0'])
  assert.throws(() => manager.plan(catalog, [{ id: 'core', version: '1.8.0' }]), { code: 'CONFLICT' })
  await assert.rejects(install(manager, pack(release('bad', '1.0.0', { conflicts: ['data'] })), 'bad'),
    { code: 'CONFLICT' })
  await assert.rejects(install(manager, pack(release('loop', '1.0.0', { dependencies: { loop: '1.0.0' } })), 'loop'),
    { code: 'CONFLICT' })
  manager.pin('data', '1.0.0')
  const newer = release('data', '2.0.0', { dependencies: { core: '^1.0.0' } })
  const reopened = open()
  await assert.rejects(install(reopened, pack(newer), 'data', { version: '2.0.0' }), { code: 'PINNED' })
  assert.throws(() => reopened.planRemove(['data']), { code: 'PINNED' })
  reopened.pin('data', null)
  await install(reopened, pack(newer), 'data', { version: '2.0.0' })
  assert.deepEqual(versions(manager), ['core@1.2.0', 'data@2.0.0', 'theme@1.0.0'])
})

test('显式卸载仅清除受管文件，保留共享依赖、配置、草稿、Vault 和用户制品', async t => {
  const { open, pack, directory } = sandbox(t)
  const manager = open()
  const plugin = release('cards', '1.0.0', { kind: 'plugin', dependencies: { core: '^1.0.0' } })
  await install(manager, pack(data, core), 'data')
  await install(manager, pack(plugin), 'cards')
  const folder = manager.list().find(p => p.manifest.id === 'data').directory
  const personal = [join(folder, 'settings.json'), join(directory, 'Vault'), join(folder, 'draft'), join(directory, 'map.um')]
  for (const path of personal) writeFileSync(path, 'keep')
  assert.throws(() => manager.planRemove(['core']), { code: 'CONFLICT' })
  const remove = manager.planRemove(['data'])
  assert.equal(remove.changes[0].to, null)
  await assert.rejects(manager.apply(remove, { confirm: 'other' }), { code: 'CONFIRMATION_REQUIRED' })
  assert.equal(existsSync(join(folder, 'bin/entry.mjs')), true)
  await apply(manager, remove)
  assert.deepEqual(versions(open()), ['cards@1.0.0', 'core@1.2.0'])
  assert.equal(existsSync(join(folder, 'bin/entry.mjs')), false)
  for (const path of personal) assert.equal(readFileSync(path, 'utf8'), 'keep')
})

test('可信发行源 · 不安装执行后端即可在线首装，拒绝重定向和任意地址', async t => {
  const { open, pack } = sandbox(t)
  const bundle = pack(core, data, flow)
  const calls = []
  let redirect = false
  const source = await server(t, (req, res) => {
    calls.push(req.url)
    if (redirect) return res.writeHead(302, { Location: '/untrusted' }).end()
    if (req.url === '/releases/catalog.json') return res.end(JSON.stringify(bundle.catalog))
    res.end(Buffer.from(bundle.files[req.url.split('/').at(-1)], 'base64'))
  })
  const manager = open({ source })
  const catalog = await manager.catalog()
  assert.deepEqual(calls, ['/releases/catalog.json'])
  await apply(manager, manager.plan(catalog, [{ id: 'data' }]))
  assert.deepEqual(versions(manager), ['core@1.2.0', 'data@1.0.0'])
  assert.deepEqual(calls.slice(1).sort(), [data, core].map(r => '/releases/files/' + r.files[0].sha256).sort())
  redirect = true
  await assert.rejects(manager.catalog(), { code: 'SOURCE_FAILED' })
  assert.equal(calls.includes('/untrusted'), false)
  for (const source of ['http://example.invalid', 'file:///tmp', 'https://name:pw@example.invalid']) {
    assert.throws(() => open({ source }), { code: 'INVALID_SOURCE' })
  }
})

test('下载被中断后旧版本可读，离线修复只替换受管副本', async t => {
  const { open, pack } = sandbox(t)
  const bundle = pack(release('data', '2.0.0'))
  const source = await server(t, (req, res) => {
    if (req.url.endsWith('/catalog.json')) return res.end(JSON.stringify(bundle.catalog))
    res.writeHead(200, { 'Content-Length': 100 })
    res.write('partial')
    res.destroy()
  })
  const manager = open({ source })
  const original = pack(release('data'))
  await install(manager, original, 'data')
  const plan = manager.plan(await manager.catalog(), [{ id: 'data' }])
  await assert.rejects(apply(manager, plan), { code: 'SOURCE_FAILED' })
  assert.deepEqual(versions(open()), ['data@1.0.0'])
  const entry = join(manager.list()[0].directory, 'bin/entry.mjs')
  writeFileSync(entry, 'broken')
  await install(manager, original, 'data', { repair: true })
  const repaired = join(manager.list()[0].directory, 'bin/entry.mjs')
  assert.notEqual(repaired, entry)
  assert.equal(readFileSync(repaired, 'utf8'), 'data@1.0.0')
})

test('暂存 · 额外脚本不可激活，主动丢弃未激活版本不影响现行清单', async t => {
  const { open, pack } = sandbox(t)
  const manager = open()
  const resource = release('font', '1.0.0', { kind: 'resource' })
  const plan = manager.plan(await manager.catalog(offline(pack(resource))), [{ id: 'font' }])
  const ready = manager.verify(await manager.download(plan, { confirm: plan.id }))
  const dirty = manager.stage(ready)
  writeFileSync(join(dirty.slots[0].directory, 'extra.mjs'), 'unexpected')
  assert.throws(() => manager.activate(dirty), { code: 'UNEXPECTED_CONTENT' })
  const candidate = manager.stage(ready)
  manager.discard(candidate)
  assert.equal(existsSync(candidate.slots[0].directory), false)
  assert.throws(() => manager.activate(candidate), { code: 'INVALID_HANDLE' })
  const clean = manager.stage(ready)
  manager.activate(clean)
  assert.throws(() => manager.discard(clean), { code: 'ALREADY_ACTIVE' })
  assert.deepEqual(versions(manager), ['font@1.0.0'])
})

test('卸载 · 受管目录被链接替换，外部文件与空目录都保留', async t => {
  const { open, pack, directory } = sandbox(t)
  const manager = open()
  const { mkdirSync, renameSync, symlinkSync } = await import('node:fs')
  const resource = release('book', '1.0.0', { kind: 'resource' }, 'bin/nested/file.txt')
  await install(manager, pack(resource), 'book')
  const slot = manager.list()[0].directory
  const user = join(directory, 'user')
  mkdirSync(join(user, 'nested'), { recursive: true })
  renameSync(join(slot, 'bin'), join(slot, 'old'))
  symlinkSync(user, join(slot, 'bin'), 'junction')
  const result = await apply(manager, manager.planRemove(['book']))
  assert.deepEqual(result.retained, ['book'])
  assert.equal(existsSync(join(user, 'nested')), true)
})

test('取消下载、缺失离线文件、同一版本换文件、误拼版本字段都不会改写安装', async t => {
  const { open, pack } = sandbox(t)
  const manager = open()
  await install(manager, pack(core), 'core')
  const catalog = await manager.catalog(offline(pack(release('core', '2.0.0'))))
  const plan = manager.plan(catalog, [{ id: 'core' }])
  await assert.rejects(manager.apply(plan, { confirm: plan.id, signal: AbortSignal.abort() }), { code: 'CANCELLED' })
  const bad = pack(flow)
  bad.files = {}
  await assert.rejects(install(manager, bad, 'flow'), { code: 'INVALID_RELEASE' })
  await assert.rejects(install(manager, pack(release('core', '1.2.0', { kind: 'kernel' }, 'bin/new')), 'core'),
    { code: 'VERSION_REUSED' })
  assert.throws(() => manager.plan(catalog, [{ id: 'core', verison: '1.2.0' }]), { code: 'INVALID_REQUEST' })
  assert.deepEqual(versions(manager), ['core@1.2.0'])
})
