import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileLeanTypes, type CompileSchema } from '../src/leanTypeCompiler'

const elanHome = process.env.ELAN_HOME || join(homedir(), '.elan')
const lean = join(elanHome, 'toolchains', 'leanprover--lean4---v4.36.0', 'bin', process.platform === 'win32' ? 'lean.exe' : 'lean')
const hostile = '中文 "⟩\n#eval IO.println "must stay in JSON"'
const example: CompileSchema = {
    id: 'quiz', name: hostile,
    slots: [
        { role: hostile, label: '标题', valueType: 'text', multiplicity: 'one' },
        { role: 'n', label: '编号', valueType: 'integer', multiplicity: 'optional' },
        { role: 'x', label: '测量', targetType: 'real', multiplicity: 'one-or-more' },
        { role: 'flag', label: '标记', valueType: 'boolean', multiplicity: 'many' },
        { role: 'created', label: '日期', valueType: 'date', multiplicity: '1' },
        { role: 'empty', label: '显式空值', valueType: 'null', multiplicity: '?' },
        { role: 'child', label: '递归引用', targetType: 'quiz', multiplicity: '*' },
        { role: 'outside', label: '外部类型', targetType: 'date', valueType: 'number', multiplicity: '+' },
        { role: 'other', label: '其他' },
    ],
}
let storageDir: string
beforeEach(() => { storageDir = mkdtempSync(join(tmpdir(), 'union-类型 编译-')) })
afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(storageDir, { recursive: true, force: true })
})
const options = () => ({ storageDir, workspace: 'temporary/workspace', keep: true, strict: true, registeredIds: ['date'] })

// Lean is an optional external toolchain, not a dependency of ordinary offline editing.
describe.skipIf(process.env.UNION_TEST_LEAN !== '1' && !existsSync(lean))('Lean 4.36.0 type modules', () => {
    it('retains importable Lean types and a lossless field map, without interpreting labels or editor data', async () => {
        vi.stubEnv('LEAN_PATH', join(storageDir, 'untrusted'))
        const entry = { ...example, input: 'secret-draft', slots: example.slots.map(s => ({ ...s, input: 'secret-draft' })) }
        const { moduleName, oleanPath } = await compileLeanTypes([entry], options())
        const dir = dirname(oleanPath!)
        expect(oleanPath).toBe(join(dir, moduleName + '.olean'))
        const source = readFileSync(join(dir, moduleName + '.lean'), 'utf8')
        expect(source).not.toContain('must stay in JSON')
        const json = readFileSync(join(dir, moduleName + '.json'), 'utf8')
        expect(json).not.toContain('secret-draft')
        const [type] = JSON.parse(json).types
        expect(type.name).toBe(hostile)
        expect(type.slots[0].role).toBe(hostile)
        // Import the retained binary with no source present and check its exported signatures.
        rmSync(join(dir, moduleName + '.lean'))
        const field = (i: number) => type.leanName + '.' + type.slots[i].leanName
        const input = [
            'import ' + moduleName,
            'open ' + moduleName,
            ...['String', 'Option Int', '{ xs : List Float // xs ≠ [] }', 'List Bool', 'Date', 'Option Unit',
                'List (Ref 0 Value)', '{ xs : List (Ref 1 Float) // xs ≠ [] }', 'List Value'].map((ty, i) =>
                'example : ' + type.leanName + ' → ' + ty + ' := ' + field(i)),
        ].join('\n') + '\n'
        execFileSync(lean, ['--stdin', '-DwarningAsError=true'], { cwd: dir, env: { LEAN_PATH: dir }, input, timeout: 15000 })
    }, 45000)

    it('keeps old revisions importable and separates workspace and registered-type bindings', async () => {
        const item = { id: 'event', name: '活动', slots: [{ role: 'date', label: '日期', targetType: 'date' }] }
        const first = await compileLeanTypes([item], options())
        const again = await compileLeanTypes([item], options())
        expect(again).toEqual(first)
        const scalar = await compileLeanTypes([item], { ...options(), registeredIds: [] })
        expect(first.moduleName).not.toEqual(scalar.moduleName)
        const changed = await compileLeanTypes([{ ...item, slots: [] }], options())
        const other = await compileLeanTypes([item], { ...options(), workspace: 'other' })
        expect(first.oleanPath).not.toEqual(other.oleanPath)
        expect(changed.moduleName).not.toEqual(first.moduleName)
        const both = [first, changed]
        execFileSync(lean, ['--stdin'], {
            cwd: storageDir, env: { LEAN_PATH: both.map(a => dirname(a.oleanPath!)).join(delimiter) },
            input: both.map(a => 'import ' + a.moduleName + '\n').join(''), timeout: 15000,
        })
    }, 90000)

    it('refuses to publish through a symlink masquerading as storage', async () => {
        const outside = join(storageDir, 'outside')
        const link = join(storageDir, 'storage')
        mkdirSync(outside)
        symlinkSync(outside, link, 'junction')
        await expect(compileLeanTypes([example], { ...options(), storageDir: link })).rejects.toThrow(/目录/)
        expect(readdirSync(outside)).toEqual([])
    }, 45000)

    it('does not import, replace or report a corrupt old module as a successful repeat build', async () => {
        const { oleanPath } = await compileLeanTypes([example], options())
        writeFileSync(oleanPath!, 'broken')
        await expect(compileLeanTypes([example], options())).rejects.toThrow(/不一致/)
        expect(readFileSync(oleanPath!, 'utf8')).toBe('broken')
        expect(readdirSync(dirname(dirname(oleanPath!)))).toHaveLength(1)
    }, 45000)

    it('leaves no source, intermediate or module after a check-only build', async () => {
        for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, storageDir)
        const result = await compileLeanTypes([example], { ...options(), keep: false, strict: false })
        expect(result.oleanPath).toBeUndefined()
        expect(readdirSync(storageDir)).toEqual([])
    }, 45000)
})

it('refuses malformed slot declarations before invoking Lean', async () => {
    for (const patch of [{ valueType: 'untrusted' }, { multiplicity: 'n' }]) {
        const type = { ...example, slots: [{ ...example.slots[0], ...patch }] }
        await expect(compileLeanTypes([type], options())).rejects.toThrow(/类型|数量/)
    }
    await expect(compileLeanTypes([example, example], options())).rejects.toThrow(/重复/)
    expect(readdirSync(storageDir)).toEqual([])
})

it('reports a missing pinned compiler without falling back to PATH or saving a partial build', async () => {
    vi.stubEnv('ELAN_HOME', join(storageDir, 'absent'))
    vi.stubEnv('PATH', storageDir)
    const fake = join(storageDir, 'lean')
    writeFileSync(fake, '#!/bin/sh\n: > "$0.ran"\n', { mode: 0o700 })
    await expect(compileLeanTypes([example], options())).rejects.toThrow(/Lean 4\.36\.0/)
    expect(readdirSync(storageDir)).toEqual(['lean'])
})
