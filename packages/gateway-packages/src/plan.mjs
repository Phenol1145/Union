import { randomUUID } from 'node:crypto'
import { validatePackages } from '@uni/platform-contracts'
import { check, freeze, MAX_BYTES } from './release.mjs'

function latest(a, b) {
  const left = a.manifest.version.split('.').map(Number)
  const right = b.manifest.version.split('.').map(Number)
  return right[0] - left[0] || right[1] - left[1] || right[2] - left[2]
}

export function resolve(installed, catalog, requests, platform) {
  check(Array.isArray(requests) && requests.length, 'INVALID_REQUEST')
  const current = new Map(installed.map(p => [p.manifest.id, p]))
  const wanted = new Map()
  for (const request of requests) {
    check(request && Object.keys(request).every(k => ['id', 'version', 'repair'].includes(k)), 'INVALID_REQUEST')
    const { id, version, repair = false } = request
    check(!wanted.has(id) && typeof id === 'string' && typeof repair === 'boolean', 'INVALID_REQUEST')
    const old = current.get(id)
    if (old?.pinned) check(version === undefined || version === old.manifest.version, 'PINNED')
    if (repair) check(old && (version === undefined || version === old.manifest.version), 'INVALID_REQUEST')
    wanted.set(id, { version: repair ? old.manifest.version : version, repair })
  }

  // Prefer the installed dependency. A requested package instead prefers its newest compatible release.
  const candidates = new Map()
  for (const entry of [...catalog].sort(latest)) {
    const { id, version, platforms } = entry.manifest
    if (!platforms.includes('*') && !platforms.includes(platform)) continue
    const old = current.get(id)
    if (old?.pinned && version !== old.manifest.version) continue
    if (wanted.get(id)?.version !== undefined && wanted.get(id).version !== version) continue
    if (!candidates.has(id)) candidates.set(id, [])
    candidates.get(id).push(entry)
  }
  const related = new Set(wanted.keys())
  for (const id of related) {
    for (const entry of candidates.get(id) ?? []) {
      for (const dep of Object.keys(entry.manifest.dependencies)) related.add(dep)
    }
  }
  for (const [id, old] of current) {
    if (!wanted.has(id)) {
      const alternatives = related.has(id) ? candidates.get(id) ?? [] : []
      candidates.set(id, [old, ...alternatives.filter(p => p.manifest.version !== old.manifest.version)])
    }
  }

  // Ask the shared contract validator about each complete assignment. Bound work on adversarial graphs.
  const selected = new Map()
  let budget = 10000
  function choose(pending) {
    check(--budget >= 0 && selected.size <= 512, 'RESOLUTION_LIMIT')
    const id = pending.find(key => !selected.has(key))
    if (id === undefined) {
      try {
        return validatePackages([...selected.values()].map(p => p.manifest), { platform })
          .map(m => selected.get(m.id))
      } catch (error) {
        if (error.code !== 'CONFLICT') throw error
        return
      }
    }
    for (const entry of candidates.get(id) ?? []) {
      selected.set(id, entry)
      const result = choose([...pending, ...Object.keys(entry.manifest.dependencies)])
      if (result) return result
      selected.delete(id)
    }
  }
  const result = choose([...new Set([...wanted.keys(), ...current.keys()])])
  check(result, 'CONFLICT')
  return result.filter(entry => {
    const { id, version } = entry.manifest
    const old = current.get(id)
    if (!old || old.manifest.version !== version) return true
    // Never substitute different files under an already published version.
    check(old.publisher === entry.publisher && JSON.stringify(old.manifest) === JSON.stringify(entry.manifest)
      && JSON.stringify(old.files) === JSON.stringify(entry.files), 'VERSION_REUSED')
    return wanted.get(id)?.repair
  })
}

export function removals(installed, ids, platform) {
  check(Array.isArray(ids) && ids.length, 'INVALID_REQUEST')
  const removing = installed.filter(p => ids.includes(p.manifest.id))
  check(removing.length === ids.length, 'INVALID_REQUEST')
  check(!removing.some(p => p.pinned), 'PINNED')
  validatePackages(installed.filter(p => !removing.includes(p)).map(p => p.manifest), { platform })
  return removing
}

export function describe(installed, entries, remove) {
  const permissions = new Set()
  let bytes = 0
  const changes = entries.map(({ manifest, files, publisher }) => {
    const { id, version, dependencies, host, kind, operations } = manifest
    const from = installed.find(p => p.manifest.id === id)?.manifest.version ?? null
    const requested = [...new Set(operations.flatMap(op => op.permissions))].sort()
    if (!remove) {
      for (const file of files) bytes += file.size
      for (const grant of requested) permissions.add(grant)
    }
    return { id, from, to: remove ? null : version, kind, host, publisher, dependencies, permissions: requested }
  })
  check(bytes <= MAX_BYTES, 'SIZE_LIMIT')
  const affected = new Set(changes.map(change => change.id))
  for (const id of affected) {
    for (const { manifest } of installed) {
      if (Object.hasOwn(manifest.dependencies, id)) affected.add(manifest.id)
    }
  }
  return freeze({ id: randomUUID(), changes, affected: [...affected], permissions: [...permissions].sort(), bytes })
}
