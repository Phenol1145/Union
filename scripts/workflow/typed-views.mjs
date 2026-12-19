import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { reopenOffline } from '../../packages/uniengine/dist/product/docExport.js'
import contract from '../../docs/superpowers/specs/typed-views/measurement.json' with { type: 'json' }

const host = fileURLToPath(new URL('./typed-views.host.mjs', import.meta.url))
const names = ['quiz.html', 'quiz.svg', 'report.html', 'report.svg']

function readDelivery(root, files) {
  assert.deepEqual(readdirSync(root).sort(), names)
  const reopened = {}
  for (const name of names) {
    const { contentHash, losses } = files[name]
    const bytes = readFileSync(join(root, name))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), contentHash)
    const target = name.split('.')[1]
    const { values, answers } = reopenOffline({ target, content: bytes.toString('utf8') })
    const atoms = values.findIndex(([kind, value]) => kind === 'text' && value === contract.selection.atoms.join('–'))
    const angles = values.filter(([kind]) => kind === 'angle')
    assert.ok(atoms >= 0 && atoms < values.indexOf(angles[0]), 'Missing or misplaced atom sequence')
    assert.deepEqual(angles, [['angle', contract.expected.display]])
    assert.deepEqual(answers, name.startsWith('quiz.') ? [contract.expected.display] : [])
    assert.deepEqual(losses, name === 'quiz.svg' ? ['quiz.expand'] : [])
    reopened[name] = { atoms: values[atoms][1], angle: angles[0][1], losses, contentHash }
  }
  return reopened
}

/** Run with no output path to verify and discard, or publish the verified folder at a new location. */
export async function runPilot({ outDir } = {}) {
  const destination = outDir === undefined ? undefined : resolve(outDir)
  if (destination && lstatSync(destination, { throwIfNoEntry: false })) {
    throw Object.assign(new Error('输出路径已存在，请指定新目录。'), { code: 'EEXIST' })
  }
  const parent = destination ? dirname(destination) : tmpdir()
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.typed-views-'))
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [host, stage])
    // execFile completes after host exit. Remove SQLite and its sidecars before opening any file.
    rmSync(join(stage, 'source'), { recursive: true })
    const { files, ...report } = JSON.parse(stdout)
    assert.deepEqual(report.hits, contract.expected.visibleForCrystal)
    assert.deepEqual(report.accepted, contract.expected.accepted)
    assert.equal(report.diagnostics.missing.code, contract.expected.missing)
    for (const [id, code] of Object.entries(contract.expected.diagnostics)) {
      assert.equal(report.diagnostics[id].code, code)
    }
    const delivery = join(stage, 'files')
    const reopened = readDelivery(delivery, files)
    if (destination) renameSync(delivery, destination)
    return { ...report, reopened, outDir: destination }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string', short: 'o' } } })
  const outDir = values.out ?? join(tmpdir(), 'union-typed-views-' + randomUUID())
  console.log(JSON.stringify(await runPilot({ outDir }), null, 2))
}
