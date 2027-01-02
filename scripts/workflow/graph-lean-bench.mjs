// Usage: node scripts/workflow/graph-lean-bench.mjs [small=4] [rounds=3] [large=256]
// Only generated decimal indices enter the fixed theorem template. No graph input,
// user-supplied Lean source, external server, or existing build directory is used.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { spawnSync } from 'node:child_process'

const cwd = new URL('../../packages/type-kernel/', import.meta.url)
const pin = readFileSync(new URL('lean-toolchain', cwd), 'utf8').trim()
const header = 'import test.GraphBatch\nopen Union.GraphConstruction Union.GraphBatch\n'
const check = (i, value = i) =>
  `theorem check_${i} : Checks ${i} := share_inline (literal ${value}) duplicate\n`

function median(xs) {
  const sorted = [...xs].sort((a, b) => a - b)
  const m = Math.floor(xs.length / 2)
  return (sorted[m] + sorted[sorted.length - 1 - m]) / 2
}

export function benchmark(small = 4, rounds = 3, large = 256) {
  assert.ok(Number.isSafeInteger(small) && small >= 2 && small <= 32, 'small must be 2..32')
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 9, 'rounds must be 1..9')
  assert.ok(Number.isSafeInteger(large) && large >= small && large <= 4096, 'large must be small..4096')
  const start = performance.now()
  const dir = mkdtempSync(join(tmpdir(), 'union-graph-lean-'))
  try {
    const env = { ...process.env, ELAN_TOOLCHAIN: pin, ELAN_NO_NET: '1', LEAN_PATH: dir }
    function lean(args, input = '', reject = false) {
      const proc = spawnSync('lean', ['-j1', '-DwarningAsError=true', ...args], {
        cwd, env, input, encoding: 'utf8', timeout: 30000,
      })
      assert.ifError(proc.error)
      const message = proc.stdout + proc.stderr
      assert.equal(proc.status, reject ? 1 : 0, message)
      if (reject) assert.match(message, /Type mismatch[\s\S]*Checks 0/)
      return message.trim()
    }
    const version = lean(['--version'])
    assert.ok(version.includes('version ' + pin.split(':v')[1] + ','), version)
    const setup = performance.now()
    for (const name of ['Union/GraphConstruction', 'test/GraphBatch']) {
      mkdirSync(join(dir, name.split('/')[0]))
      lean(['-o', join(dir, name + '.olean'), name + '.lean'])
    }
    const compileMs = performance.now() - setup

    // Warm all paths once. The negative control must fail because it proves
    // a statement about the wrong constructor, not because an import failed.
    const decls = Array.from({ length: large }, (_, i) => check(i))
    const first = decls.slice(0, small)
    const cases = {
      importOnly: [header],
      separate: first.map(line => header + line),
      batch: [header + first.join('')],
      largeBatch: [header + decls.join('')],
    }
    lean(['--stdin'], header + check(0, 1), true)
    const keys = Object.keys(cases)
    const samples = Object.fromEntries(keys.map(key => [key, []]))
    for (let r = -1; r < rounds; r++) {
      // Rotate the first case each round to reduce order bias.
      for (let j = 0; j < keys.length; j++) {
        const key = keys[(j + r + 1) % keys.length]
        const before = performance.now()
        for (const input of cases[key]) lean(['--stdin'], input)
        if (r >= 0) samples[key].push(performance.now() - before)
      }
    }
    const ms = Object.fromEntries(keys.map(key => [key, median(samples[key])]))
    return {
      version, node: process.version, platform: process.platform, arch: process.arch,
      small, large, rounds, warmups: 1, negativeControlRejected: true,
      method: 'Serial Lean -j1 CLI wall time including process startup, imports, parsing, elaboration and kernel checks of share_inline applications. No proof search or graph traversal.',
      compileMs, samplesMs: samples, medianMs: ms,
      smallBatchSpeedup: ms.separate / ms.batch,
      largeBatchMsPerTheorem: ms.largeBatch / large,
      totalMs: performance.now() - start,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length > 3 || args.some(arg => !/^\d+$/.test(arg))) {
    throw new Error('Usage: graph-lean-bench.mjs [small] [rounds] [large]')
  }
  console.log(JSON.stringify(benchmark(...args.map(Number)), null, 2))
}
