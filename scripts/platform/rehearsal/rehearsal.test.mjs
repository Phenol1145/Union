import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inventoryFiles, backupLegacy } from '../../workflow/inspect-legacy-copy.mjs'
import { rehearse, restoreBaseline } from './index.mjs'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'union-upgrade-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return name => join(root, name)
}

test('不接受已有输出目录或与旧基线不匹配的构建', async t => {
  const path = await temporary(t)
  await mkdir(path('occupied'))
  await writeFile(path('occupied/keep'), 'original')
  await assert.rejects(rehearse({ outDir: path('occupied'), legacyRoot: path('invalid') }), { code: 'EEXIST' })
  assert.deepEqual(await readdir(path('occupied')), ['keep'])
  await assert.rejects(rehearse({ outDir: path('empty'), legacyRoot: new URL('../../../', import.meta.url).pathname }),
    /LEGACY_MISMATCH/)
  assert.deepEqual(JSON.parse(await readFile(path('empty/report.json'))),
    { status: 'stopped', phase: 'baseline', switchedDefault: false })
})

test('快照替换、侧写日志、符号链接以及已有还原目标均阻止交接', async t => {
  const path = await temporary(t)
  await mkdir(path('source'))
  await writeFile(path('source/note'), 'before')
  const expected = await inventoryFiles(path('source'))
  await backupLegacy(path('source'), path('valid'))
  await restoreBaseline(path('valid'), path('output'), expected)
  await assert.rejects(restoreBaseline(path('valid'), path('output'), expected), { code: 'EEXIST' })
  await writeFile(path('source/note'), 'after')
  await backupLegacy(path('source'), path('other'))
  await assert.rejects(restoreBaseline(path('other'), path('refused'), expected), /BASELINE_MISMATCH/)
  await assert.rejects(readdir(path('refused')), { code: 'ENOENT' })
  await writeFile(path('source/tasks.sqlite-wal'), 'pending')
  await assert.rejects(backupLegacy(path('source'), path('unsafe')), /DATABASE_SIDECAR/)
  await symlink(path('valid'), path('link'), 'dir')
  await assert.rejects(restoreBaseline(path('link'), path('unsafe'), expected), /UNSAFE_ENTRY/)
  assert.equal(await readFile(path('output/note'), 'utf8'), 'before')
})

test('在真实旧构建创建的副本中断升级，核对图、张量、草稿、制品、回执与原始文件',
  { skip: process.env.UNION_LEGACY_ROOT ? false : 'Set UNION_LEGACY_ROOT to a trusted 6e747ee build' }, async t => {
    const path = await temporary(t)
    const report = await rehearse({ outDir: path('trial'), legacyRoot: process.env.UNION_LEGACY_ROOT })
    const state = rel => inventoryFiles(path('trial/' + rel))
    assert.deepEqual(await state('original'), await state('restored'))
    assert.deepEqual(await state('original'), await state('baseline/snapshot'))
    assert.deepEqual(await state('retained/snapshot'), await state('recovered'))
    assert.notDeepEqual(await state('original'), await state('recovered'))
    assert.equal(report.status, 'verified')
    assert.equal(report.switchedDefault, false)
    assert.deepEqual(report.versions.tensor, [1, 2])
    assert.deepEqual(report.versions.graph, ['r1', 'r2'])
    assert.deepEqual(report.faults, { interrupted: true, responseLost: true, stale: true })
    assert.equal(report.preserved.receipts, 2)
    assert.equal(report.preserved.drafts, 1)
    assert.equal(report.preserved.products, 2)
    assert.deepEqual(JSON.parse(await readFile(path('trial/report.json'))), report)
    assert.doesNotMatch(JSON.stringify(report), /\/Users\/|\/var\/|hidden-|pending-|\.sqlite|\.um"/)
  })
