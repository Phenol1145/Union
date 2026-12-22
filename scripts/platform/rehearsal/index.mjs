import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { backupLegacy, inventoryFiles, restoreLegacy } from '../../workflow/inspect-legacy-copy.mjs'
import { exerciseJobs } from './jobs.mjs'
import { baseline, loadLegacy, migrate, openWorkspace, seed, verifyCurrent, verifyOld } from './workspace.mjs'

export async function restoreBaseline(backup, destination, expected) {
  if (!(await lstat(backup)).isDirectory()) throw Error('UNSAFE_ENTRY')
  if (!isDeepStrictEqual(await inventoryFiles(join(backup, 'snapshot')), expected)) throw Error('BASELINE_MISMATCH')
  await restoreLegacy(backup, destination)
  assert.deepEqual(await inventoryFiles(destination), expected)
}

async function interrupt(root) {
  const nonce = randomUUID()
  await writeFile(join(root, 'nonce'), nonce, { flag: 'wx', mode: 0o600 })
  const child = fork(new URL('./interrupt.mjs', import.meta.url), [], {
    execArgv: [], env: { HOME: root }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 20000,
  })
  const ended = once(child, 'exit')
  child.send({ root, nonce })
  assert.deepEqual(await ended, [74, null])
}

export async function rehearse({ outDir, legacyRoot }) {
  await mkdir(outDir, { mode: 0o700 })
  const root = await realpath(outDir)
  const at = name => join(root, name)
  const write = report => writeFile(at('report.json'), JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
  let phase = 'baseline'
  try {
    const legacy = await loadLegacy(legacyRoot)
    await seed(at('original'), legacy)
    const original = await inventoryFiles(at('original'))
    await backupLegacy(at('original'), at('baseline'))
    await restoreBaseline(at('baseline'), at('preflight'), original)
    await verifyOld(at('preflight'), legacy)

    phase = 'upgrade'
    await restoreBaseline(at('baseline'), at('candidate'), original)
    const candidate = openWorkspace(at('candidate'))
    let choices, jobs
    try {
      choices = migrate(candidate)
      jobs = await exerciseJobs(at('candidate'), candidate)
    } finally { candidate.kernels.dispose() }

    phase = 'interrupt'
    await interrupt(root)
    // Reopen only the candidate. SQLite will discard the interrupted transaction before the backup.
    const resumed = openWorkspace(at('candidate'))
    try { verifyCurrent(resumed, choices) } finally { resumed.kernels.dispose() }
    const additions = await inventoryFiles(at('candidate'))
    const changed = new Map(additions.fileDigests)
    for (const [file, digest] of original.fileDigests) {
      if (file.endsWith('.um') || file.endsWith('.md')) assert.equal(changed.get(file), digest)
    }

    phase = 'preserve'
    await backupLegacy(at('candidate'), at('retained'))
    await restoreBaseline(at('retained'), at('recovered'), additions)
    await writeFile(at('verification.json'), JSON.stringify({ choices, jobs }), { flag: 'wx', mode: 0o600 })

    phase = 'rollback'
    await restoreBaseline(at('baseline'), at('restored'), original)
    // Exercising either runtime can modify metadata. Only writable siblings are ever opened by engines.
    await restoreBaseline(at('baseline'), at('legacy-check'), original)
    await verifyOld(at('legacy-check'), legacy)
    phase = 'recheck'
    await restoreBaseline(at('retained'), at('current-check'), additions)
    const current = openWorkspace(at('current-check'))
    try {
      verifyCurrent(current, choices)
      await exerciseJobs(at('current-check'), current, jobs)
    } finally { current.kernels.dispose() }
    assert.deepEqual(await inventoryFiles(at('restored')), original)
    assert.deepEqual(await inventoryFiles(at('original')), original)
    assert.deepEqual(await inventoryFiles(at('recovered')), additions)
    assert.deepEqual(await inventoryFiles(at('candidate')), additions)
    const pkg = async name => JSON.parse(await readFile(new URL('../../../packages/' + name + '/package.json',
      import.meta.url))).version
    const report = {
      status: 'verified', switchedDefault: false,
      versions: { baseline, node: process.version, platform: process.platform + '-' + process.arch,
        data: await pkg('uniengine'), flow: await pkg('uniflowengine'), gateway: await pkg('unigateway'),
        tensor: [1, 2], graph: ['r1', 'r2'] },
      files: { restored: original.fileDigests.length, retained: additions.fileDigests.length },
      faults: { interrupted: true, responseLost: true, stale: true },
      preserved: { drafts: 1, products: 2, receipts: 2, oldReader: true, orderedCells: true },
    }
    await write(report)
    return report
  } catch (error) {
    await write({ status: 'stopped', phase, switchedDefault: false }).catch(() => {})
    throw error
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { legacy: { type: 'string' }, out: { type: 'string' } } })
  if (!values.legacy) throw Error('Pass --legacy with a trusted, built 6e747ee checkout')
  const outDir = resolve(values.out ?? join(tmpdir(), 'union-e3-' + randomUUID()))
  try {
    console.log(JSON.stringify(await rehearse({ outDir, legacyRoot: resolve(values.legacy) }), null, 2))
    console.error('演练目录', outDir)
  } catch {
    console.error('演练停止。检查构建版本、空闲输出路径及报告中的阶段。')
    process.exitCode = 1
  }
}
