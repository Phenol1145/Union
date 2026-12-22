import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPackageManager } from '@uni/gateway-packages'

export function release(id, version = '1.0.0', overrides = {}, path = 'bin/entry.mjs', body = id + '@' + version) {
  const manifest = {
    schemaVersion: 1, id, version, kind: 'runtime', host: 'unidataengine',
    platforms: ['*'], dependencies: {}, conflicts: [], operations: [], ...overrides,
  }
  const bytes = Buffer.from(body)
  const file = { path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), executable: true }
  return { manifest, files: [file], bytes }
}

export function sandbox(t) {
  const directory = mkdtempSync(join(tmpdir(), 'ug-packages-'))
  const root = join(directory, 'packages')
  const managers = []
  t.after(() => {
    for (const manager of managers) manager.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  function pack(...releases) {
    const payload = JSON.stringify({ version: 1, packages: releases.map(({ manifest, files }) => ({ manifest, files })) })
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
    const catalog = { publisher: 'test', payload, signature }
    const files = Object.fromEntries(releases.map(r => [r.files[0].sha256, r.bytes.toString('base64')]))
    return { catalog, files }
  }
  function open(options = {}) {
    const manager = createPackageManager({ root, keys: { test: publicKey }, ...options })
    managers.push(manager)
    return manager
  }
  return { root, directory, pack, open }
}

export const offline = bundle => Buffer.from(JSON.stringify(bundle))
export const apply = (manager, plan) => manager.apply(plan, { confirm: plan.id })
export async function install(manager, bundle, id, options = {}) {
  const catalog = await manager.catalog(offline(bundle))
  return apply(manager, manager.plan(catalog, [{ id, ...options }]))
}

export async function server(t, handler) {
  const http = createServer(handler)
  await new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    http.closeAllConnections()
    http.close()
  })
  return 'http://127.0.0.1:' + http.address().port + '/releases/'
}
