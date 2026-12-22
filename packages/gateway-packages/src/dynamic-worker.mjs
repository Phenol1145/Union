// One request from the local host, no listener, credentials or executable plugin hooks.
// Only UniGateway opens the registry, creates plans and issues staging signatures.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createPackageManager } from './index.mjs'
import { createUpdater, recoverLocal } from './update.mjs'
import { check, MAX_BYTES } from './release.mjs'
import {
  authorizeDynamicPackage, verifyDynamicPackageAssets, verifySignedDynamicCatalog,
} from '../../view-sdk/dist/dynamicPackage.js'

const issuer = 'union.host-local-staging'
const limit = Math.ceil(MAX_BYTES * 4 / 3) + 12 * 1024 ** 2

async function readRequest() {
  let size = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    size += chunk.length
    check(size <= limit, 'SIZE_LIMIT')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function verifyRequest(req, current, privateKey) {
  const { catalog, key, id, version, approval, hostApiVersion } = req
  check(catalog && key && req.assets && approval, 'INVALID_REQUEST')
  const trusted = typeof key === 'string' ? key : new Uint8Array(Buffer.from(key.bytes, 'base64'))
  const verified = await verifySignedDynamicCatalog(catalog, new Map([[catalog.publisher, trusted]]), {hostApiVersion})
  const selected = verified.packages.find(p => p.manifest.id === id && p.manifest.version === version)
  check(selected, 'NOT_FOUND')
  const manifest = selected.manifest
  if (current) {
    const previous = JSON.parse(readFileSync(join(current.directory, 'manifest.json'), 'utf8'))
    check(previous.issuer === manifest.issuer, 'FORGED_ISSUER')
  }
  const assets = new Map()
  for (const file of selected.files) {
    const raw = req.assets[file.sha256]
    check(typeof raw === 'string', 'INVALID_RELEASE')
    const bytes = Buffer.from(raw, 'base64')
    check(bytes.toString('base64') === raw, 'INVALID_RELEASE')
    assets.set(file.path, bytes)
  }
  await verifyDynamicPackageAssets(manifest, assets, selected.files)
  await authorizeDynamicPackage(manifest, assets.get(manifest.entry).toString('utf8'), approval, {hostApiVersion})

  const body = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  const sha256 = createHash('sha256').update(body).digest('hex')
  const files = [{path:'manifest.json', size:body.length, sha256}]
  const blobs = { [sha256]:body.toString('base64') }
  for (const file of selected.files) {
    if (file.path === 'manifest.json') continue
    files.push({path:file.path, size:file.size, sha256:file.sha256})
    blobs[file.sha256] = req.assets[file.sha256]
  }
  const slot = {schemaVersion:1, id, version, kind:'frontend', host:'unigateway',
    platforms:['*'], dependencies:{}, conflicts:[], operations:[]}
  const payload = JSON.stringify({version:1, packages:[{manifest:slot, files}]})
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  return Buffer.from(JSON.stringify({catalog:{publisher:issuer, payload, signature},files:blobs}))
}

async function transact(req) {
  const {root, op, id, expectedDirectory} = req
  const readOnly = op === 'list' || op === 'recover'
  check(req.protocol === 1 && typeof root === 'string' && isAbsolute(root), 'INVALID_REQUEST')
  check(readOnly || (['install','update','rollback','uninstall'].includes(op) && typeof id === 'string'), 'INVALID_REQUEST')
  const {publicKey, privateKey} = generateKeyPairSync('ed25519')
  const manager = createPackageManager({ root, keys:{[issuer]:publicKey.export({type:'spki',format:'pem'})} })
  try {
    const recovery = recoverLocal(root)
    const snapshot = () => manager.list({withFiles:true}).filter(
      p => p.manifest.host === 'unigateway' && p.manifest.kind === 'frontend')
    const current = () => snapshot().find(p => p.manifest.id === id)
    let result = {retained:[]}
    if (!readOnly) {
      const previous = current()
      check((previous?.directory ?? null) === expectedDirectory, 'STALE_PLAN')
      check(op === 'install' || previous, 'NOT_INSTALLED')
      if (previous && (op === 'install' || op === 'update')) manager.verifyInstalled(id)
      let plan
      if (op === 'uninstall') plan = manager.planRemove([id])
      else if (op === 'rollback') plan = manager.planRollback(id)
      else {
        const bytes = await verifyRequest(req, previous, privateKey)
        const catalog = await manager.catalog(bytes)
        plan = manager.plan(catalog, [{id,version:req.version}])
      }
      // The consent decision is tied to the exact slot observed before requesting it.
      check((current()?.directory ?? null) === expectedDirectory, 'STALE_PLAN')
      // An identical explicitly requested reinstall is a no-op. plan() has already
      // rejected different bytes bearing the old version.
      if (op === 'install' && previous && !plan.changes.length) {
        return {ok:true, protocol:1, entries:snapshot(), retained:[], recovery}
      }
      check(plan.changes.length === 1 && plan.changes[0].id === id &&
        plan.changes[0].kind === 'frontend' && plan.changes[0].host === 'unigateway', 'INVALID_REQUEST')
      if (op === 'update') {
        const interrupt = phase => check(req.simulateInterruptAt !== phase, 'INTERRUPTED_UPDATE')
        const updater = createUpdater({
          manager, root,
          prepare: async () => { interrupt('prepare'); return {drained:true} },
          probe: async () => { interrupt('probe'); return {ready:true,capabilities:true} },
          switch: async () => { interrupt('switch'); interrupt('after-activate-before-complete') },
          rollback: async () => {},
        })
        result = await updater.update(plan, {confirm:plan.id})
      } else {
        result = await manager.apply(plan, {confirm:plan.id})
      }
    }
    return {ok:true, protocol:1, entries:snapshot(), retained:result.retained, recovery}
  } finally { manager.close() }
}

try {
  process.stdout.write(JSON.stringify(await transact(await readRequest())))
} catch (err) {
  const error = /^[A-Z][A-Z0-9_]{1,63}$/.test(err?.code) ? err.code : 'INVALID_REQUEST'
  process.stdout.write(JSON.stringify({ok:false,protocol:1,error}))
}
