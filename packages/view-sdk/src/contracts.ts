/** Version 1 exposes one bounded preview. Only the host resolves an ID to data. */
export type Capability = 'selection.emit' | 'edit.emit' | 'task.observe'
export type TaskState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export interface ViewInput {
  title: string
  items: { id: string; label: string }[]
}
export interface Selection {
  id: string
}
export interface Edit extends Selection {
  text: string
}
export interface ViewManifest {
  id: string
  version: string
  apiVersion: 1
  entry: string
  sha256: string
  input: 'catalog.v1'
  output: 'selection.v1' | 'edit.v1'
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
  /** Propose replacement text for the current selection. Only the host can commit it. */
  edit(id: string, text: string): void
  observeTask(listener: (state: TaskState) => void): () => void
}

export type MountView = (root: HTMLElement, input: ViewInput, api: ViewApi) => () => void

export function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  return Reflect.ownKeys(value).length === keys.length && keys.every(key => {
    const prop = Object.getOwnPropertyDescriptor(value, key)
    return prop?.enumerable && 'value' in prop
  })
}

export type BlockCapability = 'selection.emit' | 'edit.propose' | 'action.request'
export interface BlockManifest extends Omit<ViewManifest, 'apiVersion' | 'input' | 'output' | 'capabilities'> {
  apiVersion: 2
  input: 'code.v2' | 'table.v2'
  output: 'proposal.v2'
  capabilities: BlockCapability[]
}

export interface BlockApproval extends Omit<Approval, 'allow'> {
  apiVersion: 2
  input: BlockManifest['input']
  allow: readonly BlockCapability[]
}

function manifestFields(raw: unknown, expected: 1 | 2) {
  if (!record(raw, ['id', 'version', 'apiVersion', 'entry', 'sha256', 'input', 'output', 'capabilities'])) {
    throw new Error('INVALID_MANIFEST')
  }
  const { id, version, apiVersion, entry, sha256, input, output, capabilities } = raw
  if (apiVersion !== expected) throw new Error('INCOMPATIBLE_API')
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(id) || id.length > 100 ||
      typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
      typeof entry !== 'string' || !/^[a-zA-Z][\w-]*\.js$/.test(entry) ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('INVALID_MANIFEST')
  if (!Array.isArray(capabilities) || capabilities.length > 3 ||
      Reflect.ownKeys(capabilities).length !== capabilities.length + 1) throw new Error('INVALID_CAPABILITY')
  const declared: unknown[] = []
  for (let i = 0; i < capabilities.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(capabilities, i)
    if (!prop?.enumerable || !('value' in prop) || declared.includes(prop.value)) throw new Error('INVALID_CAPABILITY')
    declared.push(prop.value)
  }
  return { id, version, entry, sha256, input, output, capabilities: declared }
}

export function validateManifest(raw: unknown): ViewManifest {
  const { input, output, capabilities, ...common } = manifestFields(raw, 1)
  if (input !== 'catalog.v1' || (output !== 'selection.v1' && output !== 'edit.v1')) throw new Error('INVALID_MANIFEST')
  if (!capabilities.every((c): c is Capability => c === 'selection.emit' || c === 'edit.emit' || c === 'task.observe') ||
      capabilities.includes('edit.emit') !== (output === 'edit.v1') ||
      (output === 'edit.v1' && !capabilities.includes('selection.emit'))) {
    throw new Error('INVALID_CAPABILITY')
  }
  return { ...common, apiVersion: 1, input, output, capabilities }
}

export function validateBlockManifest(raw: unknown): BlockManifest {
  const { input, output, capabilities, ...common } = manifestFields(raw, 2)
  if ((input !== 'code.v2' && input !== 'table.v2') || output !== 'proposal.v2') {
    throw new Error('INVALID_MANIFEST')
  }
  if (!capabilities.every((c): c is BlockCapability =>
    c === 'selection.emit' || c === 'edit.propose' || c === 'action.request')) {
    throw new Error('INVALID_CAPABILITY')
  }
  return { ...common, apiVersion: 2, input, output, capabilities }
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

/** Check integrity before presenting a review prompt, and again immediately before mounting. */
export async function verifySource(source: string, sha256: string): Promise<void> {
  if (typeof source !== 'string' || !source || source.length > 2_000_000) throw new Error('INVALID_SOURCE')
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  const digest = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
  if (digest !== sha256) throw new Error('INTEGRITY_MISMATCH')
}

/** The resource loader supplies a local bundle as text. No network requests or imports here. */
export async function authorizeView(raw: unknown, source: string, approval: Approval): Promise<ViewManifest> {
  const manifest = validateManifest(raw)
  return verifyBundle(manifest, source, approval)
}

export async function authorizeBlock(raw: unknown, source: string, approval: BlockApproval): Promise<BlockManifest> {
  const manifest = validateBlockManifest(raw)
  if (approval.apiVersion !== 2 || approval.input !== manifest.input) throw new Error('UNAPPROVED_VIEW')
  return verifyBundle(manifest, source, approval)
}

async function verifyBundle<T extends ViewManifest | BlockManifest>(manifest: T, source: string,
  approval: Omit<Approval, 'allow'> & { allow: readonly string[] }): Promise<T> {
  if (approval.id !== manifest.id || approval.version !== manifest.version ||
      approval.sha256 !== manifest.sha256) throw new Error('UNAPPROVED_VIEW')
  if (!Array.isArray(approval.allow) || !manifest.capabilities.every(cap => approval.allow.includes(cap))) throw new Error('CAPABILITY_DENIED')
  await verifySource(source, manifest.sha256)
  return manifest
}
