import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { listMermaidDiagramKinds } from '@uni/unimap-engine/sdk'

/**
 * Unimap 统一新建文件入口 (.um / .mmd) 单元测试：
 * 1. package.json：view/title 与文件夹右键菜单仅保留唯一新建入口，保留 newDiagram 向后兼容声明，版本 0.5.6
 * 2. QuickPick 分组结构：置顶 .um 与 Mermaid mindmap .mmd，其余 4 家族全谱系标注 .mmd 且无重复 mindmap
 * 3. .um 落盘路径：同步用户默认配置、根节点与文档名一致、自动去重与剥离重复扩展名、经 openMap 路由至 unimap.editor
 * 4. .mmd 落盘路径：mindmap 根节点对齐输入名、其余图型写入 starterDsl、自动去重与剥离 .mmd、经 openMap 路由至 unimap.mermaidEditor
 */

const state = vi.hoisted(() => ({
    entriesByDir: new Map<string, Array<{ kind: 'map' | 'folder'; name: string; path: string; mtimeMs: number }>>(),
    writes: [] as Array<{ file: string; document: any }>,
    textWrites: [] as Array<{ file: string; text: string }>,
    ensuredFolders: [] as string[],
    treeSelection: [] as any[],
    configValues: new Map<string, unknown>(),
    activeColorThemeKind: 1,
    commands: new Map<string, (...args: any[]) => any>(),
    executed: [] as Array<{ command: string; args: any[] }>,
    quickPickCalls: [] as Array<{ items: any[]; options: any }>,
    inputBoxCalls: [] as Array<any>,
    nextQuickPick: undefined as ((items: any[]) => any) | undefined,
    nextInputBox: undefined as ((options: any) => string | undefined) | undefined,
    treeRefreshCount: 0,
}))

vi.mock('../src/gateway', () => {
    const mockClient = {
        currentServerUrl: 'http://127.0.0.1:47290',
        ping: vi.fn(async () => ({ ok: true })),
        onEvent: vi.fn(() => () => {}),
        dispose: vi.fn(),
        vault: {
            info: vi.fn(async () => ({ name: 'TestVault', root: '/tmp/test-vault', mapCount: 0 })),
            list: vi.fn(async () => []),
            listEntries: vi.fn(async ({ dir = '' }: { dir?: string } = {}) => {
                return [...(state.entriesByDir.get(dir) ?? [])]
            }),
            write: vi.fn(async ({ file, document }: { file: string; document: any }) => {
                state.writes.push({ file, document })
                const idx = file.lastIndexOf('/')
                const dir = idx >= 0 ? file.slice(0, idx) : ''
                const name = idx >= 0 ? file.slice(idx + 1) : file
                const arr = state.entriesByDir.get(dir) ?? []
                arr.push({ kind: 'map', name, path: file, mtimeMs: Date.now() })
                state.entriesByDir.set(dir, arr)
                return { file, hash: 'mock-hash' }
            }),
            writeText: vi.fn(async ({ file, text }: { file: string; text: string }) => {
                state.textWrites.push({ file, text })
                const idx = file.lastIndexOf('/')
                const dir = idx >= 0 ? file.slice(0, idx) : ''
                const name = idx >= 0 ? file.slice(idx + 1) : file
                const arr = state.entriesByDir.get(dir) ?? []
                arr.push({ kind: 'map', name, path: file, mtimeMs: Date.now() })
                state.entriesByDir.set(dir, arr)
                return { file, hash: 'mock-hash' }
            }),
            ensureFolder: vi.fn(async ({ dir }: { dir: string }) => {
                state.ensuredFolders.push(dir)
                const idx = dir.lastIndexOf('/')
                const parent = idx >= 0 ? dir.slice(0, idx) : ''
                const name = idx >= 0 ? dir.slice(idx + 1) : dir
                const arr = state.entriesByDir.get(parent) ?? []
                arr.push({ kind: 'folder', name, path: dir, mtimeMs: Date.now() })
                state.entriesByDir.set(parent, arr)
                return { dir }
            }),
        },
    }
    return {
        CLIENT_ID: 'vscode-unimap-test',
        gatewayClient: () => mockClient,
        onGatewayEvent: vi.fn(() => ({ dispose: vi.fn() })),
        pingServer: vi.fn(async () => ({
            serverUrl: 'http://127.0.0.1:47290',
            vaultName: 'TestVault',
            vaultRoot: '/tmp/test-vault',
            mapCount: 0,
        })),
        resetGatewayClient: vi.fn(() => mockClient),
        serverUrlFromConfig: () => 'auto',
    }
})

vi.mock('vscode', () => {
    class FakeEventEmitter<T = void> {
        private handlers = new Set<(e: T) => void>()
        event = (cb: (e: T) => void) => {
            this.handlers.add(cb)
            return { dispose: () => this.handlers.delete(cb) }
        }
        fire(e: T) {
            state.treeRefreshCount += 1
            for (const h of this.handlers) h(e)
        }
        dispose() {
            this.handlers.clear()
        }
    }
    class Uri {
        constructor(public scheme: string, public path: string, public fsPath: string, private readonly raw: string) {}
        toString() {
            return this.raw
        }
        static file(fsPath: string) {
            return new Uri('file', fsPath, fsPath, `file://${fsPath}`)
        }
        static parse(s: string) {
            if (s.startsWith('unimap-vault:')) {
                const p = s.slice('unimap-vault:'.length)
                return new Uri('unimap-vault', p, p, s)
            }
            return new Uri('file', s, s, s)
        }
        static joinPath(base: any, ...rest: string[]) {
            const joined = [base.fsPath, ...rest].join('/')
            return new Uri(base.scheme ?? 'file', joined, joined, `${base.scheme ?? 'file'}://${joined}`)
        }
    }
    class ThemeColor {
        constructor(public id: string) {}
    }
    class ThemeIcon {
        static Folder = new ThemeIcon('folder')
        constructor(public id: string, public color?: any) {}
    }
    class TreeItem {
        constructor(public label: string, public collapsibleState?: any) {}
    }
    return {
        Uri,
        ThemeColor,
        ThemeIcon,
        TreeItem,
        EventEmitter: FakeEventEmitter,
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
        StatusBarAlignment: { Left: 1, Right: 2 },
        ViewColumn: { Active: -1, One: 1, Beside: -2 },
        FileType: { File: 1, Directory: 2 },
        FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
        window: {
            get activeColorTheme() {
                return { kind: state.activeColorThemeKind }
            },
            showQuickPick: vi.fn(async (items: any[], options: any) => {
                state.quickPickCalls.push({ items, options })
                return state.nextQuickPick ? state.nextQuickPick(items) : undefined
            }),
            showInputBox: vi.fn(async (options: any) => {
                state.inputBoxCalls.push(options)
                return state.nextInputBox ? state.nextInputBox(options) : options?.value
            }),
            showInformationMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            createTreeView: vi.fn(() => ({
                dispose: vi.fn(),
                description: '',
                get selection() {
                    return state.treeSelection
                },
            })),
            registerWebviewViewProvider: vi.fn(() => ({ dispose: vi.fn() })),
            registerCustomEditorProvider: vi.fn(() => ({ dispose: vi.fn() })),
            createStatusBarItem: vi.fn(() => ({ text: '', tooltip: '', show: vi.fn(), dispose: vi.fn() })),
            onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: vi.fn() })),
            tabGroups: {
                all: [],
                activeTabGroup: { activeTab: undefined },
                onDidChangeTabs: vi.fn(() => ({ dispose: vi.fn() })),
                onDidChangeTabGroups: vi.fn(() => ({ dispose: vi.fn() })),
            },
        },
        workspace: {
            textDocuments: [],
            getConfiguration: vi.fn(() => ({
                get: (key: string) => state.configValues.get(key),
                update: vi.fn(),
            })),
            registerTextDocumentContentProvider: vi.fn(() => ({ dispose: vi.fn() })),
            registerFileSystemProvider: vi.fn(() => ({ dispose: vi.fn() })),
            onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
            onDidSaveTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
            onDidChangeTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
        },
        commands: {
            registerCommand: vi.fn((name: string, fn: (...args: any[]) => any) => {
                state.commands.set(name, fn)
                return { dispose: vi.fn() }
            }),
            executeCommand: vi.fn(async (command: string, ...args: any[]) => {
                state.executed.push({ command, args })
                if (command === 'unimap.openMap' && state.commands.has(command)) {
                    return state.commands.get(command)!(...args)
                }
                return undefined
            }),
        },
        languages: {
            registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() })),
        },
    }
})

beforeEach(() => {
    state.entriesByDir.clear()
    state.writes.length = 0
    state.textWrites.length = 0
    state.ensuredFolders.length = 0
    state.treeSelection = []
    state.configValues.clear()
    state.activeColorThemeKind = 1
    state.commands.clear()
    state.executed.length = 0
    state.quickPickCalls.length = 0
    state.inputBoxCalls.length = 0
    state.nextQuickPick = undefined
    state.nextInputBox = undefined
    state.treeRefreshCount = 0
})

describe('1. package.json 分离 .um / .mmd 入口、customEditors 与版本校验', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'))

    it('view/title 同时提供独立的 unimap.newMap (.um) 与 unimap.newDiagram (.mmd) 入口', () => {
        const viewTitle = pkg.contributes.menus['view/title'] as Array<{ command?: string; when?: string; group?: string }>
        const mapsTitle = viewTitle.filter(m => m.when === 'view == unimap.maps')
        const newMapEntries = mapsTitle.filter(m => m.command === 'unimap.newMap')
        const newDiagramEntries = mapsTitle.filter(m => m.command === 'unimap.newDiagram')

        expect(newMapEntries).toHaveLength(1)
        expect(newMapEntries[0]!.group).toBe('navigation@1')
        expect(newDiagramEntries).toHaveLength(1)
        expect(newDiagramEntries[0]!.group).toBe('navigation@1.5')
    })

    it('文件夹右键菜单同时提供 unimap.newMapInFolder (.um) 与 unimap.newDiagram (.mmd)', () => {
        const ctxMenus = pkg.contributes.menus['view/item/context'] as Array<{ command?: string; when?: string }>
        const folderMenus = ctxMenus.filter(m => m.when?.includes('viewItem == unimap.folder'))
        expect(folderMenus.some(m => m.command === 'unimap.newMapInFolder')).toBe(true)
        expect(folderMenus.some(m => m.command === 'unimap.newDiagram')).toBe(true)
    })

    it('customEditors 严格分离：unimap.editor 仅 *.um/*.olook，unimap.mermaidEditor 仅 *.mmd/*.mermaid，二者均为 default', () => {
        const editors = pkg.contributes.customEditors as Array<{
            viewType: string
            priority: string
            selector: Array<{ filenamePattern: string }>
        }>
        const umEditor = editors.find(e => e.viewType === 'unimap.editor')
        const mmdEditor = editors.find(e => e.viewType === 'unimap.mermaidEditor')

        expect(umEditor?.priority).toBe('default')
        expect(umEditor?.selector.map(s => s.filenamePattern)).toEqual(['*.um', '*.olook'])

        expect(mmdEditor?.priority).toBe('default')
        expect(mmdEditor?.selector.map(s => s.filenamePattern)).toEqual(['*.mmd', '*.mermaid'])
    })

    it('命令标题/图标清晰分离，版本号为 0.6.8', () => {
        const cmds = pkg.contributes.commands as Array<{ command: string; title: string; icon?: string }>
        const newMapCmd = cmds.find(c => c.command === 'unimap.newMap')
        const newFolderMapCmd = cmds.find(c => c.command === 'unimap.newMapInFolder')
        const newDiagramCmd = cmds.find(c => c.command === 'unimap.newDiagram')

        expect(newMapCmd).toEqual({
            command: 'unimap.newMap',
            title: 'UniMap: 新建思维导图 (.um)...',
            icon: '$(new-file)',
        })
        expect(newFolderMapCmd?.title).toBe('在此新建思维导图 (.um)...')
        expect(newDiagramCmd).toEqual({
            command: 'unimap.newDiagram',
            title: '新建 Mermaid (.mmd)...',
            icon: '$(type-hierarchy-sub)',
        })
        expect(pkg.version).toBe('0.6.8')
    })
})

describe('2. Mermaid 新建 QuickPick 分组结构 (mermaidDiagramPickItems)', () => {
    it('仅包含 .mmd 图谱（置顶 Mermaid mindmap + 其余 4 家族全谱系，不含 .um 且无重复 mindmap）', async () => {
        const { mermaidDiagramPickItems } = await import('../src/mapsView')
        const items = mermaidDiagramPickItems()

        expect(items[0]).toMatchObject({ pick: 'separator', label: 'Mermaid 思维导图 (.mmd)' })
        expect(items[1]).toMatchObject({
            pick: 'mmd-mindmap',
            label: '$(file-code) Mermaid 思维导图 (.mmd)',
            description: 'mindmap · .mmd',
        })
        expect(items.some(i => (i as { pick: string }).pick === 'um')).toBe(false)

        // 其余 Mermaid 图谱覆盖全部非 mindmap 图类型且无重复 mindmap
        const allKinds = listMermaidDiagramKinds()
        const diagramItems = items.filter(i => i.pick === 'mmd-diagram')
        const diagramKinds = diagramItems.map(i => (i as { spec: { kind: string } }).spec.kind)

        expect(diagramKinds).not.toContain('mindmap')
        expect(diagramKinds).toHaveLength(allKinds.length - 1)
        expect(new Set(diagramKinds).size).toBe(allKinds.length - 1)
        for (const item of diagramItems) {
            expect(item.description).toContain('.mmd')
        }

        // 4 个 Mermaid 家族分隔组 + 置顶 mindmap 分隔组全部存在
        const sepLabels = items.filter(i => i.pick === 'separator').map(i => i.label)
        expect(sepLabels).toEqual([
            'Mermaid 思维导图 (.mmd)',
            '导图与流程',
            '时序与进程',
            '软件与系统架构',
            '数据与决策',
        ])
    })
})

describe('3. 分离落盘行为：createMapDialog (.um) 与 createDiagramDialog (.mmd)', () => {
    it('createMapDialog：单步 InputBox（无 QuickPick），同步用户配置、根节点对齐名称、剥离重复 .um 尾缀并经 vault.write 落盘', async () => {
        const { createMapDialog } = await import('../src/mapsView')
        state.configValues.set('defaultLayout', 'org')
        state.configValues.set('defaultTheme', 'fresh')
        state.configValues.set('defaultConnectionStyle', 'polyline')
        state.configValues.set('defaultRainbowBranch', true)
        state.entriesByDir.set('', [
            { kind: 'map', name: '未命名导图.um', path: '未命名导图.um', mtimeMs: 1 },
        ])

        state.nextInputBox = opts => {
            expect(opts.value).toBe('未命名导图(1)')
            expect(opts.prompt).toContain('目标目录：根目录')
            expect(opts.validateInput('')).toBeTruthy()
            expect(opts.validateInput('   ')).toBeTruthy()
            expect(opts.validateInput('.um')).toBeTruthy()
            expect(opts.validateInput('a/b')).toBeTruthy()
            expect(opts.validateInput('a\\b')).toBeTruthy()
            expect(opts.validateInput('a:b')).toBeTruthy()
            expect(opts.validateInput('架构设计.um')).toBeUndefined()
            return '架构设计.um'
        }

        const file = await createMapDialog('')
        expect(file).toBe('架构设计.um')
        expect(state.quickPickCalls).toHaveLength(0)
        expect(state.textWrites).toHaveLength(0)
        expect(state.writes).toHaveLength(1)

        const { file: writtenFile, document: wrapper } = state.writes[0]!
        expect(writtenFile).toBe('架构设计.um')
        expect(wrapper.app).toBe('Unimap')
        expect(wrapper.document.name).toBe('架构设计')
        expect(wrapper.document.root.text).toBe('架构设计')
        expect(wrapper.document.layout).toBe('org')
        expect(wrapper.document.theme).toBe('fresh')
        expect(wrapper.document.connectionStyle).toBe('polyline')
        expect(wrapper.document.rainbowBranch).toBe(true)
    })

    it('createMapDialog：仅配置 package.json 既有键名 (theme/connectionStyle/rainbowBranch) 同样生效', async () => {
        const { createMapDialog } = await import('../src/mapsView')
        state.configValues.set('defaultLayout', 'fishbone')
        state.configValues.set('theme', 'auto')
        state.configValues.set('connectionStyle', 'straight')
        state.configValues.set('rainbowBranch', true)
        state.activeColorThemeKind = 2 // Dark

        state.nextInputBox = () => '复盘分析'

        const file = await createMapDialog('notes')
        expect(file).toBe('notes/复盘分析.um')
        const doc = state.writes[0]!.document.document
        expect(doc.layout).toBe('fishbone')
        expect(doc.theme).toBe('dark')
        expect(doc.connectionStyle).toBe('straight')
        expect(doc.rainbowBranch).toBe(true)
    })

    it('createDiagramDialog 选择 Mermaid mindmap .mmd：根节点替换为用户输入名、剥离重复 .mmd 尾缀并自动处理重名', async () => {
        const { createDiagramDialog } = await import('../src/mapsView')
        state.entriesByDir.set('', [
            { kind: 'map', name: '项目计划.mmd', path: '项目计划.mmd', mtimeMs: 1 },
        ])

        state.nextQuickPick = items => items.find(i => i.pick === 'mmd-mindmap')
        state.nextInputBox = opts => {
            expect(opts.value).toBe('未命名导图')
            expect(opts.validateInput('.mmd')).toBeTruthy()
            return '项目计划.mmd'
        }

        const file = await createDiagramDialog('')
        expect(file).toBe('项目计划(1).mmd')
        expect(state.writes).toHaveLength(0)
        expect(state.textWrites).toHaveLength(1)
        expect(state.textWrites[0]!.file).toBe('项目计划(1).mmd')
        expect(state.textWrites[0]!.text).toBe('mindmap\n  root((项目计划(1)))\n    分支一\n    分支二\n')
    })

    it('createDiagramDialog 选择其他 Mermaid 图谱：默认名为 displayName 并自动去重，经 vault.writeText 写入 starterDsl', async () => {
        const { createDiagramDialog } = await import('../src/mapsView')
        state.entriesByDir.set('diagrams', [
            { kind: 'map', name: '流程图.mmd', path: 'diagrams/流程图.mmd', mtimeMs: 1 },
        ])

        state.nextQuickPick = items => items.find(i => i.pick === 'mmd-diagram' && i.spec.kind === 'flowchart')
        state.nextInputBox = opts => {
            expect(opts.value).toBe('流程图(1)')
            return opts.value
        }

        const file = await createDiagramDialog('diagrams')
        expect(file).toBe('diagrams/流程图(1).mmd')
        expect(state.writes).toHaveLength(0)
        expect(state.textWrites).toHaveLength(1)
        expect(state.textWrites[0]!.text).toMatch(/^flowchart TD/)
    })

    it('QuickPick 或 InputBox 取消时返回 undefined 且不写入任何文件', async () => {
        const { createMapDialog, createDiagramDialog } = await import('../src/mapsView')
        state.nextInputBox = () => undefined
        expect(await createMapDialog('')).toBeUndefined()
        expect(state.writes).toHaveLength(0)

        state.nextQuickPick = () => undefined
        expect(await createDiagramDialog('')).toBeUndefined()
        expect(state.textWrites).toHaveLength(0)

        state.nextQuickPick = items => items.find(i => i.pick === 'mmd-mindmap')
        state.nextInputBox = () => undefined
        expect(await createDiagramDialog('')).toBeUndefined()
        expect(state.writes).toHaveLength(0)
        expect(state.textWrites).toHaveLength(0)
    })
})

describe('4. extension 命令路由：newMap / newMapInFolder (.um) 与 newDiagram (.mmd) 严格分离', () => {
    it('unimap.newMap / newMapInFolder 创建 .um 并打开 unimap.editor；unimap.newDiagram 创建 .mmd 并打开 unimap.mermaidEditor', async () => {
        vi.resetModules()
        const ext = await import('../src/extension')
        ext.activate({
            subscriptions: [],
            extensionUri: { scheme: 'file', path: '/tmp/ext', fsPath: '/tmp/ext' },
        } as any)

        // 1) unimap.newMap -> 单步创建 .um -> 打开 unimap.editor
        state.executed.length = 0
        state.quickPickCalls.length = 0
        state.treeRefreshCount = 0
        state.nextInputBox = () => '产品路线'
        await state.commands.get('unimap.newMap')!()

        expect(state.quickPickCalls).toHaveLength(0)
        expect(state.treeRefreshCount).toBeGreaterThanOrEqual(1)
        expect(state.executed.some(e => e.command === 'unimap.openMap' && e.args[0] === '产品路线.um')).toBe(true)
        expect(state.executed.some(e => e.command === 'vscode.openWith' && e.args[1] === 'unimap.editor')).toBe(true)

        // 2) unimap.newMapInFolder -> 在指定目录单步创建 .um -> 打开 unimap.editor
        state.executed.length = 0
        state.nextInputBox = () => '目录导图'
        await state.commands.get('unimap.newMapInFolder')!({ kind: 'folder', name: '子目录', path: '子目录', mtimeMs: 0 })

        expect(state.executed.some(e => e.command === 'unimap.openMap' && e.args[0] === '子目录/目录导图.um')).toBe(true)
        expect(state.executed.some(e => e.command === 'vscode.openWith' && e.args[1] === 'unimap.editor')).toBe(true)

        // 3) unimap.newDiagram -> QuickPick 仅 Mermaid 图型 -> 创建 .mmd -> 打开 unimap.mermaidEditor
        state.executed.length = 0
        state.nextQuickPick = items => items.find(i => i.pick === 'mmd-mindmap')
        state.nextInputBox = () => '架构图谱'
        await state.commands.get('unimap.newDiagram')!({ kind: 'folder', name: '子目录', path: '子目录', mtimeMs: 0 })

        expect(state.executed.some(e => e.command === 'unimap.openMap' && e.args[0] === '子目录/架构图谱.mmd')).toBe(true)
        expect(state.executed.some(e => e.command === 'vscode.openWith' && e.args[1] === 'unimap.mermaidEditor')).toBe(true)
    })

    it('unimap.newMapInFolder、unimap.newDiagram 与 unimap.newFolder 在嵌套目录内创建，且无 entry 时回退到 treeView.selection', async () => {
        vi.resetModules()
        const ext = await import('../src/extension')
        ext.activate({
            subscriptions: [],
            extensionUri: { scheme: 'file', path: '/tmp/ext', fsPath: '/tmp/ext' },
        } as any)

        const nestedFolder = { kind: 'folder' as const, name: 'Engineer', path: 'Science&Tech/Engineer', mtimeMs: 0 }

        // 1) unimap.newMapInFolder 在嵌套目录内创建 .um，并在对话框展示目标目录
        state.executed.length = 0
        state.inputBoxCalls.length = 0
        state.nextInputBox = () => '系统架构'
        await state.commands.get('unimap.newMapInFolder')!(nestedFolder)

        expect(state.writes.some(w => w.file === 'Science&Tech/Engineer/系统架构.um')).toBe(true)
        expect(state.executed.some(e => e.command === 'unimap.openMap' && e.args[0] === 'Science&Tech/Engineer/系统架构.um')).toBe(true)
        expect(state.inputBoxCalls[0]?.prompt).toContain('目标目录：Science&Tech/Engineer')

        // 2) unimap.newFolder 在嵌套目录内创建子文件夹，并展示目标目录
        state.ensuredFolders.length = 0
        state.inputBoxCalls.length = 0
        state.nextInputBox = () => 'Specs'
        await state.commands.get('unimap.newFolder')!(nestedFolder)

        expect(state.ensuredFolders).toEqual(['Science&Tech/Engineer/Specs'])
        expect(state.inputBoxCalls[0]?.prompt).toContain('目标目录：Science&Tech/Engineer')

        // 3) 选中目录后点击视图顶栏 unimap.newDiagram / unimap.newFolder（无 entry 入参）仍在该选中目录创建
        state.treeSelection = [nestedFolder]
        state.executed.length = 0
        state.quickPickCalls.length = 0
        state.nextQuickPick = items => items.find(i => i.pick === 'mmd-mindmap')
        state.nextInputBox = () => '选中目录图谱'
        await state.commands.get('unimap.newDiagram')!()

        expect(state.textWrites.some(w => w.file === 'Science&Tech/Engineer/选中目录图谱.mmd')).toBe(true)
        expect(state.executed.some(e => e.command === 'unimap.openMap' && e.args[0] === 'Science&Tech/Engineer/选中目录图谱.mmd')).toBe(true)
        expect(state.quickPickCalls[0]?.options?.title).toContain('目标目录：Science&Tech/Engineer')

        state.ensuredFolders.length = 0
        state.nextInputBox = () => 'SubSelected'
        await state.commands.get('unimap.newFolder')!()
        expect(state.ensuredFolders).toEqual(['Science&Tech/Engineer/SubSelected'])
    })
})

describe('5. resolveTargetDir 与 MapsView.getTreeItem 稳定 ID', () => {
    it('resolveTargetDir 正确解析 folder/map MapEntry、unimap-vault URI、resourceUri、路径字符串、selection 回退与特殊条目', async () => {
        const { resolveTargetDir, vaultUri } = await import('../src/mapsView')

        const folderEntry = { kind: 'folder' as const, name: 'docs', path: 'docs', mtimeMs: 0 }
        const nestedFolderEntry = { kind: 'folder' as const, name: 'Engineer', path: 'Science&Tech/Engineer', mtimeMs: 0 }
        const nestedMapEntry = { kind: 'map' as const, name: 'plan.um', path: 'Science&Tech/Engineer/plan.um', mtimeMs: 1 }
        const rootMapEntry = { kind: 'map' as const, name: 'root.mmd', path: 'root.mmd', mtimeMs: 1 }
        const headerEntry = { kind: 'server-header' as const, name: 'Server', path: 'http://127.0.0.1:47290', mtimeMs: 0 }
        const offlineEntry = { kind: 'offline' as const, name: 'Offline', path: 'http://127.0.0.1:47290', mtimeMs: 0 }

        // 1) folder & nested folder MapEntry
        expect(resolveTargetDir(folderEntry)).toBe('docs')
        expect(resolveTargetDir(nestedFolderEntry)).toBe('Science&Tech/Engineer')

        // 2) map MapEntry（嵌套与根目录）
        expect(resolveTargetDir(nestedMapEntry)).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(rootMapEntry, [nestedFolderEntry])).toBe('')

        // 3) unimap-vault: Uri（文件夹与导图，含 URL 编码字符）
        expect(resolveTargetDir(vaultUri('Science&Tech/Engineer'))).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(vaultUri('Science&Tech/Engineer/架构.um'))).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(vaultUri('Science&Tech/Engineer/流程.mermaid'))).toBe('Science&Tech/Engineer')

        // 4) 含 resourceUri 的对象、字符串路径、无 kind 的纯对象
        expect(resolveTargetDir({ resourceUri: vaultUri('Science&Tech/Engineer') })).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir('Science&Tech/Engineer/')).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir({ path: 'Science&Tech/Engineer' })).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir({ path: 'Science&Tech/Engineer/demo.mmd' })).toBe('Science&Tech/Engineer')

        // 5) undefined 时回退到 selection（folder / map / 空）
        expect(resolveTargetDir(undefined, [nestedFolderEntry])).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(undefined, [nestedMapEntry])).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(undefined, [])).toBe('')
        expect(resolveTargetDir(undefined)).toBe('')

        // 6) server-header / offline 被忽略（在 entry 或 selection 中均不污染目标目录）
        expect(resolveTargetDir(headerEntry)).toBe('')
        expect(resolveTargetDir(offlineEntry)).toBe('')
        expect(resolveTargetDir(headerEntry, [nestedFolderEntry])).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(undefined, [offlineEntry, headerEntry, nestedFolderEntry])).toBe('Science&Tech/Engineer')
        expect(resolveTargetDir(undefined, [offlineEntry, headerEntry])).toBe('')
    })

    it('MapsView.getTreeItem 为 folder/map/server-header/offline 设置稳定 TreeItem.id', async () => {
        const { MapsView } = await import('../src/mapsView')
        const view = new MapsView()

        const folderItem = view.getTreeItem({ kind: 'folder', name: 'Engineer', path: 'Science&Tech/Engineer', mtimeMs: 0 })
        expect(folderItem.id).toBe('folder:Science&Tech/Engineer')

        const mapItem = view.getTreeItem({ kind: 'map', name: '架构.um', path: 'Science&Tech/Engineer/架构.um', mtimeMs: 100 })
        expect(mapItem.id).toBe('map:Science&Tech/Engineer/架构.um')
        expect(mapItem.contextValue).toBe('unimap.map')
        expect((mapItem.iconPath as { id?: string })?.id).toBe('graph')

        const mmdItem = view.getTreeItem({ kind: 'map', name: '流程.mmd', path: 'Science&Tech/Engineer/流程.mmd', mtimeMs: 100 })
        expect(mmdItem.id).toBe('map:Science&Tech/Engineer/流程.mmd')
        expect(mmdItem.contextValue).toBe('unimap.mmd')
        expect((mmdItem.iconPath as { id?: string })?.id).toBe('type-hierarchy-sub')

        const headerItem = view.getTreeItem({ kind: 'server-header', name: 'Server', path: 'http://127.0.0.1:47290', mtimeMs: 0 })
        expect(headerItem.id).toBe('server-header')

        const offlineItem = view.getTreeItem({ kind: 'offline', name: 'Offline', path: 'http://127.0.0.1:47290', mtimeMs: 0 })
        expect(offlineItem.id).toBe('offline')
    })
})
