import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
    buildExternalMountRegisterPayload,
    buildFolderMountModeItems,
    buildUniStorageFolderItems,
    filterEntriesByRelPath,
    formatActiveWorkingDirDescription,
    isUniStorageInstalled,
    resolveVaultRelPath,
} from '../src/folderMountPicker'

describe('UniMap 统一工作目录挂载选择器（folderMountPicker）', () => {
    it('isUniStorageInstalled: 检测 union.unistorage 与历史 union.unimaterials', () => {
        expect(isUniStorageInstalled(id => (id === 'union.unistorage' ? { id } : undefined))).toBe(true)
        expect(isUniStorageInstalled(id => (id === 'union.unimaterials' ? { id } : undefined))).toBe(true)
        expect(isUniStorageInstalled(() => undefined)).toBe(false)
        expect(isUniStorageInstalled(id => (id === 'union.unipapers' ? { id } : undefined))).toBe(false)
    })

    it('buildFolderMountModeItems(true): 同时给出 UniStorage 受管文件夹与外部文件夹两个选项', () => {
        const items = buildFolderMountModeItems(true)
        expect(items).toHaveLength(2)
        expect(items[0].mode).toBe('unistorage')
        expect(items[0].label).toContain('挂载 UniStorage 受管文件夹')
        expect(items[1].mode).toBe('external')
        expect(items[1].label).toContain('挂载外部文件夹')
    })

    it('buildFolderMountModeItems(false): 未安装 UniStorage 时仅给出外部文件夹选项（不含第一项）', () => {
        const items = buildFolderMountModeItems(false)
        expect(items).toHaveLength(1)
        expect(items[0].mode).toBe('external')
        expect(items[0].label).toContain('挂载外部文件夹')
        expect(items.some(i => i.mode === 'unistorage')).toBe(false)
    })

    it('buildUniStorageFolderItems: 合并 mounts / zones / workspaceRoot 并按路径去重', () => {
        const items = buildUniStorageFolderItems({
            mounts: [
                {
                    id: 'm1',
                    absPath: '/data/ws/unimap/',
                    role: 'workspace',
                    zoneSlug: 'unimap',
                    label: '导图工作区',
                },
            ],
            zones: [
                {
                    slug: 'unimap',
                    name: 'unimap',
                    label: 'UniMap 分区',
                    relPath: 'unimap',
                    absPath: '/data/ws/unimap',
                    fileCount: 5,
                    dirCount: 2,
                },
                {
                    slug: 'notes',
                    name: 'notes',
                    label: '笔记分区',
                    relPath: 'notes',
                    absPath: '/data/ws/notes',
                    fileCount: 12,
                    dirCount: 3,
                },
            ],
            workspaceRoot: '/data/ws',
        })
        expect(items).toHaveLength(3)
        expect(items[0]).toMatchObject({ absPath: '/data/ws/unimap', source: 'mount' })
        expect(items[1]).toMatchObject({ absPath: '/data/ws/notes', source: 'zone' })
        expect(items[2]).toMatchObject({ absPath: '/data/ws', source: 'workspaceRoot' })
    })

    it('package.json 声明 unimap.mountWorkingDir 命令、明确区分全局切换 Vault，且版本升至 2.0.0', () => {
        const pkg = JSON.parse(
            fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
        )
        expect(pkg.version).toBe('2.0.0')

        const cmd = pkg.contributes.commands.find(
            (c: { command: string }) => c.command === 'unimap.mountWorkingDir',
        )
        expect(cmd).toBeDefined()
        expect(cmd.title).toBe('UniMap: 挂载工作目录...')
        expect(cmd.icon).toBe('$(folder-opened)')

        const switchVaultCmd = pkg.contributes.commands.find(
            (c: { command: string }) => c.command === 'unimap.switchVault',
        )
        expect(switchVaultCmd).toBeDefined()
        expect(switchVaultCmd.title).toBe('UniMap: 切换全局 Vault')

        const viewTitle = pkg.contributes.menus['view/title'].find(
            (m: { command?: string; when?: string }) =>
                m.command === 'unimap.mountWorkingDir' && m.when === 'view == unimap.maps',
        )
        expect(viewTitle).toBeDefined()
    })

    it('buildFolderMountModeItems: 已限定工作目录作用域时追加重置为整个 Vault 选项', () => {
        const items = buildFolderMountModeItems(true, { hasActiveScope: true })
        expect(items).toHaveLength(3)
        expect(items[2].mode).toBe('reset')
        expect(items[2].label).toContain('重置为整个 Vault')

        const itemsWithoutStorage = buildFolderMountModeItems(false, { hasActiveScope: true })
        expect(itemsWithoutStorage).toHaveLength(2)
        expect(itemsWithoutStorage[1].mode).toBe('reset')
    })

    it('buildExternalMountRegisterPayload: 构建 ownerPlugin=unimap 的 UniStorage 反向登记载荷', () => {
        const payload = buildExternalMountRegisterPayload('/Users/demo/external-maps/')
        expect(payload).toEqual({
            role: 'workspace',
            absPath: '/Users/demo/external-maps',
            label: 'external-maps',
            ownerPlugin: 'unimap',
        })
    })

    it('resolveVaultRelPath 与 filterEntriesByRelPath: 精准限定 MapsView 作用域', () => {
        expect(resolveVaultRelPath('/vault/root/notes/arch/', '/vault/root')).toBe('notes/arch')
        expect(resolveVaultRelPath('/vault/root', '/vault/root/')).toBe('')
        expect(resolveVaultRelPath('/external/other', '/vault/root')).toBeUndefined()

        const entries = [
            { path: 'notes/arch/system.um' },
            { path: 'notes/arch/sub/flow.mmd' },
            { path: 'notes/other/idea.um' },
            { path: 'root.um' },
        ]
        expect(filterEntriesByRelPath(entries, 'notes/arch')).toEqual([
            { path: 'notes/arch/system.um' },
            { path: 'notes/arch/sub/flow.mmd' },
        ])
        expect(filterEntriesByRelPath(entries, '')).toHaveLength(4)
    })

    it('formatActiveWorkingDirDescription: 清晰展示工作目录与所属 Vault', () => {
        expect(formatActiveWorkingDirDescription(null, 'MainVault', false)).toBe('Vault: MainVault')
        expect(
            formatActiveWorkingDirDescription(
                { absPath: '/vault/notes/arch', relPath: 'notes/arch', label: '架构图谱', source: 'unistorage' },
                'MainVault',
                false,
            ),
        ).toBe('工作目录: 架构图谱 · Vault: MainVault')
        expect(formatActiveWorkingDirDescription(null, 'MainVault', true)).toBe('UniGateway 离线')
    })

    it('mapsView.ts 中 mountWorkingDirDialog 绝不调用 vault.switchVault，且反向登记 ownerPlugin=unimap', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../src/mapsView.ts'), 'utf8')
        const startIdx = src.indexOf('export async function mountWorkingDirDialog')
        const endIdx = src.indexOf('export async function switchVaultDialog')
        expect(startIdx).toBeGreaterThan(-1)
        expect(endIdx).toBeGreaterThan(startIdx)

        const mountBody = src.slice(startIdx, endIdx)
        expect(mountBody).not.toContain('switchVaultTo')
        expect(mountBody).not.toContain('vault.switchVault')
        expect(mountBody).toContain("call('storage', 'mounts.add'")
        expect(mountBody).toContain("buildExternalMountRegisterPayload(absPath, 'unimap')")
        expect(mountBody).toContain('.catch(() => null)')
    })
})
