import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const data = 'unidataengine'
export const flow = 'uniflowengine'

function runtime(id, version) {
  return { schemaVersion: 1, kind: 'runtime', id, host: id, version, platforms: ['*'],
    dependencies: {}, conflicts: [], operations: [] }
}

export function deployment(id) {
  const method = id === data ? 'edit' : 'run'
  const provider = 'demo.' + id
  const manifest = {
    ...runtime(provider, '1.0.0'), host: id, kind: 'plugin',
    operations: [{
      id: method + '.v1', contractVersion: '1.0.0', ns: 'demo', method, permissions: ['read'],
      entries: ['workflow'], mode: 'sync', provider, input: { type: 'object', properties: {} },
      output: { type: 'string' },
    }],
  }
  return { id, approved: [manifest], autoStart: true }
}

export function environment(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-console-'))
  const stateDir = join(dir, 'state')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const packages = []
  const files = {}
  for (const id of [data, flow]) for (const version of ['1.0.0', '2.0.0']) {
    const bytes = Buffer.from('export function createPlugins({approved,options}) {' +
      'if(!options.dataRoot) throw Error("missing data root");' +
      'return approved.map(manifest=>({manifest,setup:()=>()=>' + JSON.stringify(version) + '}))}\n' +
      'export function probe(){return {library:true}}')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const file = { executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }
    packages.push({ manifest: runtime(id, version), files: [file] })
    files[sha256] = bytes.toString('base64')
  }
  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const bytes = Buffer.from(JSON.stringify({ catalog: { publisher: 'test', payload, signature }, files }))
  const config = {
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [deployment(data), deployment(flow)], offline: join(dir, 'bundle.json'),
  }
  const configFile = join(dir, 'config.json')
  writeFileSync(configFile, JSON.stringify(config))
  writeFileSync(config.offline, bytes)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, stateDir, configFile, config, bytes }
}
