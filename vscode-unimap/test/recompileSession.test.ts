import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SharedTypeSession } from '../src/sharedTypeSession'

const original = { id: 'Sample', name: '样本', slots: [{ role: 'mass', label: '质量', valueType: 'number' as const, multiplicity: '1' }] }
const changed = { ...original, slots: [{ role: 'title', label: '名称', valueType: 'text' as const }] }
const strict = { scope: 'current', strict: true, keep: false, instances: 'references' }
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function session() {
    const dir = mkdtempSync(join(tmpdir(), 'type-rebuild-'))
    dirs.push(dir)
    const catalog = {
        config: { kind: 'unimap.types' as const, version: 1 as const, types: [original] },
        workspace: 'isolated', filePath: 'node-types.umt', pending: [], revisions: { Sample: 'before' }, diagnostics: {},
    }
    const messages: any[] = []
    const writes: string[] = []
    const editor = new SharedTypeSession({
        storage: { scheme: 'file', fsPath: dir }, endpoint: () => 'local', changed: async () => {}, openSource: async () => {},
        call: async (method, input) => {
            if (method === 'get') return structuredClone(catalog)
            writes.push(method)
            return { ...catalog, ...input, config: { ...catalog.config, types: [input.type] },
                status: 'saved', revision: 'after', revisions: { Sample: 'after' } }
        },
    }, structuredClone(catalog), { typeId: 'Sample' }, m => messages.push(m))
    const save = (entry: unknown, compile: unknown) => editor.handle({
        type: 'save', typeId: 'Sample', revision: 'before', version: 1, entry, compile,
    })
    return { editor, messages, writes, save, dir, catalog }
}

describe('type recompilation before committing to the shared editor', () => {
    it('strict mode refuses to remove a required field before submitting a write, leaving the draft recoverable', async () => {
        const { save, writes, editor, messages } = session()
        await save(changed, strict)
        expect(writes).toEqual([])
        expect(editor.hasPendingEdits).toBe(true)
        expect(messages.at(-1)).toMatchObject({state:'error', message: expect.stringContaining('mass')})
    })
    it('untrusted scope and invalid input cannot fall back to a normal save even in relaxed mode', async () => {
        for (const [entry, settings] of [[original, { ...strict, scope: '../' }], [original, null],
            [{ ...original, slots: [...original.slots, ...original.slots] }, { ...strict, strict: false }]]) {
            const { save, writes, messages } = session()
            await save(entry, settings)
            expect(writes).toEqual([])
            expect(messages.at(-1).state).toBe('error')
        }
    })
    it.runIf(process.env.UNION_TEST_LEAN === '1')('archives an importable artifact only on request, warns before a changed revision is acknowledged', async () => {
        const { save, writes, messages, dir } = session()
        await save(changed, { ...strict, strict: false, keep: true })
        expect(messages.at(-1)).toMatchObject({ type: 'saved', compileMessage: expect.stringContaining('.olean') })
        expect(messages.at(-1).compileMessage).toContain('mass')
        expect(writes).toEqual(['save'])
        expect(readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(p => p.endsWith('.olean'))).toHaveLength(1)
    }, 30000)
    it.runIf(process.env.UNION_TEST_LEAN === '1')('rejects changes to the selected inputs during compilation', async () => {
        const { save, catalog, writes, editor } = session()
        const pending = save(original, strict)
        catalog.revisions.Sample = 'someone-else'
        await pending
        expect(writes).toEqual([])
        expect(editor.hasPendingEdits).toBe(true)
    }, 30000)
})
