import assert from 'node:assert/strict'
import test from 'node:test'
import { probeFaults } from './typed-faults.mjs'

const expected = {
  offline: { blocked: true, code: 'KERNEL_UNAVAILABLE', registered: 0 },
  cycle: { blocked: true, code: 'CYCLIC_REFERENCE', reads: 2 },
  plugin: { blocked: true, code: 'MOUNT_FAILED', proposals: 0 },
  revoked: { blocked: true, code: 'ACCESS_REVOKED', reads: 1, exportCode: 'EXPORT_DENIED' },
}

test('faults return only the expected refusal codes and bounded counts', async () => {
  const result = await probeFaults()
  assert.deepEqual(result, expected)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), expected)
})

test('concurrent probes keep the caller’s executable path and DOM globals intact', async () => {
  const { PATH } = process.env
  const { document, window } = globalThis
  const runs = [probeFaults(), probeFaults()]
  assert.equal(process.env.PATH, PATH)
  assert.deepEqual(await Promise.all(runs), [expected, expected])
  assert.equal(process.env.PATH, PATH)
  assert.equal(globalThis.document, document)
  assert.equal(globalThis.window, window)
})
