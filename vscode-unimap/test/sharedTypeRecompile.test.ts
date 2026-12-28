import { describe, expect, it } from 'vitest'
import { createSharedEditor, type HostMessage } from '../src/sharedTypeEditorState'

const initial = { id: 'lab', name: '实验', slots: [{ role: 'mass', label: '质量', valueType: 'number' as const }] }
const compile = { strict: true, scope: 'dependents', keep: true, instances: 'visible' } as const

function boot() {
    const sent: unknown[] = []
    const editor = createSharedEditor(m => sent.push(structuredClone(m)))
    editor.receive({ type: 'init', entries: [initial], revisions: { lab: 'r1' } })
    return { editor, sent }
}

describe('共享类型窗口重编译', () => {
    it('submits saved definitions with fresh positive versions, leaving normal save unchanged', () => {
        const { editor, sent } = boot()
        editor.save()
        expect(sent).toHaveLength(0)
        editor.save(compile)
        expect(sent).toEqual([{ type: 'save', typeId: 'lab', entry: initial, version: 1, revision: 'r1', compile }])
        const compileMessage = '已保留 /tmp/Structure.olean'
        editor.receive({ type: 'saved', entry: initial, typeId: 'lab', version: 1, revision: 'r2', compileMessage })
        expect(editor.active).toMatchObject({ compileMessage, dirty: false, revision: 'r2' })
        editor.save(compile)
        expect(sent.at(-1)).toMatchObject({ version: 2, compile, revision: 'r2' })
        editor.receive({ type: 'saved', typeId: 'lab', version: 2, revision: 'r3' })
        editor.edit({ name: '下一版' })
        editor.save()
        expect(sent.at(-1)).toEqual({ type: 'save', typeId: 'lab', entry: { ...initial, name: '下一版' }, version: 3, revision: 'r3' })
    })

    it('keeps the edit after a failed compile and ignores late receipts while a retry is pending', () => {
        const { editor, sent } = boot()
        editor.changeSlot(0, { valueType: 'integer' })
        editor.save(compile)
        expect(sent.at(-1)).toMatchObject({ type: 'save', compile, version: 2 })
        editor.receive({ type: 'status', typeId: 'lab', state: 'error', message: '校验失败', version: 2 })
        expect(editor.active).toMatchObject({ dirty: true, revision: 'r1', error: '校验失败' })
        const retry = { strict: false, scope: 'current', instances: 'references', keep: false } as const
        editor.save(retry)
        expect(sent.at(-1)).toMatchObject({ type: 'save', compile: retry, version: 3, revision: 'r1' })
        editor.receive({ type: 'saved', entry: initial, typeId: 'lab', version: 2, revision: 'ignored' })
        editor.receive({ type: 'draft-ack', typeId: 'lab', version: 3 } as unknown as HostMessage)
        expect(editor.active).toMatchObject({ saving: 3, revision: 'r1' })
        editor.edit({ name: '更新的草稿' })
        editor.receive({ type: 'saved', entry: initial, typeId: 'lab', version: 3, revision: 'r2', compileMessage: '上一版' })
        expect(editor.active).toMatchObject({ entry: { name: '更新的草稿' }, dirty: true, revision: 'r2' })
        expect(editor.active?.compileMessage).toBeUndefined()
    })

    it('does not recompile during draft recovery, conflict, pending projections or invalid edits', () => {
        const { editor, sent } = boot()
        editor.receive({ type: 'init', entries: [initial], drafts: [{ typeId: 'lab', entry: initial, version: 7 }] })
        editor.save(compile)
        expect(sent).toHaveLength(0)
        editor.recover()
        editor.receive({ type: 'catalog', entries: [initial], pending: ['lab'] })
        editor.save(compile)
        editor.receive({ type: 'catalog', entries: [initial], pending: [] })
        editor.edit({ name: '' })
        editor.save(compile)
        editor.edit({ name: '有效' })
        editor.receive({ type: 'status', state: 'conflict', typeId: 'lab', message: '冲突' })
        editor.save(compile)
        expect(sent).not.toContainEqual(expect.objectContaining({ type: 'save' }))
        expect(editor.canRecompile()).toBe(false)
    })
})
