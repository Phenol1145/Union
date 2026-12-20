import { compileBlock, renderDoc, type BlockRegistry, type BlockPin, type DocNode, type Proposal } from '@uni/presentation'
import { readSnapshot, type Snapshot } from '@uni/unidataset/medium'
import { authorizeBlock, record, type BlockApproval, type BlockCapability } from './contracts.js'

export type BlockScope = Readonly<{ documentId: string; revision: string; generation: number }>
export interface BlockMountOptions {
  manifest: unknown
  source: string
  approval: BlockApproval
  registry: BlockRegistry
  choice?: BlockPin
  /** A host-granted selection. Origin and dependencies never enter the guest. */
  snapshot: Snapshot
  scope: BlockScope
  current(): BlockScope | null
  signal: AbortSignal
  onProposal?: (proposal: BlockScope & Proposal) => void
  onError?: (error: Error) => void
}

type Payload<K extends 'code' | 'table'> = { kind: K } & Extract<DocNode, { kind: K }>['attrs']
export type BlockPayload = Payload<'code'> | Payload<'table'>
export interface BlockApi {
  select?(key: string): void
  proposeEdit?(key: string): void
  requestAction?(key: string): void
}

const grants: Record<Proposal['event'], BlockCapability> = {
  select: 'selection.emit', proposeEdit: 'edit.propose', requestAction: 'action.request',
}

export async function prepareBlock(options: BlockMountOptions) {
  const { signal, current, onProposal, registry, choice } = options
  const { documentId, revision, generation } = options.scope
  function assertLive() {
    const now = current()
    if (signal.aborted || !now || typeof documentId !== 'string' || !documentId.trim() ||
        typeof revision !== 'string' || !revision.trim() || !Number.isSafeInteger(generation) || generation < 0 ||
        documentId !== now.documentId || revision !== now.revision || generation !== now.generation) {
      throw new Error('STALE_SESSION')
    }
  }
  assertLive()
  const snapshot = readSnapshot(options.snapshot)
  if (snapshot.content.kind !== 'block') throw new Error('INVALID_INPUT')
  const block = compileBlock({ kind: 'snapshot', snapshot })
  const manifest = await authorizeBlock(options.manifest, options.source, options.approval)
  assertLive()
  if (manifest.input !== block.kind + '.v2') throw new Error('INVALID_INPUT')
  const match = registry.select(block, 'preview', choice)
  if (match.status === 'choice') throw new Error('VIEW_CHOICE_REQUIRED')
  if (match.status !== 'selected') throw new Error('NO_MATCHING_VIEW')
  if (match.pin.id !== manifest.id || match.pin.version !== manifest.version) throw new Error('UNAPPROVED_VIEW')
  if (manifest.capabilities.length && !onProposal) throw new Error('MISSING_CAPABILITY_HANDLER')
  // Reuse the static projection to strip schema pins, references and host metadata.
  const doc = renderDoc({
    v: 1, id: manifest.id, revision: manifest.version, input: snapshot.schema,
    root: { component: block.kind === 'code' ? 'Code' : 'Table', key: 'block', props: { block: { path: [] } } },
  }, snapshot)
  let input: BlockPayload
  if (doc.kind === 'code') input = { kind: doc.kind, ...doc.attrs }
  else if (doc.kind === 'table') input = { kind: doc.kind, ...doc.attrs }
  else throw new Error('INVALID_INPUT')
  const keys = new Set(input.kind === 'code' ? ['block'] : input.rows.map(row => row.id))
  const allowed = new Set(manifest.capabilities)
  function receive(data: unknown) {
    assertLive()
    if (!record(data, ['kind', 'key']) || typeof data.kind !== 'string' || !Object.prototype.hasOwnProperty.call(grants, data.kind)) {
      throw new Error('INVALID_MESSAGE')
    }
    const event = data.kind as Proposal['event']
    if (!allowed.has(grants[event])) throw new Error('CAPABILITY_DENIED')
    if (typeof data.key !== 'string' || !keys.has(data.key)) throw new Error('INVALID_SELECTION')
    // The guest cannot supply a document, operation payload, or revision.
    onProposal!({ documentId, revision, generation, event, key: data.key })
  }
  return { manifest, input, assertLive, receive }
}
