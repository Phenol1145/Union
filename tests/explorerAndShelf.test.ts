import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
    shelf,
    addToShelf,
    removeFromShelf,
    clearShelf,
    stepShelf,
    activeShelfItem,
} from '@/services/shelf'

let mockConfiguredVaultDir: string | undefined
void mockConfiguredVaultDir

vi.mock('../vscode-unimap/src/gateway', async () => {
    const h = await import('./helpers/gatewayHarness')
    return h.makeUnimapGatewayMock()
})

vi.mock('vscode', () => {
    class MockTreeItem {
        description?: string
        tooltip?: string
        iconPath?: any
        contextValue?: string
        command?: any
        resourceUri?: any
        constructor(public label: string, public collapsibleState?: any) {}
    }

    class MockThemeIcon {
        static Folder = new MockThemeIcon('folder')
        static File = new MockThemeIcon('file')
        constructor(public id: string, public color?: any) {}
    }

    class MockEventEmitter<T> {
        private listeners: ((e: T) => void)[] = []
        event = (listener: (e: T) => void) => {
            this.listeners.push(listener)
            return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener) } }
        }
        fire(data: T) {
            for (const l of [...this.listeners]) l(data)
        }
        dispose() {
            this.listeners = []
        }
    }

    return {
        TreeItem: MockTreeItem,
        TreeItemCollapsibleState: {
            None: 0,
            Collapsed: 1,
            Expanded: 2,
        },
        ThemeIcon: MockThemeIcon,
        ThemeColor: class { constructor(public id: string) {} },
        EventEmitter: MockEventEmitter,
        window: {
            showInformationMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            showInputBox: vi.fn(),
            showQuickPick: vi.fn(),
            createTreeView: vi.fn((_id: string, opts: any) => ({
                description: '',
                title: '',
                dispose: vi.fn(),
                reveal: vi.fn(),
                ...opts,
            })),
        },
        commands: {
            executeCommand: vi.fn(),
            registerCommand: vi.fn(),
        },
        workspace: {
            getConfiguration: vi.fn(() => ({
                get: (key: string) => {
                    if (key === 'vaultPath') return mockConfiguredVaultDir
                    return undefined
                },
                update: vi.fn(),
            })),
            workspaceFolders: [],
            createFileSystemWatcher: vi.fn(() => ({
                onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
                onDidCreate: vi.fn(() => ({ dispose: vi.fn() })),
                onDidDelete: vi.fn(() => ({ dispose: vi.fn() })),
                dispose: vi.fn(),
            })),
        },
        Uri: {
            file: (fsPath: string) => ({ fsPath, scheme: 'file' }),
            parse: (uriStr: string) => ({ fsPath: uriStr, scheme: 'unimap' }),
        },
        RelativePattern: class {
            constructor(public base: any, public pattern: string) {}
        },
    }
})

import { harnessState, startHarnessVault } from './helpers/gatewayHarness'

const getMapsView = async () => await import('../vscode-unimap/src/mapsView' as any)
const getVolFs = async () => await import('../vscode-unimap/src/volFs' as any)

describe('Explorer, Toolbar Separation & Shelf Command System', () => {

    beforeAll(async () => {
        await startHarnessVault()
    })

    afterAll(async () => {
        await harnessState.current?.stop()
    })

    beforeEach(async () => {
        mockConfiguredVaultDir = undefined
        const c = harnessState.current!.client
        // 清理全部文件（vault.list 只覆盖 .um/.olook；.mmd 需经 listEntries 捕获）
        for (const e of await c.vault.listEntries({})) {
            if (e.kind === 'folder') await c.vault.deleteFolder({ dir: e.path })
            else await c.vault.delete({ file: e.path })
        }
        clearShelf()
    })

    describe('1. Explorer 纯正文件资源管理器形式 (mapsView)', () => {
        it('初始化后 getChildren 呈现远端 vault 直系根目录项（薄客户端）', async () => {
            const { MapsView, createMap, createFolderDialog } = await getMapsView()
            const { pingVault } = await getVolFs()
            const vscodeMock = await import('vscode')
            ;(vscodeMock.window as any).showInputBox = vi.fn().mockResolvedValue('Docs')

            await pingVault()
            await createMap('')
            await createFolderDialog(undefined, true)

            const mapsView = new MapsView()
            const fakeTreeView = { description: '' } as any
            mapsView.bindTreeView(fakeTreeView)
            await mapsView.updateViewTitle()
            // 1851841 起：标题仅呈现 Vault 名称（服务端地址配置已解耦至顶层 UI）
            expect(fakeTreeView.description).toContain('Vault:')

            const rootItems = await mapsView.getChildren()
            expect(rootItems.length).toBeGreaterThan(0)
            // 根层级为纯目录内容（server-header 已移除，Vault 切换由视图顶栏和状态栏承载）
            expect(rootItems.every((item: any) => item.kind === 'map' || item.kind === 'folder')).toBe(true)

            const folderItem = rootItems.find((item: any) => item.kind === 'folder')
            const mapItem = rootItems.find((item: any) => item.kind === 'map')

            expect(folderItem).toBeDefined()
            expect(mapItem).toBeDefined()

            if (folderItem) {
                const ti = mapsView.getTreeItem(folderItem)
                expect(ti.collapsibleState).toBe(1) // Collapsed
                expect(ti.contextValue).toBe('unimap.folder')
                expect(ti.resourceUri).toBeDefined()
                expect(ti.iconPath).toBeDefined()
            }

            if (mapItem) {
                const ti = mapsView.getTreeItem(mapItem)
                expect(ti.collapsibleState).toBe(0) // None
                // createMap 现默认产出 .mmd（Mermaid mindmap DSL）
                expect(ti.contextValue).toBe('unimap.mmd')
                expect(ti.resourceUri).toBeDefined()
                expect(ti.command?.command).toBe('unimap.openMap')
            }
        })

        it('支持多级子目录递归下钻（vault 相对路径）', async () => {
            const { MapsView, createMap } = await getMapsView()
            const { gatewayClient } = await import('../vscode-unimap/src/gateway')

            await gatewayClient().vault.ensureFolder({ dir: 'Level1/Level2' })
            await createMap('Level1/Level2')

            const mapsView = new MapsView()
            const rootItems = await mapsView.getChildren()
            const l1 = rootItems.find((i: any) => i.path === 'Level1')
            expect(l1).toBeDefined()

            const l1Children = await mapsView.getChildren(l1!)
            const l2 = l1Children.find((i: any) => i.path === 'Level1/Level2')
            expect(l2).toBeDefined()

            const l2Children = await mapsView.getChildren(l2!)
            expect(l2Children.some((i: any) => i.kind === 'map')).toBe(true)
        })

        it('createMap 新建标准 .mmd 思维导图：未命名导图 → 未命名导图(1) → 未命名导图(2)', async () => {
            const { createMap } = await getMapsView()
            const { gatewayClient } = await import('../vscode-unimap/src/gateway')

            const f1 = await createMap('')
            const f2 = await createMap('')
            const f3 = await createMap('')

            expect(f1).toBe('未命名导图.mmd')
            expect(f2).toBe('未命名导图(1).mmd')
            expect(f3).toBe('未命名导图(2).mmd')

            const f4 = await createMap('子目录')
            expect(f4).toBe('子目录/未命名导图.mmd')

            // 内容为标准 Mermaid mindmap DSL（服务端原样落盘）
            const { text } = await gatewayClient().vault.readText({ file: f1 })
            expect(text).toBe('mindmap\n  root((未命名导图))\n    分支一\n    分支二\n')
        })

        it('duplicateMap 克隆命名：foo.um → foo(1).um → foo(2).um，document.name 同步', async () => {
            const { duplicateMap } = await getVolFs()
            const { gatewayClient } = await import('../vscode-unimap/src/gateway')
            const mk = (name: string) => ({
                version: '1.0.0',
                app: 'Unimap',
                document: { id: `doc-${name}`, name, root: { id: `root-${name}`, text: name, children: [] }, layout: 'mind', theme: 'light' },
            })
            await gatewayClient().vault.write({ file: '克隆源.um', document: mk('克隆源') })

            const c1 = await duplicateMap('克隆源.um')
            expect(c1).toBe('克隆源(1).um')
            const c2 = await duplicateMap('克隆源.um')
            expect(c2).toBe('克隆源(2).um')

            const copy: any = await gatewayClient().vault.read({ file: c1 })
            expect(copy.document.name).toBe('克隆源(1)')
            expect(copy.document.root.text).toBe('克隆源(1)')

            // 已带 (N) 尾缀的源：剥离后继续派生（克隆源(3).um → 克隆源(4).um）
            await gatewayClient().vault.write({ file: '克隆源(3).um', document: mk('克隆源(3)') })
            const c4 = await duplicateMap('克隆源(3).um')
            expect(c4).toBe('克隆源(4).um')
        })
    })

    describe('2. 从侧边栏工具栏剥离文档与导出', () => {
        it('src/sidebar/main.ts 工具栏不再包含新建导图/导入/导出功能', () => {
            const sidebarCode = fs.readFileSync(path.resolve(__dirname, '../src/sidebar/main.ts'), 'utf8')
            expect(sidebarCode).not.toContain("title: '文档与导出'")
            expect(sidebarCode).not.toContain('renderExportMenu')
            expect(sidebarCode).not.toContain("'new-doc'")
            expect(sidebarCode).not.toContain("'export-png'")
            expect(sidebarCode).not.toContain("'export-svg'")
            expect(sidebarCode).not.toContain("'export-md'")
            expect(sidebarCode).not.toContain("'export-xmind'")
        })

        it('vscode/package.json 中注册全局导出与导入命令及 Editor Title 菜单', () => {
            const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../vscode-unimap/package.json'), 'utf8'))
            const cmdIds = pkg.contributes.commands.map((c: any) => c.command)

            expect(cmdIds).toContain('unimap.exportPng')
            expect(cmdIds).toContain('unimap.exportSvg')
            expect(cmdIds).toContain('unimap.exportMarkdown')
            expect(cmdIds).toContain('unimap.exportJson')
            expect(cmdIds).toContain('unimap.exportXmind')
            expect(cmdIds).toContain('unimap.importMap')

            // 薄客户端化：本地资源管理器集成（revealInOS/revealVault）已移除
            expect(cmdIds).not.toContain('unimap.revealInOS')
            expect(cmdIds).not.toContain('unimap.revealVault')

            // 验证 submenus（view/title 展示需要 icon）
            expect(pkg.contributes.submenus.some((s: any) => s.id === 'unimap.exportSubmenu')).toBe(true)
            const exportSubmenu = pkg.contributes.submenus.find((s: any) => s.id === 'unimap.exportSubmenu')
            expect(exportSubmenu.icon).toBe('$(export)')

            // 导入/导出已迁至侧边栏 Vault 视图（view/title），不再占用 editor/title
            const editorTitleMenus = pkg.contributes.menus['editor/title']
            expect(editorTitleMenus.some((m: any) => m.submenu === 'unimap.exportSubmenu')).toBe(false)
            expect(editorTitleMenus.some((m: any) => m.command === 'unimap.importMap')).toBe(false)

            const viewTitleMenus = pkg.contributes.menus['view/title']
            expect(viewTitleMenus.some((m: any) =>
                m.command === 'unimap.importMap' && m.when === 'view == unimap.maps')).toBe(true)
            expect(viewTitleMenus.some((m: any) =>
                m.submenu === 'unimap.exportSubmenu' && m.when === 'view == unimap.maps')).toBe(true)

            // 验证 view/item/context 不再包含本地资源管理器项
            const contextMenus = pkg.contributes.menus['view/item/context']
            expect(contextMenus.some((m: any) => m.command === 'unimap.revealInOS')).toBe(false)
        })
    })

    describe('3. 缓存栏（Shelf）Command 与 Keybinding 原生驱动体系', () => {
        it('vscode/package.json 注册全部原生缓存栏命令与默认快捷键', () => {
            const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../vscode-unimap/package.json'), 'utf8'))
            const cmdIds = pkg.contributes.commands.map((c: any) => c.command)

            const expectedShelfCommands = [
                'unimap.shelf.pasteChild',
                'unimap.shelf.pasteSibling',
                'unimap.shelf.replace',
                'unimap.shelf.releaseSlot',
                'unimap.shelf.clearAll',
                'unimap.shelf.prevSlot',
                'unimap.shelf.nextSlot',
            ]

            for (const cmd of expectedShelfCommands) {
                expect(cmdIds).toContain(cmd)
            }

            const keybindings = pkg.contributes.keybindings
            expect(keybindings).toBeDefined()

            const keyMap = new Map(keybindings.map((k: any) => [k.command, k.key]))
            expect(keyMap.get('unimap.shelf.pasteChild')).toBe('p')
            expect(keyMap.get('unimap.shelf.pasteSibling')).toBe('shift+p')
            expect(keyMap.get('unimap.shelf.replace')).toBe('r')
            expect(keyMap.get('unimap.shelf.releaseSlot')).toBe('x')
            expect(keyMap.get('unimap.shelf.clearAll')).toBe('shift+x')
            expect(keyMap.get('unimap.shelf.prevSlot')).toBe('[')
            expect(keyMap.get('unimap.shelf.nextSlot')).toBe(']')

            // 验证 7 个缓存栏快捷键的 when 条件拥抱 VSCode 原生上下文
            const shelfCommands = [
                'unimap.shelf.pasteChild',
                'unimap.shelf.pasteSibling',
                'unimap.shelf.replace',
                'unimap.shelf.releaseSlot',
                'unimap.shelf.clearAll',
                'unimap.shelf.prevSlot',
                'unimap.shelf.nextSlot',
            ]
            const shelfBindings = keybindings.filter((k: any) => shelfCommands.includes(k.command))
            expect(shelfBindings.length).toBe(7)
            expect(shelfBindings.every((k: any) => k.when && k.when.includes('unimap.editorActive'))).toBe(true)
        })

        it('缓存栏槽位收集、切换、释放与清空操作', () => {
            expect(shelf.items.length).toBe(0)

            // 模拟 y 键收集第 1 项
            const res1 = addToShelf('doc-1', 'node-1', 'Doc1', 'First Node')
            expect(res1.created).toBe(true)
            expect(shelf.items.length).toBe(1)
            expect(shelf.activeIndex).toBe(0)
            expect(activeShelfItem()?.text).toBe('First Node')

            // 模拟 y 键收集第 2 项
            const res2 = addToShelf('doc-1', 'node-2', 'Doc1', 'Second Node')
            expect(res2.created).toBe(true)
            expect(shelf.items.length).toBe(2)
            expect(shelf.activeIndex).toBe(1)
            expect(activeShelfItem()?.text).toBe('Second Node')

            // 模拟 [ 切换上一槽位
            stepShelf(-1)
            expect(shelf.activeIndex).toBe(0)
            expect(activeShelfItem()?.text).toBe('First Node')

            // 模拟 ] 切换下一槽位
            stepShelf(1)
            expect(shelf.activeIndex).toBe(1)
            expect(activeShelfItem()?.text).toBe('Second Node')

            // 模拟 x 释放当前槽位
            removeFromShelf(shelf.activeIndex)
            expect(shelf.items.length).toBe(1)
            expect(shelf.activeIndex).toBe(0)
            expect(activeShelfItem()?.text).toBe('First Node')

            // 模拟 Shift+X 清空全部槽位
            clearShelf()
            expect(shelf.items.length).toBe(0)
            expect(activeShelfItem()).toBeNull()
        })

        it('侧边栏与 Command 分发动作同构性', () => {
            const sidebarCode = fs.readFileSync(path.resolve(__dirname, '../src/sidebar/main.ts'), 'utf8')
            const extensionCode = fs.readFileSync(path.resolve(__dirname, '../vscode-unimap/src/extension.ts'), 'utf8')
            const canvasCode = fs.readFileSync(path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue'), 'utf8')

            // 侧边栏按钮派发的 action 与 extension 中 Command 派发的 action 严格同构
            const actions = [
                'shelf-paste-child',
                'shelf-paste-sibling',
                'shelf-replace',
                'shelf-release',
                'shelf-clear',
                'shelf-prev',
                'shelf-next',
            ]

            for (const act of actions) {
                expect(sidebarCode).toContain(act)
                expect(extensionCode).toContain(act)
                expect(canvasCode).toContain(act)
            }
        })

        it('侧边栏就绪握手与 VSCode 导图控制 Commands 对齐', () => {
            const sidebarCode = fs.readFileSync(path.resolve(__dirname, '../src/sidebar/main.ts'), 'utf8')
            const extensionCode = fs.readFileSync(path.resolve(__dirname, '../vscode-unimap/src/extension.ts'), 'utf8')
            const appCode = fs.readFileSync(path.resolve(__dirname, '../src/App.vue'), 'utf8')

            // 1. 握手协议就绪信号
            expect(sidebarCode).toContain("send('sidebar-ready')")
            expect(extensionCode).toContain("action === 'sidebar-ready'")
            // 侧边栏 shelf-select 点击动作在 App.vue 命令路由中有对位消费
            expect(appCode).toContain("case 'shelf-select'")

            // 2. Tab 切换与 activeMapEntry 保护
            expect(extensionCode).toContain('vscode.window.tabGroups.onDidChangeTabs')
            expect(extensionCode).toContain('vscode.window.tabGroups.onDidChangeTabGroups')

            // 3. 对齐导图基础命令
            const mindmapCommands = [
                'unimap.undo',
                'unimap.redo',
                'unimap.addChildNode',
                'unimap.addSiblingNode',
                'unimap.deleteNode',
                'unimap.editNode',
                'unimap.navLeft',
                'unimap.navRight',
                'unimap.navUp',
                'unimap.navDown',
            ]
            for (const cmd of mindmapCommands) {
                expect(extensionCode).toContain(`vscode.commands.registerCommand('${cmd}'`)
            }
        })
    })
})
