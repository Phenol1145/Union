// Run after building the workspace packages. No VS Code process or network connection required.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createEngineKernels, UniditSidecarEngine } from '../../../packages/uniengine/dist/index.js'
import { createSharedEditor } from '../../src/sharedTypeEditorState.ts'
import { SharedTypeSession } from '../../src/sharedTypeSession.ts'

test('shared editor recovers a typed draft, saves both projections and clears a superseded constraint', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'union-typed-unimap-'))
    const vaultRoot = join(dir, 'vault')
    mkdirSync(vaultRoot)
    const kernels = createEngineKernels({ vaultRoot, dbPath: join(vaultRoot, '.unimap', 'kernels.db') })
    t.after(() => {
        kernels.dispose()
        rmSync(dir, { recursive: true, force: true })
    })
    const editor = new UniditSidecarEngine(kernels).editor
    const wire = data => JSON.parse(JSON.stringify(data))
    const deps = {
        // Simulate the JSON boundary between the VS Code host and the engine.
        call: async (method, params) => wire(editor[method](wire(params))),
        endpoint: () => 'http://127.0.0.1:0',
        storage: { scheme: 'vscode-userdata', fsPath: join(dir, 'editor') },
        openSource: async () => {},
        changed: async () => {},
    }
    async function open(selection) {
        const queue = []
        const panel = createSharedEditor(message => queue.push(structuredClone(message)))
        const session = new SharedTypeSession(deps, await deps.call('get', {}), selection,
            message => panel.receive(structuredClone(message)))
        async function flush() {
            while (queue.length) await session.handle(queue.shift())
            assert.equal(panel.active?.error, undefined)
        }
        await session.handle({ type: 'ready' })
        return { panel, session, flush }
    }

    const first = await open({ create: true })
    const id = first.panel.active.typeId
    first.panel.edit({ name: '合成观察记录' })
    const values = { text: '007', integer: '3', number: '1.25', boolean: 'false', date: '2024-02-29', null: 'null' }
    const keys = Object.keys(values)
    for (const [i, valueType] of keys.entries()) {
        first.panel.addSlot()
        const options = first.panel.typeOptions(first.panel.active.entry.slots[i])
        const { patch } = options.get('value:' + valueType)
        first.panel.changeSlot(i, { ...patch, role: 'v_' + i, input: { kind: 'value', value: values[valueType] } })
    }
    first.panel.applyTemplate()
    await first.flush()
    assert.equal(first.session.hasPendingEdits, true)
    first.session.dispose()

    const { panel, session, flush } = await open({ typeId: id })
    assert.equal(panel.active.recovery.name, '合成观察记录')
    assert.equal(panel.canSave(), false)
    panel.recover()
    panel.save()
    await flush()
    assert.equal(session.hasPendingEdits, false)
    assert.equal(panel.active.dirty, false)

    const find = config => config.types.find(type => type.id === id)
    const projections = () => [
        find(editor.get().config),
        JSON.parse(kernels.vault.readText('UniDit/types/' + id + '.ud')),
        find(JSON.parse(kernels.vault.readText('UniMap/node-types.umt'))),
    ]
    for (const entry of projections()) assert.deepEqual(entry.slots.map(s => s.valueType), keys)
    assert.deepEqual(find(editor.get().config).template.fields.map(s => s.valueType), keys)

    const { patch } = panel.typeOptions(panel.active.entry.slots[1]).get('concept')
    panel.changeSlot(1, { ...patch, input: { kind: 'hole' } })
    panel.applyTemplate()
    const beforeRevision = panel.active.revision
    const withLean = process.env.UNION_TEST_LEAN === '1'
    panel.save(withLean ? { scope: 'current', strict: false, instances: 'references', keep: true } : undefined)
    await flush()
    if (withLean) {
        assert.match(panel.active.compileMessage, /已保留 .*\.olean/)
        assert.notEqual(panel.active.revision, beforeRevision)
    }
    for (const { slots } of projections()) {
        assert.equal(slots[1].valueType, undefined)
        assert.equal(slots[1].targetType, 'concept')
    }
    assert.equal(session.hasPendingEdits, false)
    session.dispose()
})
