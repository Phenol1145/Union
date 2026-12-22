import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const manifest = JSON.parse(await readFile(new URL('../../packages/uniengine/package.json', import.meta.url)))

test('both data package names expose the same runtime, including every legacy entry point', async () => {
  assert.equal(manifest.name, '@uni/unidataengine')
  const paths = ['', '/map', '/dataset', '/agents', '/ptc', '/fsm', '/vault', '/cards', '/db',
    '/gateway', '/gateway/server', '/gateway/extend', '/pointer', '/cache', '/server', '/kernels',
    '/kernels/pointer', '/quote', '/office', '/product', '/unidit', '/materials', '/lab', '/design',
    '/manager', '/storage', '/search', '/time', '/chem']
  for (const path of paths) {
    const legacy = await import('@uni/uniengine' + path)
    const data = await import('@uni/unidataengine' + path)
    assert.deepEqual(Object.keys(legacy), Object.keys(data), path)
    for (const key of Object.keys(data)) assert.equal(legacy[key], data[key], path + '.' + key)
  }
  const { UniGateway } = await import('@uni/uniengine/gateway')
  const gateway = new UniGateway()
  const modern = await import('@uni/unidataengine')
  assert.ok(gateway instanceof modern.UniGateway)
  assert.equal(modern.GatewayServer.startUniDataEngineServer, modern.GatewayServer.startUniEngineServer)
  assert.equal(typeof modern.GatewayServer.startUniDataEngineServer, 'function')
})
