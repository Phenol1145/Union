import { describe, expect, it } from 'vitest'
import { sha256Hex } from '@/services/workbenchSession'
import { createSeedDataBatchDataset, createSeedDataBatchMindMap } from '../desktop/modules/data/state'
import { createDefaultTypedFieldRecord } from '../desktop/modules/data/uniditFieldEditor'
import { parseBackup } from '../desktop/shell/workspaceBackup'

function archive() {
  const dataset = createSeedDataBatchDataset()
  return {
    format: 'union.local-workspace.v1', name: 'Local A',
    records: { documents: [], datasets: [], graphs: [], codeSlices: [], literature: [] },
    table: { dataset, doc: createSeedDataBatchMindMap(dataset) },
    type: createDefaultTypedFieldRecord(),
  }
}

function encode(payload: unknown) {
  return JSON.stringify({ payload, digest: sha256Hex(JSON.stringify(payload)) })
}

describe('Local workspace backup validation', () => {
  it('preserves typed values and the data map without resolving remote pointers', () => {
    const copy = archive()
    expect(parseBackup(encode(copy))).toEqual(copy)
  })
  it('rejects extra state and nested connection material even with a recomputed digest', () => {
    const copy = archive()
    expect(() => parseBackup(encode({ ...copy, layout: {} }))).toThrow()
    Object.assign(copy.table.doc.root, { gatewayToken: 'fictional' })
    expect(() => parseBackup(encode(copy))).toThrow()
  })
  it('rejects duplicate identities and dangling tensor references', () => {
    const duplicate = archive()
    duplicate.table.dataset.rows.push(duplicate.table.dataset.rows[0])
    expect(() => parseBackup(encode(duplicate))).toThrow()
    const dangling = archive()
    dangling.table.dataset.tensorBinding!.elements[0].rowId = 'missing'
    expect(() => parseBackup(encode(dangling))).toThrow()
  })
  it('rejects a mismatched typed value or a broken reference from map to cell', () => {
    const bad = archive()
    Object.assign(bad.type.fields[0], { value: true })
    expect(() => parseBackup(encode(bad))).toThrow()
    const missing = archive()
    missing.table.doc.root.children[0].data!.tableView!.datasetId = 'other'
    expect(() => parseBackup(encode(missing))).toThrow()
  })
})
