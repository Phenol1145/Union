// Isolated process. Simulate abrupt exit after the registry switch, before the routing acknowledgement.
import { generateKeyPairSync, sign } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname } from 'node:path'
import { createPackageManager } from '@uni/gateway-packages'
import { createUpdater } from '@uni/gateway-packages/update'
import { release } from './fixtures.mjs'

const root = realpathSync(process.argv[2])
if (dirname(dirname(root)) !== realpathSync(tmpdir()) || basename(root) !== 'packages' ||
    !/^ug-packages-[a-zA-Z0-9]{6}$/.test(basename(dirname(root)))) throw Error('Expected a disposable package root')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const manager = createPackageManager({ root, keys: { test: publicKey } })
const { manifest, files, bytes } = release('gateway', '2.0.0', { host: 'unigateway' }, 'bin/unigateway.mjs',
  'console.log("gateway-2.0.0")')
const payload = JSON.stringify({ version: 1, packages: [{ manifest, files }] })
const bundle = {
  catalog: { publisher: 'test', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') },
  files: { [files[0].sha256]: bytes.toString('base64') },
}
const catalog = await manager.catalog(Buffer.from(JSON.stringify(bundle)))
const plan = manager.plan(catalog, [{ id: 'gateway' }])
const updater = createUpdater({
  manager, root,
  prepare: () => ({ drained: true }),
  probe: () => ({ ready: true, capabilities: true }),
  switch: () => process.exit(23),
  rollback: () => process.exit(24),
})
await updater.update(plan, { confirm: plan.id })
