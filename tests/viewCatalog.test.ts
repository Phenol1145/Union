import { describe, expect, it } from 'vitest'
import { prepareViewInput, viewSupports, buildSampleIndex, inspectViewFiles, observeIndex, sampleStatus } from '@/services/viewCatalog'

const source = 'window.mountUnionView = () => () => {}'
const file = new File([source], 'view.js')
async function manifest(changes = {}) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  const sha256 = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('')
  const value = {
    id: 'example.sample', version: '1.0.0', apiVersion: 1, entry: file.name, sha256,
    input: 'catalog.v1', output: 'selection.v1', capabilities: ['selection.emit'], ...changes,
  }
  return new File([JSON.stringify(value)], 'manifest.json')
}

describe('independent views', () => {
  it('only accepts one manifest and its verified entry, without executing the bundle', async () => {
    const metadata = await manifest()
    expect((await inspectViewFiles([file, metadata])).source).toBe(source)
    for (const files of [
      [metadata], [metadata, file, file], [metadata, new File([source], 'other.js')],
      [metadata, new File([source + ' '], file.name)], [await manifest({ apiVersion: 0 }), file],
      [await manifest({ capabilities: ['gateway.rpc'] }), file], [await manifest({ entry: '../view.js' }), file],
    ]) await expect(inspectViewFiles(files)).rejects.toThrow()
  })

  it('unloading a view only detaches its observer, including during an active host job', async () => {
    const seen: string[] = []
    const stop = observeIndex(state => seen.push(state))
    const running = buildSampleIndex()
    expect(sampleStatus.value).toBe('running')
    stop()
    stop()
    await running
    expect(sampleStatus.value).toBe('completed')
    expect(seen).not.toContain('completed')
    const release = observeIndex(state => seen.push(state))
    expect(seen.filter(s => s === 'completed')).toHaveLength(1)
    release()
  })
})

describe('工作流视图数据与权限', () => {
  it('only discloses IDs and visible labels, and never truncates text to fit the SDK', () => {
    const item = { id: 'r1', label: '可见', raw: 'private', version: 'private', target: 'notes' }
    const input = prepareViewInput('cell', [item])
    expect(input?.items).toEqual([{ id: 'r1', label: '可见' }])
    expect(prepareViewInput('node', [{ id: 'n1', label: '文'.repeat(2049) }])).toBeNull()
  })

  it('rejects a draft editor for cells and sample data, and forbids task access in workflows', async () => {
    const selector = (await inspectViewFiles([file, await manifest()])).manifest
    const editor = (await inspectViewFiles([file, await manifest({
      output: 'edit.v1', capabilities: ['selection.emit', 'edit.emit'],
    })])).manifest
    expect(viewSupports('cell', selector)).toBe(true)
    expect(viewSupports('node', selector)).toBe(false)
    expect(viewSupports('node', editor)).toBe(true)
    expect(viewSupports('cell', editor)).toBe(false)
    expect(viewSupports('sample', editor)).toBe(false)
    selector.capabilities.push('task.observe')
    expect(viewSupports('sample', selector)).toBe(true)
    expect(viewSupports('cell', selector)).toBe(false)
  })
})
