// I4 operates exclusively on a new synthetic workspace. No production path or discovery switch.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual as equal, parseArgs } from 'node:util'
import { TypedRollout } from '../../packages/uniengine/dist/unidit/index.js'
import { backupLegacy, restoreLegacy as restoreCopy } from './inspect-legacy.mjs'
import { inventoryFiles } from './inspect-legacy-copy.mjs'
import { current, seedLegacy, reopenLegacy } from './typed-rollback.fixture.mjs'
import { upgrade, verifyDowngrade, verifyPreserved } from './typed-rollback-editor.mjs'
import { probeFaults } from './typed-faults.mjs'

import { baselineDigest, inventory, probeToolchain, resolveTypedFeatures, restoreLegacy, typedCapabilities } from './typed-rollback.mjs'

// Compare against the independent pre-upgrade inventory, not just the archive's own manifest.
export async function restoreChecked({ directory, destination, original }) {
  if (!(await lstat(directory)).isDirectory()) throw new Error('UNSAFE_ENTRY')
  if (!equal(await inventory(join(directory, 'snapshot')), original)) throw new Error('BASELINE_MISMATCH')
  await restoreCopy(directory, destination)
  const restored = await inventory(destination)
  if (!equal(restored, original)) throw new Error('RESTORE_MISMATCH')
  return restored
}

function requireClear({ semantics: report }) {
  if (report.catalog !== 'populated' || report.missing.length || report.review.length || report.irreversible.length) {
    throw new Error('REVIEW_REQUIRED')
  }
}

function compare(original, upgraded) {
  requireClear(upgraded)
  const old = new Map(original.fileDigests)
  const next = new Map(upgraded.fileDigests)
  const changed = [...old.keys()].filter(name => old.get(name) !== next.get(name))
  assert.deepEqual(changed.sort(), ['.unimap/kernels.db', 'UniDit/types/sample.ud', 'UniMap/node-types.umt'])
  for (const file of changed) assert.ok(next.has(file))
  for (const key of ['graph', 'templates', 'maps']) assert.deepEqual(upgraded.semantics[key], original.semantics[key])
  const registry = inv => inv.semantics.types.filter(item => item.format === 'registry')
  assert.deepEqual(registry(upgraded), registry(original))
  return { original: old.size, changed: changed.length, added: next.size - old.size }
}

export async function runRollback({ outDir, legacy = current }) {
  await mkdir(outDir, { mode: 0o700 })
  const root = await realpath(outDir)
  const path = name => join(root, name)
  const staged = path('staged')
  const workspace = join(staged, 'workspace')
  const requested = { 'editor.shared': true, 'graph.revisions': true, 'views.template': true, 'export.html': true }
  const features = resolveTypedFeatures(requested, typedCapabilities(probeToolchain()))
  const rollout = new TypedRollout(workspace, features)
  const write = report => writeFile(path('report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  let phase = 'inventory'
  try {
    const ids = await seedLegacy(path('original'), legacy)
    const original = await inventory(path('original'))
    requireClear(original)
    const backup = { directory: path('baseline'), original }
    phase = 'preflight'
    await backupLegacy(path('original'), backup.directory)
    await restoreChecked({ ...backup, destination: path('preflight') })
    await reopenLegacy(path('preflight'), ids, legacy)

    phase = 'upgrade'
    await mkdir(staged)
    await restoreChecked({ ...backup, destination: workspace })
    const { revision, interrupted } = await upgrade(staged, rollout, ids)
    const files = compare(original, await inventory(workspace))

    // No open writer while copying. Include the extension's local profile and published files.
    phase = 'preserve'
    const additions = await inventoryFiles(staged)
    await backupLegacy(staged, path('retained'))
    await restoreCopy(path('retained'), path('preserved'))
    assert.deepEqual(await inventoryFiles(path('preserved')), additions)
    await verifyPreserved(path('preserved'), workspace, revision)

    phase = 'downgrade'
    rollout.downgrade()
    const enabled = await verifyDowngrade(staged, rollout, ids, revision)
    const after = await inventoryFiles(staged)
    if (!equal(after, additions)) throw new Error('DOWNGRADE_MUTATED')
    const downgrade = { persistentChanges: 0, enabled }
    phase = 'faults'
    const faults = await probeFaults()
    faults.interrupted = interrupted

    phase = 'restore'
    const restored = await restoreLegacy({
      path: backup.directory, workspace, scratch: root, baselineDigest: baselineDigest(original),
    })
    assert.equal(restored.ok, true)
    assert.equal(restored.compare.restored.cards, true)
    assert.equal(restored.compare.upgraded.cards, true)
    assert.equal(restored.compare.restored.semantics, true)
    // Older readers can initialize data. Give them a sibling, never the verified restoration itself.
    await restoreChecked({ ...backup, destination: path('legacy-reader') })
    await reopenLegacy(path('legacy-reader'), ids, legacy)
    assert.deepEqual(await inventory(path('original')), original)
    assert.deepEqual(await inventory(path('rollback/restored')), original)
    const report = {
      status: 'verified', switchedDefault: false, files: { ...files, restored: restored.fileDigests.length },
      legacy: { before: true, after: true, cardMapping: true, graph: true },
      downgrade, faults, preserved: { draft: true, revision: true, instance: true, html: true },
    }
    await write(report)
    return report
  } catch (error) {
    // Keep the failed run and both snapshots for inspection. Do not serialize arbitrary paths or payloads.
    await write({ status: 'stopped', phase, switchedDefault: false }).catch(() => {})
    throw error
  } finally {
    rollout.downgrade()
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  const outDir = resolve(values.out ?? join(tmpdir(), 'union-rollback-' + randomUUID()))
  try {
    const report = await runRollback({ outDir })
    console.log(JSON.stringify(report, null, 2))
    console.error('演练目录', outDir)
  } catch (error) {
    console.error(error.code === 'EEXIST' ? '输出目录已存在，请指定新目录。' : '演练未通过，检查输出目录及 report.json 中的阶段。')
    process.exitCode = 1
  }
}
