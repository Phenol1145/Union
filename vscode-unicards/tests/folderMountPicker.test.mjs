import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const outdir = fs.mkdtempSync(path.join(tmpdir(), 'unicards-test-'))
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

await build({
    entryPoints: [path.join(root, 'src/folderMountPicker.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir,
    logLevel: 'silent',
})

const {
    buildExternalMountRegisterPayload,
    buildFolderMountModeItems,
    buildUniStorageFolderItems,
    discoverUniStorageAvailability,
    isUniStorageInstalled,
    registerWorkingDirMount,
    resolveUniStorageMountQuery,
} = require(path.join(outdir, 'folderMountPicker.js'))

test('folderMountPicker: isUniStorageInstalled detects union.unistorage and union.unimaterials', () => {
    assert.equal(isUniStorageInstalled(id => (id === 'union.unistorage' ? { id } : undefined)), true)
    assert.equal(isUniStorageInstalled(id => (id === 'union.unimaterials' ? { id } : undefined)), true)
    assert.equal(isUniStorageInstalled(() => undefined), false)
    assert.equal(isUniStorageInstalled(id => (id === 'union.unimap' ? { id } : undefined)), false)
})

test('folderMountPicker: buildFolderMountModeItems(true) returns both unistorage and external options', () => {
    const items = buildFolderMountModeItems(true)
    assert.equal(items.length, 2)
    assert.equal(items[0].mode, 'unistorage')
    assert.ok(items[0].label.includes('挂载 UniStorage 受管文件夹'))
    assert.equal(items[1].mode, 'external')
    assert.ok(items[1].label.includes('挂载外部文件夹'))
})

test('folderMountPicker: buildFolderMountModeItems(false) omits unistorage option', () => {
    const items = buildFolderMountModeItems(false)
    assert.equal(items.length, 1)
    assert.equal(items[0].mode, 'external')
    assert.ok(items[0].label.includes('挂载外部文件夹'))
    assert.equal(items.some(i => i.mode === 'unistorage'), false)
})

test('folderMountPicker: buildUniStorageFolderItems merges and deduplicates mounts, zones, and workspaceRoot', () => {
    const items = buildUniStorageFolderItems({
        mounts: [
            {
                id: 'm1',
                absPath: '/vault/ws/unianki/',
                role: 'workspace',
                zoneSlug: 'unianki',
                label: 'UniAnki 工作区',
            },
        ],
        zones: [
            {
                slug: 'unianki',
                name: 'unianki',
                label: 'UniAnki 分区',
                relPath: 'unianki',
                absPath: '/vault/ws/unianki',
                fileCount: 3,
                dirCount: 1,
            },
            {
                slug: 'shared',
                name: 'shared',
                label: '共享分区',
                relPath: 'shared',
                absPath: '/vault/ws/shared',
                fileCount: 8,
                dirCount: 2,
            },
        ],
        workspaceRoot: '/vault/ws',
    })
    assert.equal(items.length, 3)
    assert.equal(items[0].absPath, '/vault/ws/unianki')
    assert.equal(items[0].source, 'mount')
    assert.equal(items[1].absPath, '/vault/ws/shared')
    assert.equal(items[1].source, 'zone')
    assert.equal(items[2].absPath, '/vault/ws')
    assert.equal(items[2].source, 'workspaceRoot')
})

test('folderMountPicker: buildExternalMountRegisterPayload builds ownerPlugin=unianki payload', () => {
    const payload = buildExternalMountRegisterPayload('/Users/demo/anki-deck-dir/')
    assert.deepEqual(payload, {
        role: 'workspace',
        absPath: '/Users/demo/anki-deck-dir',
        label: 'anki-deck-dir',
        ownerPlugin: 'unianki',
    })
})

test('extension.ts: external workingDir selection registers mount into UniStorage with graceful fallback', () => {
    const src = fs.readFileSync(path.join(root, 'src/extension.ts'), 'utf8')
    const startIdx = src.indexOf('async function selectWorkingDirCommand')
    const endIdx = src.indexOf('async function importFromUniditCommand')
    assert.ok(startIdx > -1 && endIdx > startIdx)
    const body = src.slice(startIdx, endIdx)
    assert.ok(body.includes("buildExternalMountRegisterPayload(targetPath, 'unianki')"))
    assert.ok(body.includes(".call('storage', 'mounts.add', registerPayload)"))
    assert.ok(body.includes('.catch(() => null)'))
})

test('package.json: contributes unianki.workingDir and unianki.selectWorkingDir in unianki.templates view/title', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    assert.equal(pkg.version, '2.0.0')

    const workingDirProp = pkg.contributes.configuration.properties['unianki.workingDir']
    assert.ok(workingDirProp)
    assert.equal(workingDirProp.type, 'string')
    assert.equal(workingDirProp.default, '')

    const cmd = pkg.contributes.commands.find(c => c.command === 'unianki.selectWorkingDir')
    assert.ok(cmd)
    assert.equal(cmd.title, 'UniAnki: 挂载 / 切换工作目录...')
    assert.equal(cmd.icon, '$(folder-opened)')

    const viewTitle = pkg.contributes.menus['view/title'].find(
        m => m.command === 'unianki.selectWorkingDir' && m.when === 'view == unianki.templates',
    )
    assert.ok(viewTitle)
})

test('folderMountPicker: capability discovery distinguishes disabled/unauthorized/RPC failure and deduplicates mounts', async () => {
    const disabled = discoverUniStorageAvailability({
        getModule: id => (id === 'union.unistorage' ? { id, state: 'disabled', enabled: false } : undefined),
    })
    assert.equal(disabled.available, false)
    assert.equal(disabled.reasonCode, 'UNISTORAGE_DISABLED')
    assert.equal(disabled.alternativeAction.mode, 'external')

    const disabledRes = await resolveUniStorageMountQuery(disabled, async () => ({ mounts: [] }))
    assert.equal(disabledRes.ok, false)
    assert.equal(disabledRes.errorCode, 'UNISTORAGE_DISABLED')
    assert.equal(disabledRes.fallbackMode, 'external')

    const unauth = discoverUniStorageAvailability({
        getModule: id => (id === 'union.unistorage' ? { id, state: 'active', enabled: true } : undefined),
        hasCapability: () => false,
    })
    assert.equal(unauth.available, false)
    assert.equal(unauth.reasonCode, 'UNISTORAGE_UNAUTHORIZED')

    const okAvail = discoverUniStorageAvailability({
        getModule: id => (id === 'union.unistorage' ? { id, state: 'active', enabled: true } : undefined),
        hasCapability: () => true,
    })
    assert.equal(okAvail.available, true)
    const rpcFail = await resolveUniStorageMountQuery(okAvail, async () => {
        throw new Error('ECONNREFUSED')
    })
    assert.equal(rpcFail.ok, false)
    assert.equal(rpcFail.errorCode, 'UNISTORAGE_RPC_FAILED')

    const first = registerWorkingDirMount([], '/tmp/anki-ws/')
    assert.equal(first.status, 'mounted')
    assert.equal(first.deduplicated, false)
    const dup = registerWorkingDirMount(first.mounts, '/tmp/anki-ws')
    assert.equal(dup.status, 'duplicate')
    assert.equal(dup.deduplicated, true)
    assert.equal(dup.mounts.length, 1)
})
