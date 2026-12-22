import { describe, it, expect } from 'vitest'
import { sha256Hex } from '@/services/workbenchSession'
import { OfflineDocumentMirror } from '@/services/offlineMigration'
import { createDataBatchWorkbenchState, createSeedDataBatchDataset, createSeedDataBatchMindMap } from '../desktop/modules/data/state'

function memory() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

describe('Workbench workspace boundaries', () => {
  it('reads legacy mirrors in their original workspace without copying them to another', () => {
    const storage = memory()
    const doc = createSeedDataBatchMindMap(createSeedDataBatchDataset())
    const instanceKey = 'unique-offline-artifact'
    const id = sha256Hex(JSON.stringify([instanceKey, doc.id])).slice(0, 20)
    storage.setItem('union:workbench:offline-mirror:index:v1', JSON.stringify([{ instanceKey, docId: doc.id }]))
    storage.setItem('union:workbench:offline-mirror:doc:' + id, JSON.stringify({ instanceKey, workspaceId: 'A', doc, cachedAt: 1 }))
    const mirror = new OfflineDocumentMirror(storage)
    expect(mirror.getCachedDocument(doc.id, instanceKey, 'A')).toEqual(doc)
    expect(mirror.getCachedDocument(doc.id, instanceKey, 'B')).toBeUndefined()
    mirror.cacheDocument({ ...doc, name: 'second' }, instanceKey, 'B')
    mirror.removeCachedDocument(doc.id, instanceKey, 'B')
    expect(mirror.getCachedDocument(doc.id, instanceKey, 'A')).toEqual(doc)
  })
  it('keeps same-id mirrors apart after reopening and deleting a single workspace copy', () => {
    const storage = memory()
    const mirror = new OfflineDocumentMirror(storage)
    const doc = createSeedDataBatchMindMap(createSeedDataBatchDataset())
    mirror.cacheDocument({ ...doc, name: 'A' }, 'local-offline', 'A')
    mirror.cacheDocument({ ...doc, name: 'B' }, 'local-offline', 'B')
    const reloaded = new OfflineDocumentMirror(storage)
    expect(reloaded.getCachedDocument(doc.id, 'local-offline', 'A')?.name).toBe('A')
    reloaded.removeCachedDocument(doc.id, 'local-offline', 'B')
    expect(new OfflineDocumentMirror(storage).listCachedDocuments('local-offline', 'B')).toEqual([])
    expect(reloaded.getCachedDocument(doc.id, 'local-offline', 'A')?.name).toBe('A')
  })
  it('persists cell edits, order, type revisions and UM only in their own workspace', async () => {
    const storage = memory()
    const open = (workspaceId: string) => createDataBatchWorkbenchState({ storage, workspaceId })
    const a = open('A')
    const id = a.getActiveDataset().id
    a.updateCellValue(id, 'row-gauss', 'col-name', 'A-specific')
    a.reorderDatasetRowsAndColumns(id)
    const field = a.state.activeTypeRecord.fields[0]
    a.editUniditField(field.role, field.fieldType, 'A-type')
    await a.saveUniditRecord()
    a.toggleCellSelection(a.state.searchResults.find(c => c.rawText === 'A-specific')!.cellKey)
    a.compileSelectedToUnique()
    expect(() => open('B').reopenOfflineUnique()).toThrow(/暂无/)
    const saved = open('A')
    expect(saved.getActiveDataset().rows.at(-1)?.cells['col-name']).toBe('A-specific')
    expect(saved.state.activeTypeRecord.fields[0].rawInput).toBe('A-type')
    expect(saved.state.activeTypeRecord.revision).toBe(2)
    expect(saved.reopenOfflineUnique().artifactId).toBe(a.state.lastArtifact?.artifactId)
    expect(open('B').state.activeTypeRecord.fields[0].rawInput).not.toBe('A-type')
  })
  it('rejects updates from a stale controller and blocks disabled writes', () => {
    const storage = memory()
    const a = createDataBatchWorkbenchState({ storage })
    const b = createDataBatchWorkbenchState({ storage })
    const id = a.getActiveDataset().id
    a.updateCellValue(id, 'row-gauss', 'col-name', 'first')
    expect(() => b.updateCellValue(id, 'row-gauss', 'col-name', 'second')).toThrow(/冲突/)
    const disabled = createDataBatchWorkbenchState({ storage, isDisabled: id => id === 'unidata' })
    expect(() => disabled.updateCellValue(id, 'row-gauss', 'col-name', 'disabled')).toThrow(/禁用/)
    expect(disabled.getActiveDataset().rows[0].cells['col-name']).toBe('first')
  })
})
