import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
    applyProfileToVSCode,
    backupUserKeybindings,
    cleanUnikeysFromVSCode,
    detectKeybindingConflicts,
    resolveUserKeybindingsPath,
    restoreBackup,
} from '../src/shortcuts/storage'
import { BUILTIN_PRESETS } from '../src/shortcuts/types'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
}

afterEach(() => {
    delete process.env.UNI_KEYBINDINGS_PATH
    delete process.env.UNI_STATE_DIR
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

describe('UniKeys Isolated Keybindings Storage & Backup Safety', () => {
    it('isolates keybindings path via globalStorageFsPath or UNI_KEYBINDINGS_PATH without touching user HOME', () => {
        const tmp = makeTempDir('unikeys-isolated-')
        const globalStorage = path.join(tmp, 'User', 'globalStorage', 'union.union')
        fs.mkdirSync(globalStorage, { recursive: true })

        const resolved = resolveUserKeybindingsPath(globalStorage, { isolatedOnly: true })
        assert.equal(resolved, path.join(tmp, 'User', 'keybindings.json'))

        const explicitPath = path.join(tmp, 'custom', 'keybindings.json')
        process.env.UNI_KEYBINDINGS_PATH = explicitPath
        assert.equal(resolveUserKeybindingsPath(globalStorage, { isolatedOnly: true }), explicitPath)
    })

    it('preserves original user keybindings in .unikeys-bak across repeated profile applies and restores cleanly', () => {
        const tmp = makeTempDir('unikeys-bak-')
        const kbPath = path.join(tmp, 'keybindings.json')
        const originalUserContent = JSON.stringify(
            [{ key: 'ctrl+alt+p', command: 'user.customAction' }],
            null,
            2,
        ) + '\n'
        fs.writeFileSync(kbPath, originalUserContent, 'utf8')

        const firstApply = applyProfileToVSCode(BUILTIN_PRESETS['unimap-chords'], kbPath)
        assert.equal(firstApply.success, true)
        assert.equal(firstApply.backupPath, `${kbPath}.unikeys-bak`)
        assert.equal(fs.readFileSync(`${kbPath}.unikeys-bak`, 'utf8'), originalUserContent)

        // Second apply should NOT overwrite the clean original backup with _unikeys-polluted entries
        const secondApply = applyProfileToVSCode(BUILTIN_PRESETS['vim-navigation'], kbPath)
        assert.equal(secondApply.success, true)
        assert.equal(fs.readFileSync(`${kbPath}.unikeys-bak`, 'utf8'), originalUserContent)

        // Clean removes only _unikeys items and keeps user entry
        assert.equal(cleanUnikeysFromVSCode(kbPath), true)
        const afterClean = JSON.parse(fs.readFileSync(kbPath, 'utf8')) as Array<{ command: string }>
        assert.deepEqual(afterClean.map(x => x.command), ['user.customAction'])

        // Restore recovers exact original file
        assert.equal(restoreBackup(kbPath), true)
        assert.equal(fs.readFileSync(kbPath, 'utf8'), originalUserContent)
    })

    it('detects conflicts with existing user bindings and rejects read-only keybindings.json', () => {
        const tmp = makeTempDir('unikeys-conflict-')
        const kbPath = path.join(tmp, 'keybindings.json')
        const userJsonc = `// user comment\n[{"key":"g d","command":"user.myGoToDef","when":"editorTextFocus"}]\n`
        fs.writeFileSync(kbPath, userJsonc, 'utf8')

        const conflicts = detectKeybindingConflicts(userJsonc, BUILTIN_PRESETS['vim-navigation'].keybindings)
        assert.equal(conflicts.length, 1)
        assert.equal(conflicts[0]?.key, 'g d')
        assert.equal(conflicts[0]?.existingCommand, 'user.myGoToDef')
        assert.equal(conflicts[0]?.incomingCommand, 'editor.action.revealDefinition')

        const applyRes = applyProfileToVSCode(BUILTIN_PRESETS['vim-navigation'], kbPath)
        assert.equal(applyRes.success, true)
        assert.equal(applyRes.conflicts?.length, 1)

        // Make file read-only and verify write rejection preserves backup and content
        fs.chmodSync(kbPath, 0o444)
        try {
            const roRes = applyProfileToVSCode(BUILTIN_PRESETS.minimalist, kbPath)
            assert.equal(roRes.success, false)
            assert.match(roRes.error ?? '', /READ_ONLY_PATH/)
            assert.equal(restoreBackup(kbPath), false)
        } finally {
            fs.chmodSync(kbPath, 0o644)
        }

        // Now backup restores clean userJsonc
        assert.ok(backupUserKeybindings(kbPath) === `${kbPath}.unikeys-bak`)
        assert.equal(restoreBackup(kbPath), true)
        assert.equal(fs.readFileSync(kbPath, 'utf8'), userJsonc)
    })
})
