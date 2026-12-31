import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import * as html from '../src/nodeTypesEditorHtml'

const source = {
    id: 'card', name: '记录', badgeColor: '#ff8844', edgeStyle: 'curve', plugin: { facet: 'back' },
    slots: [{ role: 'mass', label: '质量', targetType: 'number', multiplicity: 'one', color: '#aaa', ankiField: 'Front' }],
}
const other = { id: 'unit', name: '单位', slots: [], template: { version: 1, fields: [] } }
const init = {
    type: 'init', entries: [source, other], typeId: 'card',
    components: [
        { id: 'record', version: '1', label: '记录', targets: ['*'], reason: '适用所有记录' },
        { id: 'table', version: '1', label: '表格', targets: ['table'], reason: '有表格字段' },
    ],
    instances: [
        { id: 'one', typeId: 'number', label: '一', reason: '数值实例', preview: '1.0' },
        { id: 'meter', typeId: 'unit', label: '米', reason: '单位实例', preview: 'm' },
    ],
} as const

function boot(options = {}) {
    const sent: any[] = []
    const editor = html.createSharedEditor(message => sent.push(structuredClone(message)))
    editor.receive(structuredClone({ ...init, ...options }))
    return { editor, sent }
}

describe('共享编辑器 Webview', () => {
    it('blocks save and recompile for invalid display bindings while keeping their drafts recoverable', () => {
        const valid = { id: 'mass-view', kind: 'math', role: 'mass', label: '质量公式' }
        for (const entityViews of [
            [valid, { ...valid, label: '另一种' }],
            [valid, { ...valid, id: 'eq' }],
            [{ ...valid, label: ' ' }], [{ ...valid, label: 'a'.repeat(49) }],
            [{ ...valid, id: 'A' }], [{ ...valid, id: 'x'.repeat(49) }],
            [{ ...valid, kind: 'html' }], [{ ...valid, role: 'sorry' }], [{ ...valid, role: 'absent' }],
            [{ ...valid, language: 'js' }], [{ ...valid, kind: 'code', language: 'a b' }],
            [{ ...valid, kind: 'code', language: 'a'.repeat(33) }],
            [null], 'invalid',
            Array.from({ length: 17 }, (_, i) => ({ ...valid, id: 'v-' + i, label: '显示' + i })),
        ]) {
            const { editor, sent } = boot({ entries: [{ ...source, entityViews }] })
            editor.edit({ description: '改动' })
            expect(editor.canRecompile(), JSON.stringify(entityViews)).toBe(false)
            editor.save()
            expect(sent.at(-1)).toMatchObject({ type: 'draft', entry: { entityViews } })
        }
    })

    it('keeps multiple displays with the type through refresh, field edits and explicit deletion', () => {
        const component = { id: 'record', version: '1' }
        const { editor, sent } = boot({ entries: [{ ...source, component }, other] })
        editor.addEntityView()
        editor.changeEntityView(0, { label: '  质量公式 ', kind: 'math', role: 'mass' })
        const first = sent.at(-1).entry.entityViews[0]
        expect(first).toMatchObject({ label: '质量公式', kind: 'math', role: 'mass' })
        expect(first.id).toMatch(/^[a-z][a-z0-9-]{0,47}$/)
        editor.addEntityView()
        editor.changeEntityView(1, { kind: 'code', language: 'C++' })
        expect(editor.canSave()).toBe(true)
        editor.changeEntityView(1, { kind: 'table' })
        expect(sent.at(-1).entry.entityViews[1]).not.toHaveProperty('language')
        expect(editor.canSave()).toBe(true)
        editor.changeEntityView(1, { label: '源码', kind: 'source' })
        const second = sent.at(-1).entry.entityViews[1]
        expect(second).not.toHaveProperty('role')
        expect(second.id).not.toEqual(first.id)
        editor.defaultEntityView(1)
        editor.select('unit')
        editor.receive({ type: 'catalog', entries: [source, other] })
        editor.select('card')
        editor.changeSlot(0, { label: '物体质量' })
        expect(editor.canSave()).toBe(true)
        editor.changeSlot(0, { role: 'weight' })
        expect(editor.canSave()).toBe(false)
        editor.changeEntityView(1, { role: 'weight' })
        editor.save()
        const saved = sent.at(-1)
        expect(saved).toMatchObject({ type: 'save', entry: { component, entityViews: [second, { ...first, role: 'weight' }] } })
        editor.receive({ type: 'saved', typeId: 'card', version: saved.version, entry: saved.entry })
        editor.removeEntityView(1)
        editor.removeEntityView(0)
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', entry: { component, entityViews: [] } })
    })

    it('uses one picker for named combinations, same-ID workspace entries and value constraints', () => {
        const slot = { ...source.slots[0], targetType: 'date', valueType: 'integer' as const }
        const { editor, sent } = boot({ entries: [
            { ...source, slots: [slot] }, { id: 'date', name: '日期', slots: [] },
        ] })
        const options = editor.typeOptions(slot)
        expect(options.get(editor.typeKey(slot))?.label).toMatch(/日期.*整数/)
        expect(options.get('date')?.label).not.toEqual(options.get('value:date')?.label)
        expect(editor.candidates(slot, '日期').map(item => item.id)).toEqual(
            expect.arrayContaining(['date', 'value:date', editor.typeKey(slot)]))
        editor.changeSlot(0, { label: '编号' })
        expect(sent.at(-1).entry.slots[0]).toEqual({ ...slot, label: '编号' })
        expect(editor.previewTemplate().fields[0]).toMatchObject({ targetType: 'date', valueType: 'integer' })
        editor.changeSlot(0, options.get('value:null')!.patch)
        expect(sent.at(-1).entry.slots[0]).toEqual({ ...slot, label: '编号', valueType: 'null', targetType: '*' })
        editor.changeSlot(0, options.get('date')!.patch)
        expect(sent.at(-1).entry.slots[0]).not.toHaveProperty('valueType')
        expect(sent.at(-1).entry.slots[0].targetType).toBe('date')
        editor.changeSlot(0, options.get('*')!.patch)
        expect(sent.at(-1).entry.slots[0]).not.toHaveProperty('valueType')
        expect(sent.at(-1).entry.slots[0].targetType).toBe('*')
    })

    it('validates direct inputs by the selected value type and preserves old target-only inputs', () => {
        const { editor } = boot()
        const input = (value: string) => ({ kind: 'value' as const, value })
        editor.changeSlot(0, { input: input('.5') })
        expect(editor.canSave()).toBe(true)
        for (const [valueType, invalid, valid] of [
            ['integer', '01', '1'], ['number', '.5', '0.5'], ['number', '1e-500', '0'],
            ['null', '', 'null'], ['boolean', '0', 'false'], ['date', '2025-02-29', '2024-02-29'],
            ['text', '\ud800', '007'],
        ] as const) {
            editor.changeSlot(0, { targetType: 'unit', valueType, input: input(invalid) })
            expect(editor.canSave()).toBe(false)
            editor.changeSlot(0, { input: input(valid) })
            expect(editor.canSave()).toBe(true)
        }
    })

    it('keeps the value type of new fields suggested by an authorized example', () => {
        const sample = { ...init.instances[0], suggestions: [
            { role: 'amount', targetType: '*', valueType: 'integer', multiplicity: '1' },
        ] }
        const { editor, sent } = boot({ instances: [sample] })
        editor.applyTemplate('one')
        expect(sent.at(-1).entry.slots[1]).toMatchObject(sample.suggestions[0])
        expect(sent.at(-1).entry.template.fields[1]).toEqual(sample.suggestions[0])
    })

    it('only offers authorized references matching both constraints', () => {
        const unit = init.instances[1]
        const { editor } = boot({ instances: [
            unit, { ...unit, id: 'text', valueType: 'text' }, { ...unit, id: 'count', valueType: 'integer' },
            { ...init.instances[0], valueType: 'integer' },
        ] })
        expect(editor.matchingInstances('*', 'integer').map(i => i.id)).toEqual(['count', 'one'])
        expect(editor.matchingInstances('unit', 'integer').map(i => i.id)).toEqual(['count'])
        editor.changeSlot(0, { targetType: 'unit', valueType: 'integer', input: { kind: 'ref', instanceId: 'meter' } })
        expect(editor.canSave()).toBe(false)
        editor.changeSlot(0, { input: { kind: 'ref', instanceId: 'count' } })
        expect(editor.canSave()).toBe(true)
    })

    it('runs the delivered script under nonce CSP and waits for DOM readiness', () => {
        const markup = html.renderSharedTypeEditorHtml({ nonce: 'test-token' })
        expect(markup).toContain("default-src 'none'")
        expect(markup).toContain("script-src 'nonce-test-token'")
        const script = markup.match(/<script nonce="test-token">([\s\S]*?)<\/script>/)?.[1]
        const listeners = new Map()
        runInNewContext(script!, { document: { readyState: 'loading', addEventListener: listeners.set.bind(listeners) } })
        expect(listeners.get('DOMContentLoaded')).toBeTypeOf('function')
    })

    it('keeps edits separate while switching, refreshing clean entries and receiving late saves', () => {
        const { editor, sent } = boot()
        editor.edit({ name: '本地' })
        editor.receive({ type: 'save-active' })
        expect(sent).toEqual(['draft', 'save'].map(type => ({
            type, typeId: 'card', version: 1, entry: { ...source, name: '本地' },
        })))
        editor.edit({ name: '本地 2' })
        editor.receive({ type: 'catalog', entries: [source, { ...other, name: '单位 2' }], pending: [] })
        editor.select('unit')
        expect(editor.active?.entry.name).toBe('单位 2')
        editor.edit({ name: '本地单位' })
        editor.receive({ type: 'saved', typeId: 'card', version: 1, entry: { ...source, name: '本地' } })
        editor.receive({ type: 'save-active' })
        expect(sent.at(-1)).toMatchObject({ type: 'save', typeId: 'unit', version: 1, entry: { name: '本地单位' } })
        editor.receive({ type: 'select', typeId: 'card' })
        expect(editor.active).toMatchObject({ dirty: true, version: 2, entry: { name: '本地 2' } })
        editor.save()
        editor.receive({ type: 'saved', typeId: 'card', version: 1 })
        expect(editor.active?.dirty).toBe(true)
        editor.receive({ type: 'saved', typeId: 'card', version: 2 })
        expect(editor.active?.dirty).toBe(false)
        editor.save()
        expect(sent.filter(message => message.type === 'save')).toHaveLength(3)
    })

    it('waits for recovery choice and handles an explicit reload on conflict', () => {
        const draft = { ...source, name: '未提交' }
        const { editor, sent } = boot({ drafts: [{ typeId: 'card', entry: draft, version: 9 }] })
        editor.receive({ type: 'select', typeId: 'card', addSlot: true })
        editor.edit({ name: '覆盖' })
        editor.save()
        expect(sent).toEqual([])
        expect(editor.active?.entry).toEqual(source)
        editor.recover()
        expect(editor.active).toMatchObject({ entry: draft, version: 9, dirty: true })
        editor.save()
        const remote = { ...source, name: '已更新' }
        editor.receive({ type: 'status', state: 'conflict', message: '已变化', typeId: 'card', version: 9, remote })
        editor.save()
        expect(sent.map(m => m.type)).toEqual(['recover', 'save'])
        expect(editor.active?.entry).toEqual(draft)
        editor.discard()
        expect(sent.at(-1)).toEqual({ type: 'discard', typeId: 'card' })
        expect(editor.active).toMatchObject({ dirty: false, entry: remote })
    })

    it('retries pending file projections without submitting another save or clearing newer edits', () => {
        const { editor, sent } = boot()
        editor.edit({ name: '已提交' })
        editor.save()
        editor.receive({ type: 'status', state: 'pending', message: '文件待修复', typeId: 'card', version: 1 })
        editor.edit({ name: '更新的草稿' })
        editor.save()
        editor.retry()
        expect(sent.filter(m => m.type === 'save')).toHaveLength(1)
        expect(sent.at(-1)).toEqual({ type: 'retry', typeId: 'card' })
        editor.receive({ type: 'saved', version: 1, typeId: 'card', entry: { ...source, name: '已提交' } })
        expect(editor.active).toMatchObject({ dirty: true, entry: { name: '更新的草稿' } })
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', version: 2 })
    })

    it('uses matching candidates and previews templates before explicitly adding them to a draft', () => {
        const { editor, sent } = boot()
        expect(editor.matchingInstances('number').map(i => i.id)).toEqual(['one'])
        expect(editor.matchingComponents().map(c => c.id)).toEqual(['record'])
        editor.edit({ component: { id: 'record', version: '1' } })
        editor.changeSlot(0, { input: { kind: 'ref', instanceId: 'one' } })
        const preview = editor.previewTemplate()
        expect(preview).toEqual({
            version: 1,
            fields: [{ role: 'mass', targetType: 'number', multiplicity: '1', input: { kind: 'ref', instanceId: 'one' } }],
        })
        expect(editor.active?.entry.template).toBeUndefined()
        editor.applyTemplate()
        expect(sent.at(-1).entry).toEqual({
            ...source, component: { id: 'record', version: '1' }, template: preview,
            slots: [{ ...source.slots[0], input: { kind: 'ref', instanceId: 'one' } }],
        })
        editor.changeSlot(0, { targetType: 'table' })
        expect(editor.matchingComponents().map(c => c.id)).toEqual(['record', 'table'])
        expect(editor.errors().slots[0]).toMatch(/实例/)
        editor.changeSlot(0, { targetType: 'unit', input: { kind: 'template' } })
        expect(editor.errors().slots[0]).toBe('')
    })

    it('surfaces precise field diagnostics on every edit and blocks invalid saves only', () => {
        const { editor, sent } = boot()
        editor.changeSlot(0, { role: 'sorry' })
        expect(editor.errors().slots[0]).toMatch(/保留/)
        editor.changeSlot(0, { role: 'mass', targetType: 'date', input: { kind: 'value', value: '2025-02-29' } })
        expect(editor.errors().slots[0]).toMatch(/日期/)
        editor.changeSlot(0, { targetType: 'integer', input: { kind: 'value', value: '1.3' } })
        expect(editor.errors().slots[0]).toMatch(/整数/)
        editor.changeSlot(0, { targetType: 'code', input: { kind: 'value', value: '1' } })
        expect(editor.errors().slots[0]).toMatch(/直接/)
        editor.save()
        expect(sent.map(m => m.type)).toEqual(['draft', 'draft', 'draft', 'draft'])
        editor.changeSlot(0, { input: { kind: 'construct' } })
        editor.save()
        expect(sent.at(-1).type).toBe('save')
    })

    it('retains unknown legacy targets, flags invalid replacements and keeps new draft IDs distinct', () => {
        const legacy = { ...source, slots: [{ ...source.slots[0], targetType: 'old.type' }] }
        const { editor } = boot({ entries: [legacy] })
        editor.edit({ name: '改名' })
        expect(editor.canSave()).toBe(true)
        editor.changeSlot(0, { targetType: 'unknown' })
        expect(editor.canSave()).toBe(false)
        editor.changeSlot(0, { targetType: '*', input: { kind: 'value', value: 'abc' } })
        expect(editor.canSave()).toBe(false)
        editor.receive({ type: 'select', create: true })
        const first = editor.active!.typeId
        editor.receive({ type: 'select', create: true })
        expect(editor.active!.typeId).not.toBe(first)
        editor.receive({ type: 'select', addSlot: true })
        editor.changeSlot(0, { targetType: editor.active!.typeId })
        expect(editor.canSave()).toBe(true)
        editor.receive({ type: 'select', typeId: 'absent' })
        expect(editor.active).toBeUndefined()
        expect(editor.notice).toContain('absent')
    })

    it('ignores unsolicited success, fails closed on another type and keeps retry separate on restart', () => {
        const { editor } = boot({ pending: ['card'] })
        editor.edit({ name: '本地' })
        editor.receive({ type: 'saved', typeId: 'card', version: 1 })
        expect(editor.active?.dirty).toBe(true)
        editor.retry()
        editor.receive({ type: 'saved', typeId: 'card', version: 0, entry: source })
        expect(editor.active?.dirty).toBe(true)
        editor.save()
        editor.receive({ type: 'saved', typeId: 'card', version: 1, entry: other })
        expect(editor.active?.entry.id).toBe('card')
        expect(editor.active?.dirty).toBe(true)
    })

    it('finds compatible types and authorized instances in one search with reasons and previews', () => {
        const { editor } = boot()
        const field = editor.active!.entry.slots[0]
        expect(editor.candidates(field, '表格')).toContainEqual(expect.objectContaining({ id: 'table', reason: expect.any(String) }))
        expect(editor.candidates(field, '单位')).toEqual([expect.objectContaining({ id: 'unit' })])
        expect(editor.candidates(field, '一')).toContainEqual(expect.objectContaining({ id: 'one', reason: '数值实例', preview: '1.0' }))
        expect(editor.candidates(field, '米')).toEqual([])
    })

    it('previews new fields from authorized examples and adds only missing roles after confirmation', () => {
        const sample = { ...init.instances[0], suggestions: [
            { role: 'mass', targetType: 'integer', multiplicity: '?' },
            { role: 'atom', targetType: 'text', multiplicity: '+' },
        ] }
        const { editor, sent } = boot({ instances: [sample] })
        const proposed = editor.previewTemplate('one')
        expect(proposed.fields).toEqual([
            { role: 'mass', targetType: 'number', multiplicity: '1' },
            { role: 'atom', targetType: 'text', multiplicity: '+' },
        ])
        expect(sent).toEqual([])
        editor.applyTemplate('one')
        expect(sent).toHaveLength(1)
        expect(sent[0].entry.template).toEqual(proposed)
        expect(sent[0].entry.slots[0]).toEqual(source.slots[0])
        expect(sent[0].entry.slots[1].role).toBe('atom')
    })

    it('reports an invalid role or drift after template extraction before allowing a save', () => {
        const { editor } = boot()
        editor.applyTemplate()
        editor.changeSlot(0, { role: ' mass' })
        expect(editor.errors().slots[0]).toMatch(/空/)
        editor.changeSlot(0, { role: 'different' })
        expect(editor.errors().template).toMatch(/模板/)
        expect(editor.canSave()).toBe(false)
        editor.applyTemplate()
        expect(editor.canSave()).toBe(true)
    })

    it('does not leave a stale pending alert if another edit predates the failed projection', () => {
        const { editor } = boot()
        editor.edit({ name: '提交' })
        editor.save()
        editor.edit({ name: '后续修改' })
        editor.receive({ type: 'status', state: 'pending', message: '文件待修复', typeId: 'card', version: 1 })
        editor.retry()
        editor.receive({ type: 'saved', typeId: 'card', version: 1, entry: { ...source, name: '提交' } })
        expect(editor.active?.error).toBeUndefined()
        expect(editor.active?.dirty).toBe(true)
        expect(editor.canSave()).toBe(true)
    })


    it('continues host generations across reloads and sends the base actually displayed to the user', () => {
        const { editor, sent } = boot({ versions: { card: 7 }, revisions: { card: 'r0' } })
        editor.edit({ name: '新名称' })
        expect(sent.at(-1)).toMatchObject({ type: 'draft', version: 8, revision: 'r0' })
        editor.receive({ ...init, versions: { card: 6 }, revisions: { card: 'r1' } })
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', version: 8, revision: 'r0', entry: { name: '新名称' } })
        editor.edit({ name: '后续输入' })
        editor.receive({ type: 'saved', typeId: 'card', version: 8, revision: 'r2', entry: { ...source, name: '新名称' } })
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', version: 9, revision: 'r2', entry: { name: '后续输入' } })
        editor.create()
        expect(sent.at(-1)).toMatchObject({ type: 'draft', revision: 'new' })
    })

    it('discards to the latest remote entry and matching revision, even when a conflict is superseded', () => {
        const { editor, sent } = boot({ revisions: { card: 'r0' } })
        editor.edit({ name: '本地' })
        editor.save()
        editor.receive({ type: 'status', state: 'conflict', typeId: 'card', version: 1,
            revision: 'r1', message: '冲突', remote: { ...source, description: '第一版' } })
        editor.receive({ type: 'catalog', entries: [{ ...source, description: '最新' }], pending: [], revisions: { card: 'r2' } })
        expect(editor.active?.entry.name).toBe('本地')
        expect(editor.active?.conflict?.remote?.description).toBe('最新')
        editor.discard()
        editor.edit({ name: '改名' })
        expect(sent.at(-1)).toMatchObject({ version: 2, revision: 'r2', entry: { description: '最新' } })
    })

    it('pins the recovered draft to its original base, not the newer catalog head', () => {
        const draft = { typeId: 'card', version: 4, entry: { ...source, name: '旧草稿' }, revision: 'r1' }
        const { editor, sent } = boot({ revisions: { card: 'r2' }, drafts: [draft] })
        editor.recover()
        editor.save()
        expect(sent.at(-1)).toEqual({ type: 'save', ...draft })
    })

    it('updates the committed base on pending and unblocks after an external repair without clearing later edits', () => {
        const { editor, sent } = boot({ revisions: { card: 'r0' } })
        editor.edit({ name: '提交' })
        editor.save()
        editor.edit({ name: '未提交' })
        editor.receive({ type: 'status', state: 'pending', message: '待修复', typeId: 'card', version: 1, revision: 'r1' })
        expect(editor.active?.revision).toBe('r1')
        editor.receive({ type: 'catalog', entries: [{ ...source, name: '提交' }], revisions: { card: 'r1' }, pending: [] })
        expect(editor.active?.pending).toBeUndefined()
        expect(editor.active?.error).toBeUndefined()
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', revision: 'r1', version: 2, entry: { name: '未提交' } })
    })

    it('does not rebase unsaved input onto a later unrelated pending projection', () => {
        const { editor, sent } = boot({ revisions: { card: 'r0' } })
        editor.edit({ name: '第一版' })
        editor.save()
        editor.receive({ type: 'status', state: 'pending', message: '待修复', typeId: 'card', version: 1, revision: 'r1' })
        editor.edit({ name: '未提交' })
        editor.receive({ type: 'catalog', entries: [source], revisions: { card: 'r2' }, pending: ['card'] })
        editor.retry()
        expect(sent.some(m => m.type === 'retry')).toBe(false)
        expect(editor.active?.revision).toBe('r1')
        expect(editor.active?.conflict).toBeDefined()
        editor.discard()
        editor.retry()
        expect(sent.at(-1)).toEqual({ type: 'retry', typeId: 'card' })
    })

    it('matches in-flight saves after a renderer reload without requiring crash recovery', () => {
        const saving = { typeId: 'card', version: 4, entry: { ...source, name: '提交中' }, revision: 'r1', saving: 4 }
        const { editor, sent } = boot({ revisions: { card: 'r1' }, drafts: [saving] })
        expect(editor.active?.recovery).toBeUndefined()
        editor.receive({ type: 'saved', typeId: 'card', version: 4, revision: 'r2', entry: saving.entry })
        expect(editor.active).toMatchObject({ dirty: false, version: 4, revision: 'r2', entry: saving.entry })
        editor.edit({ name: '新输入' })
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', version: 5, revision: 'r2' })
    })

    it('preserves a newer edit after a live reload when retry is interrupted, then repaired externally', () => {
        const saving = { typeId: 'card', version: 5, entry: { ...source, name: '等待提交' }, revision: 'r1',
            saving: 4, retrying: true }
        const { editor, sent } = boot({ revisions: { card: 'r1' }, pending: ['card'], drafts: [saving] })
        editor.receive({ type: 'status', state: 'error', typeId: 'card', message: '暂时离线' })
        editor.receive({ type: 'catalog', entries: [source], revisions: { card: 'r1' }, pending: [] })
        editor.save()
        expect(sent.at(-1)).toMatchObject({ type: 'save', version: 5, revision: 'r1', entry: { name: '等待提交' } })
    })

    it('ignores unsolicited projection success and keeps the active draft dirty', () => {
        const { editor } = boot()
        editor.edit({ name: '未保存' })
        editor.receive({ type: 'status', state: 'repaired', typeId: 'card', version: 1, message: '已修复' })
        expect(editor.active?.dirty).toBe(true)
    })
})
