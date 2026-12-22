import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { isDirectoryCycle } from '../packages/uniengine/src/kernels/vault/moveGuard'
import { setActivePinia, createPinia } from 'pinia'

// Mock vscode module before importing vscode extension modules
const mockTabs: any[] = []
const mockCommandsExecuted: Array<{ command: string; args: any[] }> = []

import { harnessState, startHarnessVault } from './helpers/gatewayHarness'

const harnessClient = () => harnessState.current!.client

vi.mock('../vscode-unimap/src/gateway', async () => {
    const h = await import('./helpers/gatewayHarness')
    return h.makeUnimapGatewayMock()
})

vi.mock('vscode', () => {
    return {
        window: {
            showInformationMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            tabGroups: {
                get all() {
                    return [{
                        viewColumn: 1,
                        tabs: mockTabs,
                    }]
                },
                close: vi.fn((tab: any) => {
                    const idx = mockTabs.indexOf(tab)
                    if (idx >= 0) mockTabs.splice(idx, 1)
                    return Promise.resolve(true)
                }),
            },
        },
        commands: {
            executeCommand: vi.fn((command: string, ...args: any[]) => {
                mockCommandsExecuted.push({ command, args })
                return Promise.resolve()
            }),
        },
        workspace: {
            getConfiguration: vi.fn(() => ({
                get: vi.fn(),
            })),
            createFileSystemWatcher: vi.fn(() => ({
                onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
                onDidCreate: vi.fn(() => ({ dispose: vi.fn() })),
                onDidDelete: vi.fn(() => ({ dispose: vi.fn() })),
                dispose: vi.fn(),
            })),
        },
        Uri: {
            file: (fsPath: string) => ({ fsPath, scheme: 'file', toString: () => `file://${fsPath}` }),
            parse: (uriStr: string) => ({
                fsPath: uriStr,
                scheme: uriStr.startsWith('unimap-vault:') ? 'unimap-vault' : 'file',
                path: uriStr.replace(/^unimap-vault:/, ''),
                query: '',
                toString: () => uriStr,
            }),
        },
        RelativePattern: class {
            constructor(public base: any, public pattern: string) {}
        },
        ViewColumn: {
            Active: -1,
            One: 1,
        },
    }
})

// Dynamic import to avoid vue-tsc resolving @types/vscode in root tsconfig
const getVolFs = async () => await import('../vscode-unimap/src/volFs' as any)
const getExtension = async () => await import('../vscode-unimap/src/extension' as any)

import { createDirtyTracker } from '@/services/dirtyTracker'
import { syncMindMapName } from '@/utils/documentName'
import { useMapStore } from '@/stores/mapStore'
import type { MindMapDocument } from '@/types'

beforeAll(async () => {
    await startHarnessVault()
})

afterAll(async () => {
    await harnessState.current?.stop()
})

beforeEach(async () => {
    // 清空挂具 vault 内导图，隔离用例
    const c = harnessClient()
    for (const f of await c.vault.list({})) await c.vault.delete({ file: f })
    mockTabs.length = 0
    mockCommandsExecuted.length = 0
    setActivePinia(createPinia())
})

describe('缺陷一与缺陷二：导图文件重命名与 root 节点名称双向自动同步', () => {
    it('volFs.renameMap（远端）：重命名时强制同步 document.name 与 document.root.text', async () => {
        const { renameMap } = await getVolFs()
        const initialDoc = {
            version: '1.0.0',
            app: 'Unimap',
            document: {
                id: 'doc-1',
                name: '旧导图',
                root: {
                    id: 'root-1',
                    text: '旧导图',
                    children: [{ id: 'c1', text: '子节点 1', children: [] }],
                },
                layout: 'mind',
                theme: 'light',
            },
        }
        await harnessClient().vault.write({ file: '旧导图.um', document: initialDoc })

        const newPath = await renameMap('旧导图.um', '新核心系统')
        expect(newPath).toBe('新核心系统.um')

        const data: any = await harnessClient().vault.read({ file: newPath })
        expect(data.document.name).toBe('新核心系统')
        expect(data.document.root.text).toBe('新核心系统')
        expect(data.document.root.children).toHaveLength(1)
        expect(data.document.root.children[0].text).toBe('子节点 1')
    })

    it('volFs.renameMap（远端）：重命名 .olook 文件时同样保持 root 与 name 同步', async () => {
        const { renameMap } = await getVolFs()
        await harnessClient().vault.write({
            file: '知识库.olook',
            document: {
                version: '1.0.0',
                app: 'Unimap',
                document: { id: 'doc-2', name: '知识库', root: { id: 'root-2', text: '知识库', children: [] } },
            },
        })

        const newPath = await renameMap('知识库.olook', '分布式算法')
        expect(newPath).toBe('分布式算法.olook')

        const data: any = await harnessClient().vault.read({ file: newPath })
        expect(data.document.name).toBe('分布式算法')
        expect(data.document.root.text).toBe('分布式算法')
    })

    it('volFs.renameMap（远端）：目标名冲突时抛出 CONFLICT 且双方文件原样保留', async () => {
        const { renameMap } = await getVolFs()
        const mk = (name: string) => ({
            version: '1.0.0',
            app: 'Unimap',
            document: {
                id: `doc-${name}`,
                name,
                root: { id: `root-${name}`, text: name, children: [] },
                layout: 'mind',
                theme: 'light',
            },
        })
        await harnessClient().vault.write({ file: '已有甲.um', document: mk('已有甲') })
        await harnessClient().vault.write({ file: '待改乙.um', document: mk('待改乙') })

        await expect(renameMap('待改乙.um', '已有甲')).rejects.toMatchObject({ code: 'CONFLICT' })

        // 双方文件均完好、内容身份未被改写、不派生 (N) 副本
        const keptA: any = await harnessClient().vault.read({ file: '已有甲.um' })
        expect(keptA.document.name).toBe('已有甲')
        const keptB: any = await harnessClient().vault.read({ file: '待改乙.um' })
        expect(keptB.document.name).toBe('待改乙')
        const files = await harnessClient().vault.list({})
        expect(files.some((f: string) => /已有甲\(\d+\)\.um$/.test(f))).toBe(false)
    })

    it('volFs.renameMap（远端）：纯大小写重命名 english.um → English.um 成功且目录项大小写更新', async () => {
        const { renameMap } = await getVolFs()
        const mk = (name: string) => ({
            version: '1.0.0',
            app: 'Unimap',
            document: {
                id: `doc-${name}`,
                name,
                root: { id: `root-${name}`, text: name, children: [] },
                layout: 'mind',
                theme: 'light',
            },
        })
        await harnessClient().vault.write({ file: 'english.um', document: mk('english') })

        const newPath = await renameMap('english.um', 'English')
        expect(newPath).toBe('English.um')

        const entries = await fs.promises.readdir(harnessState.current!.vaultRoot)
        expect(entries).toContain('English.um')
        expect(entries).not.toContain('english.um')
        expect(entries.some((e) => /^English\(\d+\)\.um$/.test(e))).toBe(false)

        const data: any = await harnessClient().vault.read({ file: 'English.um' })
        expect(data.document.name).toBe('English')
        expect(data.document.root.text).toBe('English')
    })

    it('画布编辑 root 节点时：自动将 document.name 同步设置为根节点文本', () => {
        const store = useMapStore()
        const rootId = 'root-test'
        const doc: MindMapDocument = {
            id: 'doc-3',
            name: '初始名称',
            root: { id: rootId, text: '初始名称', isExpanded: true, children: [{ id: 'child-1', text: '子节点', isExpanded: true, children: [] }] },
            layout: 'mind',
            theme: 'light',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            version: '1.0.0',
        }
        store.loadDocument(doc)

        // 修改根节点文本
        store.updateNodeText(rootId, '全局架构规划')
        expect(store.document.root.text).toBe('全局架构规划')
        expect(store.document.name).toBe('全局架构规划')

        // 修改子节点文本不应影响 document.name
        store.updateNodeText('child-1', '模块 A')
        expect(store.document.root.text).toBe('全局架构规划')
        expect(store.document.name).toBe('全局架构规划')
    })

    it('syncMindMapName 保存时兜底与一致性校验', () => {
        const doc: MindMapDocument = {
            id: 'doc-4',
            name: '旧名字',
            root: { id: 'r4', text: '微服务网关设计', isExpanded: true, children: [] },
            layout: 'mind',
            theme: 'light',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            version: '1.0.0',
        }
        syncMindMapName(doc)
        expect(doc.name).toBe('微服务网关设计')

        // 中心主题占位符自动迁移
        doc.root.text = '中心主题'
        doc.name = '已命名的业务'
        syncMindMapName(doc)
        expect(doc.root.text).toBe('已命名的业务')
        expect(doc.name).toBe('已命名的业务')
    })

    it('dirtyTracker.renameDoc：重命名后更新文档模型并标记为洁净状态', () => {
        const tracker = createDirtyTracker()
        const doc: MindMapDocument = {
            id: 'doc-5',
            name: '旧名',
            root: { id: 'r5', text: '旧名', isExpanded: true, children: [] },
            layout: 'mind',
            theme: 'light',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            version: '1.0.0',
        }
        tracker.markSaved(doc)
        expect(tracker.isDirty(doc)).toBe(false)

        tracker.renameDoc(doc, '新工程名')
        expect(doc.name).toBe('新工程名')
        expect(doc.root.text).toBe('新工程名')
        // renameDoc 会同步刷新 saved 快照，因此仍保持洁净
        expect(tracker.isDirty(doc)).toBe(false)
    })

    it('handleMapRenamed：关闭旧虚拟文档标签并在原位置打开新标签', async () => {
        const { handleMapRenamed } = await getExtension()
        const oldPath = 'old-editor.um'
        const newPath = 'new-editor.um'
        await harnessClient().vault.write({ file: newPath, document: { version: '1.0.0', app: 'Unimap', document: { id: 'x', name: 'new', root: { id: 'r', text: 'new', children: [] } } } })

        mockTabs.length = 0
        mockCommandsExecuted.length = 0
        mockTabs.push({
            input: {
                uri: { fsPath: `unimap-vault:/${oldPath}`, scheme: 'unimap-vault', path: `/${oldPath}`, toString: () => `unimap-vault:/${oldPath}` },
            },
        })

        await handleMapRenamed(oldPath, newPath)

        expect(mockTabs).toHaveLength(0)
        const openCall = mockCommandsExecuted.find(c => c.command === 'vscode.openWith')
        expect(openCall).toBeDefined()
        expect(String(openCall?.args[0]?.path ?? '')).toContain(newPath)
        expect(openCall?.args[1]).toBe('unimap.editor')
    })
})

describe('vault.renameEntry：文件夹与条目重命名（纯大小写放行 / 同名冲突拒绝）', () => {
    it('Windows 同目录只改大小写时允许通过，嵌套目标及原路径仍受保护', () => {
        const src = 'C:/vault/tools'
        expect(isDirectoryCycle(src, 'C:/vault/Tools', path.win32)).toBe(false)
        expect(isDirectoryCycle(src, src, path.win32)).toBe(true)
        expect(isDirectoryCycle(src, 'C:/vault/Tools/child', path.win32)).toBe(true)
        expect(isDirectoryCycle(src, 'C:/vault/tools/..cache', path.win32)).toBe(true)
        expect(isDirectoryCycle('/vault/tools', '/vault/tools/..cache', path.posix)).toBe(true)
        expect(isDirectoryCycle('/vault/tools', '/vault/tools2', path.posix)).toBe(false)
    })

    it('文件夹纯大小写重命名 tools → Tools 成功且目录项大小写更新', async () => {
        const root = harnessState.current!.vaultRoot
        await fs.promises.mkdir(path.join(root, 'tools'), { recursive: true })

        const res = await harnessClient().vault.renameEntry({ path: 'tools', newName: 'Tools' })
        expect(res.from).toBe('tools')
        expect(res.to).toBe('Tools')

        const entries = await fs.promises.readdir(root)
        expect(entries).toContain('Tools')
        expect(entries).not.toContain('tools')
        expect(entries.some((e) => /^Tools\(\d+\)$/.test(e))).toBe(false)
    })

    it('文件夹重命名到已存在的不同文件夹 dirA → dirB 抛出 CONFLICT 且双方保留', async () => {
        const root = harnessState.current!.vaultRoot
        await fs.promises.mkdir(path.join(root, 'dirA'), { recursive: true })
        await fs.promises.mkdir(path.join(root, 'dirB'), { recursive: true })

        await expect(
            harnessClient().vault.renameEntry({ path: 'dirA', newName: 'dirB' }),
        ).rejects.toMatchObject({ code: 'CONFLICT' })

        const entries = await fs.promises.readdir(root)
        expect(entries).toContain('dirA')
        expect(entries).toContain('dirB')
        expect(entries.some((e) => /^dirB\(\d+\)$/.test(e))).toBe(false)
    })

    it('文件 a.um → A.um 纯大小写重命名成功（FileSystemProvider.rename 通路）', async () => {
        const root = harnessState.current!.vaultRoot
        await harnessClient().vault.write({
            file: 'a.um',
            document: {
                version: '1.0.0',
                app: 'Unimap',
                document: {
                    id: 'doc-a2A',
                    name: 'a',
                    root: { id: 'root-a2A', text: 'a', children: [] },
                    layout: 'mind',
                    theme: 'light',
                },
            },
        })

        const res = await harnessClient().vault.renameEntry({ path: 'a.um', newName: 'A.um' })
        expect(res.from).toBe('a.um')
        expect(res.to).toBe('A.um')

        const entries = await fs.promises.readdir(root)
        expect(entries).toContain('A.um')
        expect(entries).not.toContain('a.um')
        expect(entries.some((e) => /^A\(\d+\)\.um$/.test(e))).toBe(false)
    })
})
