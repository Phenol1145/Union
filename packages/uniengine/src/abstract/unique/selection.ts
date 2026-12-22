import { isDeepStrictEqual } from 'node:util'
import { compileBlock } from '@uni/presentation'
import {
  readMedium, readPin, type Medium, type Pin, type TensorReference, type TableCellFormat,
} from '@uni/unidataset'
import { DocExportError, type LossCode, type Target } from '../../product/docExport.js'

export type UniqueTarget = 'um' | Target
export type UniqueLossCode = LossCode | 'formula.source'
export interface UniqueRequest {
  cells: readonly TensorReference[]
  target: UniqueTarget
  acceptedLosses?: readonly UniqueLossCode[]
  includeSource?: boolean
}
type Actor = { userId: string; workspaceId: string; taskId?: string }
type Access = Actor & { target: UniqueTarget; includeSource: boolean }
type Pinned = { tensorId: string; elementId: string; revision: number }
export type UniqueReceipt = Pinned & { pin?: Pin }
export interface UniqueHost {
  workspace: string
  actor: Actor
  authorize(request: Access & TensorReference): boolean
  resolveCell(actor: Actor, choice: TensorReference): (Pinned & { value: Medium; format?: TableCellFormat }) | undefined
  authorizeGraph?(request: Access & { pin: Pin }): boolean
  resolveGraph?(actor: Actor, target: Pin): { pin: Pin; content?: Medium } | undefined
}

export function fail(code: string): never { throw new DocExportError(code) }

function scalar(value: Medium, format?: TableCellFormat) {
  if (value.kind === 'block' && value.block.kind === 'code' && !format) {
    return { input: value, data: { code: { language: value.block.language } }, raw: value.block.source }
  }
  if (value.kind !== 'value') fail('UNRESOLVED')
  if (format && value.type !== 'text') fail('INVALID_FORMAT')
  const raw = String(value.value)
  if (format?.kind === 'code') {
    const block = compileBlock({ kind: 'code', source: raw, language: format.language })
    const input: Medium = { v: 1, kind: 'block', block }
    return { input, data: { code: { language: format.language } }, raw }
  }
  if (format && format.kind !== 'formula') fail('INVALID_FORMAT')
  const data = format ? { math: { display: true } } : { valueType: value.type }
  const input: Medium = { v: 1, kind: 'value', type: 'text', value: raw }
  return { input, data, raw }
}

function validId(value: string) {
  return typeof value === 'string' && value.trim() !== '' && !/[\x00\uD800-\uDFFF]/u.test(value)
}

const validRevision = (value: number) => Number.isSafeInteger(value) && value > 0

/** ACLs cover both the requested live view and the concrete revision frozen into the file. */
export function selectCells(request: UniqueRequest, host: UniqueHost) {
  const { userId, workspaceId, taskId } = host.actor
  if (!validId(userId) || !validId(workspaceId) || workspaceId !== host.workspace) fail('EXPORT_DENIED')
  const actor = Object.freeze({ userId, workspaceId, taskId })
  const access = { ...actor, target: request.target, includeSource: request.target === 'um' && request.includeSource === true }
  const { cells } = request
  if (!Array.isArray(cells) || !cells.length) fail('INVALID_SELECTION')
  const choices = Array.from(cells, c => {
    if (!c || !validId(c.tensorId) || !validId(c.elementId) ||
        (c.revision !== 'live' && !validRevision(c.revision))) fail('INVALID_SELECTION')
    return Object.freeze({ tensorId: c.tensorId, elementId: c.elementId, revision: c.revision })
  })
  const grants: (() => boolean)[] = []
  const requireAccess = (valid: () => boolean) => {
    if (!valid()) fail('EXPORT_DENIED')
    grants.push(valid)
  }
  const heads = new Map<string, number>()
  const cache = new Map<string, ReturnType<typeof scalar> & { receipt: UniqueReceipt }>()
  const selected = choices.map(choice => {
    const { tensorId, elementId, revision } = choice
    const key = JSON.stringify([tensorId, elementId, revision])
    const prior = cache.get(key)
    if (prior) return prior
    requireAccess(() => host.authorize({ ...access, ...choice }) === true)
    const cell = host.resolveCell(actor, choice)
    if (!cell) fail('UNRESOLVED')
    const pinned = { tensorId, elementId, revision: cell.revision }
    if (cell.tensorId !== tensorId || cell.elementId !== elementId || !validRevision(pinned.revision)) fail('STALE_CELL')
    if (revision === 'live') {
      if (heads.has(tensorId) && heads.get(tensorId) !== pinned.revision) fail('STALE_CELL')
      heads.set(tensorId, pinned.revision)
      requireAccess(() => host.authorize({ ...access, ...pinned }) === true)
    } else if (pinned.revision !== revision) fail('STALE_CELL')

    let value = readMedium(cell.value)
    const receipt: UniqueReceipt = pinned
    if (value.kind === 'ref') {
      if (value.selection.kind !== 'object') fail('UNRESOLVED')
      const pin = Object.freeze(value.target)
      if (pin.workspace !== workspaceId) fail('EXPORT_DENIED')
      requireAccess(() => host.authorizeGraph?.({ ...access, pin }) === true)
      const resolved = host.resolveGraph?.(actor, pin)
      if (!resolved?.content) fail('UNRESOLVED')
      if (!isDeepStrictEqual(pin, readPin(resolved.pin))) fail('STALE_GRAPH')
      value = readMedium(resolved.content)
      receipt.pin = pin
    }
    const result = { ...scalar(value, cell.format), receipt }
    cache.set(key, result)
    return result
  })
  return { selected, access, recheck: () => grants.every(valid => valid()) }
}
