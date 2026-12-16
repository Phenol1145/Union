/** Version 1 exposes one bounded preview. Only the host resolves an ID to data. */
export type Capability = 'selection.emit' | 'task.observe'
export type TaskState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export interface ViewInput {
  title: string
  items: { id: string; label: string }[]
}
export interface Selection {
  id: string
}
export interface ViewManifest {
  id: string
  version: string
  apiVersion: 1
  entry: string
  sha256: string
  input: 'catalog.v1'
  output: 'selection.v1'
  capabilities: Capability[]
}

/** Created by the host's installation policy, never by the view. */
export interface Approval {
  id: string
  version: string
  sha256: string
  allow: readonly Capability[]
}

export interface ViewApi {
  select(id: string): void
  observeTask(listener: (state: TaskState) => void): () => void
}

export type MountView = (root: HTMLElement, input: ViewInput, api: ViewApi) => () => void

export function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function validateManifest(raw: unknown): ViewManifest {
  if (!record(raw, ['id', 'version', 'apiVersion', 'entry', 'sha256', 'input', 'output', 'capabilities'])) {
    throw new Error('INVALID_MANIFEST')
  }
  const { id, version, apiVersion, entry, sha256, input, output, capabilities } = raw
  if (apiVersion !== 1) throw new Error('INCOMPATIBLE_API')
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(id) || id.length > 100 ||
      typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
      typeof entry !== 'string' || !/^[a-zA-Z][\w-]*\.js$/.test(entry) ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      input !== 'catalog.v1' || output !== 'selection.v1') throw new Error('INVALID_MANIFEST')
  if (!Array.isArray(capabilities) || new Set(capabilities).size !== capabilities.length ||
      !capabilities.every(c => c === 'selection.emit' || c === 'task.observe')) {
    throw new Error('INVALID_CAPABILITY')
  }
  return { id, version, apiVersion, entry, sha256, input, output, capabilities: [...capabilities] }
}

export function validateInput(raw: unknown): ViewInput {
  if (!record(raw, ['title', 'items']) || typeof raw.title !== 'string' || raw.title.length > 256 ||
      !Array.isArray(raw.items) || raw.items.length > 200) throw new Error('INVALID_INPUT')
  const ids = new Set<string>()
  const items = Array.from(raw.items, item => {
    if (!record(item, ['id', 'label']) || typeof item.id !== 'string' || !item.id.trim() ||
        item.id.length > 256 || ids.has(item.id) || typeof item.label !== 'string' ||
        item.label.length > 2048) throw new Error('INVALID_INPUT')
    ids.add(item.id)
    return { id: item.id, label: item.label }
  })
  return { title: raw.title, items }
}

/** The resource loader supplies a local bundle as text. No network requests or imports here. */
export async function authorizeView(raw: unknown, source: string, approval: Approval): Promise<ViewManifest> {
  const manifest = validateManifest(raw)
  if (approval.id !== manifest.id || approval.version !== manifest.version ||
      approval.sha256 !== manifest.sha256) throw new Error('UNAPPROVED_VIEW')
  if (!manifest.capabilities.every(cap => approval.allow.includes(cap))) throw new Error('CAPABILITY_DENIED')
  if (typeof source !== 'string' || !source || source.length > 2_000_000) throw new Error('INVALID_SOURCE')
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  const digest = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
  if (digest !== manifest.sha256) throw new Error('INTEGRITY_MISMATCH')
  return manifest
}
