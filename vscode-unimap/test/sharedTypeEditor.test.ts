import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
    panels: [] as any[],
    create() {
        let close: () => void
        const panel: any = {
            active: true,
            reveal: vi.fn(),
            onDidDispose(fn: () => void) { close = fn },
            onDidChangeViewState: vi.fn(),
            dispose() { close() },
            messages: [] as any[],
            webview: {
                onDidReceiveMessage(fn: (m: unknown) => void) { panel.emit = fn },
                postMessage(m: unknown) { panel.messages.push(structuredClone(m)); return Promise.resolve(true) },
            },
        }
        mock.panels.push(panel)
        return panel
    },
}))
vi.mock('vscode', () => ({
    window: { createWebviewPanel: mock.create },
    commands: { executeCommand: vi.fn().mockResolvedValue(true) },
    ViewColumn: { Active: 1 },
}))
vi.mock('../src/nodeTypesEditorHtml', () => ({ renderSharedTypeEditorHtml: () => '<html></html>' }))
import { openSharedTypePanel, saveActiveSharedType, closeSharedTypePanel, hasPendingNodeTypeEdits } from '../src/nodeTypesEditor'

let dir: string
const alpha = { id: 'a', name: '甲', slots: [], badgeColor: '#012345', ankiProjection: { front: 'F' } }
const beta = { id: 'b', name: '乙', slots: [] }
function setup() {
    const catalog = {
        config: { kind: 'unimap.types' as const, version: 1 as const, types: [alpha, beta] },
        filePath: 'UniMap/node-types.umt', workspace: 'synthetic', pending: [] as string[],
        diagnostics: {}, revisions: { a: 'a0', b: 'b0' },
    }
    const call = vi.fn(async (method: string, params: any): Promise<any> => {
        if (method === 'get') return structuredClone(catalog)
        const id = params.typeId as 'a' | 'b'
        if (method === 'save') catalog.config.types[id === 'a' ? 0 : 1] = params.type
        catalog.revisions[id] = id + '1'
        return structuredClone({ ...catalog, ...params, status: 'saved', revision: catalog.revisions[id] })
    })
    const deps = {
        call, endpoint: () => 'http://127.0.0.1:321', storage: { scheme: 'vscode-userdata', fsPath: dir },
        openSource: vi.fn(), changed: vi.fn(),
    }
    return { catalog, deps, call }
}
const edit = (name: string, version: number, type = 'draft') =>
    ({ type, typeId: 'a', version, entry: { ...alpha, name } })
const files = () => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.json'))
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'shared-session-')); mock.panels.length = 0 })
afterEach(() => { closeSharedTypePanel(); rmSync(dir, { force: true, recursive: true }) })

describe('shared UniDit and UniMap editor', () => {
    it('coalesces both commands and never replaces a live draft with the remote copy', async () => {
        const { deps } = setup()
        const openFromMap = (typeId: string) => openSharedTypePanel(deps, { typeId })
        const openFromDit = (typeId: string) => openSharedTypePanel(deps, { typeId, workspace: 'synthetic' })
        const [map, dit] = await Promise.all([openFromMap('a'), openFromDit('a')])
        expect(map).toBe(dit)
        const p = mock.panels[0]
        await p.emit({ type: 'ready' })
        await p.emit(edit('未完成', 1))
        await openFromDit('a')
        expect(mock.panels).toHaveLength(1)
        expect(p.messages.filter((m: any) => m.type === 'init')).toHaveLength(1)
        expect(p.messages.at(-1)).toMatchObject({ type: 'select', typeId: 'a' })
        expect(files()).toHaveLength(1)
        expect(readFileSync(join(dir, files()[0]), 'utf8')).toContain('未完成')
        await expect(openSharedTypePanel(deps, { workspace: 'other' })).rejects.toThrow()
        expect(mock.panels).toHaveLength(1)
    })

    it('requires explicit recovery after reopen and matches request, generation, type and workspace', async () => {
        const { deps, call } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        expect(hasPendingNodeTypeEdits()).toBe(false)
        await mock.panels[0].emit(edit('未保存', 1))
        expect(hasPendingNodeTypeEdits()).toBe(true)
        closeSharedTypePanel()
        await openSharedTypePanel(deps, { typeId: 'a' })
        expect(hasPendingNodeTypeEdits()).toBe(true)
        const p = mock.panels[1]
        await p.emit({ type: 'ready' })
        expect(p.messages[0].drafts[0]).toMatchObject({ typeId: 'a', entry: { name: '未保存' } })
        await p.emit(edit('未保存', 1, 'save'))
        expect(call.mock.calls.some(([op]) => op === 'save')).toBe(false)
        await p.emit({ type: 'recover', typeId: 'a' })
        await p.emit(edit('未保存', 1, 'save'))
        const params = call.mock.calls.find(([op]) => op === 'save')![1]
        expect(params).toMatchObject({ workspace: 'synthetic', typeId: 'a', revision: 'a0', generation: 1,
            type: { badgeColor: '#012345', ankiProjection: { front: 'F' } } })
        expect(params.requestId).toBeTruthy()
        expect(files()).toHaveLength(0)
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('does not clear the next generation or switch edits on a late save', async () => {
        const { deps, call, catalog } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        let finish!: () => void
        call.mockImplementationOnce((_method, params) => new Promise(resolve => {
            finish = () => resolve({ ...catalog, ...params, config: { ...catalog.config, types: [params.type, beta] },
                status: 'saved', revisions: { a: 'a1', b: 'b0' }, revision: 'a1' })
        }))
        const first = p.emit(edit('first', 1, 'save'))
        await vi.waitFor(() => expect(finish).toBeDefined())
        await p.emit(edit('second', 2))
        await p.emit({ type: 'select', typeId: 'b' })
        finish()
        await first
        expect(hasPendingNodeTypeEdits()).toBe(true)
        expect(files()).toHaveLength(1)
        expect(readFileSync(join(dir, files()[0]), 'utf8')).toContain('second')
        await p.emit(edit('second', 2, 'save'))
        expect(call.mock.calls.filter(([op]) => op === 'save')).toHaveLength(1)
        await p.emit({ type: 'select', typeId: 'a' })
        await p.emit(edit('second', 2, 'save'))
        expect(call.mock.calls.at(-1)![1].revision).toBe('a1')
    })

    it('protects unsaved input during reload even when the host cannot write the recovery file', async () => {
        const { deps } = setup()
        const { writeFileSync, unlinkSync } = await import('node:fs')
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        const blocker = join(dir, 'type-drafts-v1')
        writeFileSync(blocker, '')
        await p.emit(edit('未写入', 1))
        expect(p.messages.at(-1)).toMatchObject({ type: 'status', state: 'error' })
        expect(hasPendingNodeTypeEdits()).toBe(true)
        unlinkSync(blocker)
        await p.emit(edit('未写入', 1, 'save'))
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('keeps the draft if a gateway acknowledges a save but drops the selected value type', async () => {
        const { deps, call, catalog } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        const slot = { role: 'mass', label: '质量', targetType: '*' }
        call.mockImplementationOnce(async (_op, params) => ({ ...catalog, ...params, status: 'saved',
            config: { ...catalog.config, types: [{ ...alpha, slots: [slot] }] },
            revision: 'a1', revisions: { a: 'a1', b: 'b0' } }))
        await p.emit({ ...edit('甲', 1, 'save'), entry: { ...alpha, slots: [{ ...slot, valueType: 'number' }] } })
        expect(p.messages.at(-1)).toMatchObject({ type: 'status', state: 'error', message: expect.stringMatching(/字段类型/) })
        expect(hasPendingNodeTypeEdits()).toBe(true)
        expect(JSON.parse(readFileSync(join(dir, files()[0]), 'utf8')).entry.slots[0].valueType).toBe('number')
    })

    it('retains a failed projection and retries the same semantic revision without saving again', async () => {
        const { deps, call, catalog } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        call.mockImplementationOnce(async (_op, params) => ({ ...catalog, ...params, status: 'pending',
            config: { ...catalog.config, types: [params.type, beta] }, pending: ['a'],
            revision: 'a1', revisions: { a: 'a1', b: 'b0' } }))
        await p.emit(edit('pending', 1, 'save'))
        expect(files()).toHaveLength(1)
        expect(p.messages.at(-1)).toMatchObject({ type: 'status', state: 'pending' })
        await p.emit({ type: 'retry', typeId: 'a' })
        expect(call.mock.calls.at(-1)).toMatchObject(['retry', { typeId: 'a', revision: 'a1' }])
        expect(files()).toHaveLength(0)
    })

    for (const mismatch of [{ generation: 2 }, { workspace: 'other' }, { typeId: 'b' }, { requestId: 'old' }]) {
        it('ignores mismatched receipt ' + JSON.stringify(mismatch), async () => {
            const { deps, call, catalog } = setup()
            await openSharedTypePanel(deps, { typeId: 'a' })
            const p = mock.panels[0]
            call.mockImplementationOnce(async (_op, params) =>
                ({ ...catalog, ...params, status: 'saved', revision: 'a1', ...mismatch }))
            await p.emit(edit('keep', 1, 'save'))
            expect(files()).toHaveLength(1)
            expect(p.messages.some((m: any) => m.type === 'saved')).toBe(false)
        })
    }

    it('forwards save only in focus and isolates independent drafts including discard', async () => {
        const { deps } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        p.active = false
        saveActiveSharedType()
        expect(p.messages).toHaveLength(0)
        p.active = true
        saveActiveSharedType()
        expect(p.messages.at(-1)).toMatchObject({ type: 'save-active' })
        await p.emit(edit('one', 1))
        await p.emit({ type: 'select', typeId: 'b' })
        await p.emit({ type: 'draft', typeId: 'b', entry: { ...beta, name: 'two' }, version: 1 })
        expect(files()).toHaveLength(2)
        await p.emit({ type: 'discard', typeId: 'b' })
        expect(files()).toHaveLength(1)
        expect(readFileSync(join(dir, files()[0]), 'utf8')).toContain('one')
    })
})

describe('webview and host revision boundaries', () => {
    it('reinitializes a renderer with the last saved generation', async () => {
        const { deps } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        await p.emit({ type: 'ready' })
        await p.emit(edit('first', 3, 'save'))
        await p.emit({ type: 'ready' })
        expect(p.messages.at(-1)).toMatchObject({ type: 'init', versions: { a: 3 }, revisions: { a: 'a1' } })
        await p.emit(edit('next', 4))
        expect(files()).toHaveLength(1)
    })

    it('does not submit an old display under a newer catalog revision', async () => {
        const { deps, catalog, call } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        await p.emit({ type: 'ready' })
        catalog.config.types[0] = { ...alpha, name: 'remote' }
        catalog.revisions.a = 'a2'
        await openSharedTypePanel(deps, { typeId: 'a' })
        await p.emit({ ...edit('mine', 1, 'save'), revision: 'a0' })
        expect(call.mock.calls.filter(([op]) => op === 'save')).toHaveLength(0)
        expect(p.messages.at(-1)).toMatchObject({ state: 'conflict', remote: { name: 'remote' }, revision: 'a2' })
        expect(JSON.parse(readFileSync(join(dir, files()[0]), 'utf8')).revision).toBe('a0')
    })

    it('never retries an unrelated projection on behalf of a newer local draft', async () => {
        const { deps, catalog, call } = setup()
        await openSharedTypePanel(deps, { typeId: 'a' })
        const p = mock.panels[0]
        call.mockImplementationOnce(async (_op, params) => ({ ...catalog, ...params, status: 'pending',
            config: { ...catalog.config, types: [params.type, beta] }, pending: ['a'],
            revision: 'a1', revisions: { a: 'a1', b: 'b0' } }))
        await p.emit(edit('pending', 1, 'save'))
        await p.emit(edit('next', 2))
        catalog.pending.push('a')
        catalog.revisions.a = 'a2'
        await openSharedTypePanel(deps, { typeId: 'a' })
        await p.emit({ type: 'retry', typeId: 'a' })
        expect(call.mock.calls.filter(([op]) => op === 'retry')).toHaveLength(0)
        expect(p.messages.at(-1)).toMatchObject({ state: 'conflict', revision: 'a2' })
        expect(JSON.parse(readFileSync(join(dir, files()[0]), 'utf8'))).toMatchObject({ revision: 'a1', version: 2 })
    })
})

it('refreshes an interrupted projection even if a renderer reloads with no local draft', async () => {
    const { deps, call, catalog } = setup()
    catalog.pending.push('a')
    await openSharedTypePanel(deps, { typeId: 'a' })
    const p = mock.panels[0]
    await p.emit({ type: 'ready' })
    call.mockImplementationOnce(async (_op, params) => {
        await p.emit({ type: 'ready' })
        return { ...catalog, ...params, pending: [], status: 'saved' }
    })
    await p.emit({ type: 'retry', typeId: 'a' })
    expect(p.messages.at(-1)).toMatchObject({ type: 'catalog', pending: [] })
})

describe('cross-window draft ownership', () => {
    it('serializes publication, checks the previous bytes and refuses to remove a newer draft', async () => {
        const { TypeDrafts } = await import('../src/typeDrafts')
        const { mkdirSync, writeFileSync, unlinkSync, rmdirSync } = await import('node:fs')
        const store = () => new TypeDrafts({ scheme: 'file', fsPath: dir }, 'local', 'vault')
        const first = store()
        const second = store()
        const draft = { ...edit('one', 1), revision: 'a0' }
        first.put(draft)
        second.load()
        const lock = join(dir, files()[0] + '.lock')
        mkdirSync(lock)
        const owner = join(lock, process.pid + '-trial')
        writeFileSync(owner, '')
        expect(() => second.put({ ...draft, version: 2 })).toThrow()
        expect(() => first.remove('a')).toThrow()
        unlinkSync(owner)
        rmdirSync(lock)
        first.put({ ...draft, version: 2 })
        expect(() => second.remove('a')).toThrow()
        expect(store().load().get('a')?.version).toBe(2)
    })

    it('can recover after a crashed owner leaves its draft lock behind', async () => {
        const { TypeDrafts } = await import('../src/typeDrafts')
        const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
        const { spawnSync } = await import('node:child_process')
        const store = new TypeDrafts({ scheme: 'file', fsPath: dir }, 'local', 'vault')
        store.put({ ...edit('one', 1), revision: 'a0' })
        const lock = join(dir, files()[0] + '.lock')
        const dead = spawnSync(process.execPath, ['-e', ''])
        expect(dead.status).toBe(0)
        mkdirSync(lock)
        writeFileSync(join(lock, dead.pid + '-trial'), '')
        store.remove('a')
        expect(existsSync(lock)).toBe(false)
        expect(files()).toHaveLength(0)
    })
})
