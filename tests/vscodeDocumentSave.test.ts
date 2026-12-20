import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'
import { db, documentService, dirtyTracker, resetVolBackend } from '@/services/db'
import {
  _resetVsCodeStateForTest, vscodeVol, vscodeBootDocument, getCurrentEditorFilePath,
  reloadEditorDocument, vscodeHostMode, editorChange,
} from '@/services/vscodeVol'
import { createFlowDocument } from '@/stores/flowStore'
import { makeWrapper } from '@/services/olookFile'

const source = () => createFlowDocument('源文件')
let doc = source()
let read: () => Promise<unknown>
let write: (name: string) => Promise<void>
let recovery: typeof doc | undefined
let connected = true
let loaded = true
let local = false
let writes: string[] = []

beforeEach(() => {
  resetVolBackend()
  _resetVsCodeStateForTest()
  doc = source()
  recovery = undefined
  connected = loaded = true
  local = false
  writes = []
  write = async () => {}
  read = async () => makeWrapper(doc)
  const target = new EventTarget()
  const postMessage = async (req: any) => {
    if (!req.__onelookRpc) return
    let result: unknown
    let error: string | undefined
    try {
      if (req.op === 'config') result = {ok: connected, vol: 'test'}
      if (req.op === 'init') result = { mode: 'editor', file: 'test.um', inVault: !local, recovery,
        document: loaded ? makeWrapper(structuredClone(doc)) : null }
      if (req.op === 'read') result = await read()
      if (req.op === 'write') {
        const name = req.args.content.document.name
        writes.push(req.args.file + '/' + name)
        await write(name)
      }
    } catch (e) { error = String(e) }
    target.dispatchEvent(new MessageEvent('message', { data: { __onelookRpc: true, id: req.id, ok: !error, error, result } }))
  }
  vi.stubGlobal('window', Object.assign(target, { __onelookVsCodeApi: {postMessage} }))
})
afterEach(() => {
  resetVolBackend()
  _resetVsCodeStateForTest()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('VS Code 文件保存与外部版本', () => {
  it('写入失败不能用浏览器缓存冒充文件回执，原样重试仍写回绑定文件', async () => {
    const cached = vi.spyOn(db.documents, 'put').mockResolvedValue('cached')
    expect(await vscodeVol.probe()).toBe(true)
    dirtyTracker.markSaved(doc)
    doc.name = '编辑'
    const modified = computed(() => dirtyTracker.isDirty(doc))
    expect(modified.value).toBe(true)
    write = async () => { throw new Error('磁盘只读') }
    await expect(documentService.save(doc)).rejects.toThrow('磁盘只读')
    expect(modified.value).toBe(true)
    expect(cached).not.toHaveBeenCalled()
    write = async () => {}
    await documentService.save(doc)
    expect(modified.value).toBe(false)
    expect(writes).toEqual(['test.um/编辑','test.um/编辑'])
  })

  it('慢写入不能覆盖较新的修改，撤销到打开时的内容也按顺序保存', async () => {
    await vscodeVol.probe()
    dirtyTracker.markSaved(doc)
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    write = name => name === '草稿' ? held : Promise.resolve()
    doc.name = '草稿'
    const first = documentService.save(doc)
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    doc.name = '再次修改'
    const second = documentService.save(doc)
    doc.name = '源文件'
    const third = documentService.save(doc)
    await new Promise(r => setTimeout(r, 5))
    const started = [...writes]
    release()
    await Promise.all([first, second, third])
    expect(started).toEqual(['test.um/草稿'])
    expect(writes).toEqual(['test.um/草稿','test.um/再次修改','test.um/源文件'])
    expect(dirtyTracker.isDirty(doc)).toBe(false)
  })

  it('外部通知不能改绑路径，读取期间若有编辑则保留旧文档并暂停自动保存', async () => {
    await vscodeVol.probe()
    const other = source()
    read = async () => makeWrapper(other)
    expect(await reloadEditorDocument('other.um')).toBeNull()
    expect(getCurrentEditorFilePath(doc.id)).toBe('test.um')
    let ok = true
    const task = reloadEditorDocument('test.um', () => ok)
    ok = false
    expect(await task).toBeNull()
    expect(editorChange.value).toBe('conflict')
    expect(getCurrentEditorFilePath(doc.id)).toBe('test.um')
    await expect(documentService.save(doc)).rejects.toThrow()
    expect(writes).toHaveLength(0)
    expect((await reloadEditorDocument('test.um', () => true))?.id).toBe(other.id)
    expect(editorChange.value).toBeNull()
    expect(getCurrentEditorFilePath(other.id)).toBe('test.um')
    expect(getCurrentEditorFilePath(doc.id)).toBeNull()
  })

  it('后一次刷新优先，旧响应不能重新载入或清除新的冲突', async () => {
    await vscodeVol.probe()
    let release!: (value: unknown) => void
    read = () => new Promise(r => { release = r })
    const slow = reloadEditorDocument('test.um')
    const current = source()
    read = async () => makeWrapper(current)
    expect((await reloadEditorDocument('test.um'))?.id).toBe(current.id)
    release(makeWrapper(doc))
    expect(await slow).toBeNull()
    expect(getCurrentEditorFilePath(current.id)).toBe('test.um')
  })

  it('长时间没有写入回执会停止自动写入，迟到的回执不清除草稿', async () => {
    await vscodeVol.probe()
    dirtyTracker.markSaved(doc)
    vi.useFakeTimers()
    let release!: () => void
    write = () => new Promise(r => { release = r })
    doc.name = '等待回执'
    const outcome = documentService.save(doc).catch(error => error)
    await vi.advanceTimersByTimeAsync(12500)
    expect(editorChange.value).toBe('unconfirmed')
    expect((await outcome).message).toContain('超时')
    release()
    await vi.advanceTimersByTimeAsync(1)
    expect(dirtyTracker.isDirty(doc)).toBe(true)
    expect((await vscodeVol.get(doc.id))?.name).toBe('源文件')
    await expect(documentService.save(doc)).rejects.toThrow()
    expect(writes).toHaveLength(1)
  })

  it('重载超时保留文件和草稿，可重试，旧的读取结果不生效', async () => {
    await vscodeVol.probe()
    vi.useFakeTimers()
    let release!: (value: unknown) => void
    read = () => new Promise(r => { release = r })
    const result = reloadEditorDocument('test.um').catch(error => error)
    await vi.advanceTimersByTimeAsync(12500)
    expect(editorChange.value).toBe('unavailable')
    expect((await result).message).toContain('超时')
    read = async () => makeWrapper(doc)
    expect((await reloadEditorDocument('test.um'))?.id).toBe(doc.id)
    release(makeWrapper(source()))
    await vi.advanceTimersByTimeAsync(1)
    expect(getCurrentEditorFilePath(doc.id)).toBe('test.um')
    expect(editorChange.value).toBeNull()
  })

  it('恢复稿优先展示，暂停自动保存，确认放弃后再读原文件', async () => {
    recovery = { ...doc, name: '上次未保存' }
    await vscodeVol.probe()
    expect(vscodeBootDocument.value?.name).toBe('上次未保存')
    expect(editorChange.value).toBe('recovered')
    await expect(documentService.save(recovery)).rejects.toThrow()
    expect(writes).toHaveLength(0)
    expect((await reloadEditorDocument('test.um'))?.name).toBe('源文件')
    expect(editorChange.value).toBeNull()
  })

  it('不依赖远程网关即可在本地编辑器打开指定文件', async () => {
    connected = false
    local = true
    expect(await vscodeVol.probe()).toBe(true)
    expect(vscodeHostMode.value).toBe('editor')
    expect(vscodeBootDocument.value?.id).toBe(doc.id)
  })

  it('宿主打开失败不进入可写的空模板，不能误写到别的后端', async () => {
    loaded = false
    expect(await vscodeVol.probe()).toBe(false)
    expect(vscodeBootDocument.value).toBeNull()
    const cached = vi.spyOn(db.documents, 'put').mockResolvedValue('cached')
    await expect(documentService.save(doc)).rejects.toThrow()
    expect(cached).not.toHaveBeenCalled()
    expect(writes).toHaveLength(0)
  })
})
