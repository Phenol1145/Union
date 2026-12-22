import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

const script = fileURLToPath(new URL('../examples/start.mjs', import.meta.url))
for (const id of ['unidataengine', 'uniflowengine']) {
  test('standalone ' + id + ' runs a separately compiled plugin from an empty directory', { timeout: 10000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'union-host-'))
    const child = spawn(process.execPath, [script, id], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const exit = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })
    let error = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk })
    t.after(async () => {
      if (child.exitCode === null && !child.signalCode) child.kill()
      await exit
      await rmdir(cwd)
    })
    const line = await Promise.race([once(lines, 'line'), exit.then(() => { throw Error(error || 'early exit') })])
    assert.deepEqual(JSON.parse(line[0]), { host: id, result: id + ' says hello to Ada' })
    child.kill('SIGTERM')
    assert.deepEqual(await exit, [0, null])
    assert.deepEqual(await readdir(cwd), [])
  })
}
