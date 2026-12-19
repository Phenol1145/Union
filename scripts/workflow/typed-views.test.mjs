import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runPilot } from './typed-views.mjs'

const pin = (id, revision = '1') => ({ workspace: 'sample', id, revision })
function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'union-i1-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('one checked measurement feeds two independent offline views', async t => {
  const root = temp(t)
  const outDir = join(root, '交付')
  const result = await runPilot({ outDir })

  await t.test('crystal 8 and the ungranted twin stay hidden, and neither error fills the goal', () => {
    assert.deepEqual(result.hits, ['M1', 'M2', 'M3'])
    assert.deepEqual(result.accepted, ['M1'])
    assert.doesNotMatch(JSON.stringify(result), /"M[45]"/)
    const expected = { schema: pin('Torsion'), crystal: pin('7', '2') }
    assert.deepEqual(result.goals, [{ path: ['measurement'], expected }])
    assert.deepEqual(result.diagnostics, {
      missing: { code: 'INCOMPLETE', path: ['measurement'], expected },
      M2: { code: 'TYPE_MISMATCH', path: ['measurement', 'crystal'], expected: pin('7', '2'), actual: pin('7') },
      M3: { code: 'OUT_OF_RANGE', path: ['measurement', 'hundredths'], expected: '[-18000, 18000]', actual: 18100 },
    })
    assert.deepEqual(result.selected, pin('M1'))
    assert.deepEqual(result.checked, {
      toolchain: 'leanprover/lean4:v4.36.0', crystal: pin('7', '2'),
      hundredths: -4500, unit: '0.01 degree', goals: [],
    })
  })

  await t.test('the two reverse links survive an alias change, only the quiz moves to revision 2', () => {
    const uses = result.uses.map(u => [u.owner, u.occurrenceId, u.role, u.order])
    assert.deepEqual(uses, [[pin('quiz'), 'quiz-angle', 'measurement', 0], [pin('report'), 'report-angle', 'measurement', 0]])
    assert.deepEqual(result.after.original.map(u => u.owner), [pin('report')])
    assert.deepEqual(result.after.replacement.map(u => u.owner), [pin('quiz', '2')])
    assert.deepEqual(result.after.historical, result.uses)
    assert.deepEqual(result.after.pin, pin('M1', '2'))
    assert.equal(result.after.hundredths, 1234)
    assert.equal(result.after.aliasChanged, true)
    assert.notEqual(result.themes[0].accent, result.themes[1].accent)
  })

  await t.test('only the four files remain and all retain the signed value, unit and ordered atoms', () => {
    assert.deepEqual(readdirSync(root), ['交付'])
    const files = ['quiz.html', 'quiz.svg', 'report.html', 'report.svg']
    assert.deepEqual(readdirSync(outDir).sort(), files)
    for (const name of files) {
      const { angle, atoms, losses } = result.reopened[name]
      assert.equal(angle, '−45.00°')
      assert.equal(atoms, 'A–B–C–D')
      assert.deepEqual(losses, name === 'quiz.svg' ? ['quiz.expand'] : [])
      const file = readFileSync(join(outDir, name), 'utf8')
      assert.match(file, /晶体 7/)
      assert.match(file, /第 2 版/)
      assert.match(file, /A–B–C–D[\s\S]*−45\.00°/)
      assert.doesNotMatch(file, /<script|file:|https:|M[1-5]|workspace|current-measurement|field-\d|SENTINEL|12\.34°/)
      if (name === 'quiz.html') assert.match(file, /<details><summary>[^]*？[^]*<div class="answer">[^]*−45\.00°/)
      if (name === 'quiz.svg') assert.match(file, /class="question"[^]*class="answer"/)
    }
  })

  await t.test('an existing delivery is never overwritten by another trial', async () => {
    const saved = readFileSync(join(outDir, 'report.html'))
    await assert.rejects(runPilot({ outDir }), { code: 'EEXIST' })
    assert.deepEqual(readFileSync(join(outDir, 'report.html')), saved)
  })
})

test('headless command fails closed and cleans up if Lean cannot start', async t => {
  const root = temp(t)
  const entry = fileURLToPath(new URL('./typed-views.mjs', import.meta.url))
  await assert.rejects(promisify(execFile)(process.execPath, [entry, '--out', join(root, 'files')], {
    env: { ...process.env, PATH: '' },
  }), /KERNEL_UNAVAILABLE/)
  assert.deepEqual(readdirSync(root), [])
})
