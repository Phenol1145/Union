import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validatePackages } from '@uni/platform-contracts'
import { resolve, removals, describe } from './plan.mjs'
import { check, freeze, releaseSource, verifyBytes } from './release.mjs'
import { openStore, verifySlot } from './store.mjs'

// The local administrator owns this instance. No plugin-supplied URLs, commands or lifecycle hooks.
export function createPackageManager({ root, source, keys, platform = process.platform + '-' + process.arch }) {
  const remote = releaseSource(source, keys)
  const store = openStore(root)
  const handles = new WeakMap()

  function issue(type, view, data) {
    handles.set(view, { type, data })
    return freeze(view)
  }

  function requireHandle(type, handle) {
    const token = handles.get(handle)
    check(token?.type === type, 'INVALID_HANDLE')
    return token.data
  }

  async function catalog(offline, { signal } = {}) {
    const release = await remote.catalog(offline, signal)
    return issue('catalog', { packages: release.packages }, release)
  }

  function plan(catalog, requests) {
    const { packages, files } = requireHandle('catalog', catalog)
    const { installed, generation } = store.read()
    const entries = resolve(installed, packages, requests, platform)
    return issue('plan', describe(installed, entries, false), { generation, entries, files, remove: false })
  }

  function planRemove(ids) {
    const { installed, generation } = store.read()
    const entries = removals(installed, ids, platform)
    return issue('plan', describe(installed, entries, true), { generation, entries, remove: true })
  }

  function verifyInstalled(id) {
    const entry = store.read().installed.find(p => p.manifest.id === id)
    check(entry, 'NOT_INSTALLED')
    verifySlot(store.folder(entry.slot), entry.files)
    return true
  }

  // A previous slot is already in the trusted registry. Verify it again and
  // feed its bytes through the ordinary download, digest and activation checks.
  function planRollback(id) {
    const { installed, generation } = store.read()
    const current = installed.find(p => p.manifest.id === id)
    check(current?.previous, 'NO_PREVIOUS')
    check(!current.pinned, 'PINNED')
    const { manifest, publisher, slot, files: descriptors } = current.previous
    validatePackages(installed.map(p => p === current ? manifest : p.manifest), { platform })
    const directory = store.folder(slot)
    verifySlot(directory, descriptors)
    const entries = [{ manifest, publisher, files: descriptors }]
    const view = describe(installed, entries, false)
    const files = Object.fromEntries(descriptors.map(file => [
      file.sha256, readFileSync(join(directory, file.path)).toString('base64'),
    ]))
    return issue('plan', view, { generation, entries, files, remove: false })
  }

  async function download(plan, { confirm, signal } = {}) {
    const data = requireHandle('plan', plan)
    check(confirm === plan.id, 'CONFIRMATION_REQUIRED')
    check(data.generation === store.read().generation, 'STALE_PLAN')
    check(!signal?.aborted, 'CANCELLED')
    const blobs = data.remove ? new Map() : await remote.download(data.files, data.entries, signal)
    return issue('download', { plan }, { ...data, blobs })
  }

  function verify(download) {
    const data = requireHandle('download', download)
    if (!data.remove) {
      for (const { files } of data.entries) {
        for (const file of files) verifyBytes(data.blobs.get(file.sha256), file)
      }
    }
    return issue('verified', { plan: download.plan }, data)
  }

  function stage(verified) {
    const { generation, entries, blobs, remove } = requireHandle('verified', verified)
    check(generation === store.read().generation, 'STALE_PLAN')
    const staged = remove ? entries : store.stage(entries, blobs, verified.plan.bytes)
    const slots = remove ? [] : staged.map(p => ({ id: p.manifest.id, directory: store.folder(p.slot) }))
    return issue('stage', { plan: verified.plan, slots }, { generation, staged, remove })
  }

  function activate(candidate) {
    const data = requireHandle('stage', candidate)
    const result = store.activate(data.generation, data.staged, data.remove)
    data.active = true
    return result
  }

  function discard(candidate) {
    const data = requireHandle('stage', candidate)
    check(!data.active, 'ALREADY_ACTIVE')
    handles.delete(candidate)
    return store.cleanup(data.remove ? [] : data.staged)
  }

  async function apply(plan, options) {
    const downloaded = await download(plan, options)
    check(!options?.signal?.aborted, 'CANCELLED')
    const candidate = stage(verify(downloaded))
    try { return activate(candidate) }
    catch (error) {
      discard(candidate)
      throw error
    }
  }

  function list({ withFiles = false } = {}) {
    return store.read().installed.map(({ manifest, publisher, slot, pinned, previous, files }) => ({
      manifest, publisher, pinned, directory: store.folder(slot), ...(withFiles ? {files} : {}),
      previous: previous && { manifest: previous.manifest, directory: store.folder(previous.slot), ...(withFiles ? {files: previous.files} : {}) },
    }))
  }

  function pin(id, version) {
    store.update(store.read().generation, installed => {
      const item = installed.find(p => p.manifest.id === id)
      check(item && (version === null || version === item.manifest.version), 'INVALID_REQUEST')
      item.pinned = version !== null
      return installed
    })
  }

  return {
    catalog, plan, planRemove, planRollback, verifyInstalled, download, verify,
    stage, activate, discard, apply, list, pin, close: store.close,
  }
}
