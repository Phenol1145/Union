import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessState, makeUnimapGatewayMock, startHarnessVault, type Harness } from './helpers/gatewayHarness'

/** 薄客户端测试：把 vscode-unidataset 网关装配层指向真实 UniGateway 挂具（HTTP 同进程） */
vi.mock('../vscode-unidataset/src/gateway', () => makeUnimapGatewayMock())
vi.mock('../vscode-unimaterials/src/gateway', () => makeUnimapGatewayMock())

vi.mock('vscode', () => {
    class MockTreeItem {
        description?: string
        tooltip?: string
        iconPath?: any
        contextValue?: string
        command?: any
        constructor(public label: string, public collapsibleState?: any) {}
    }

    class MockThemeIcon {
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
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon: MockThemeIcon,
        EventEmitter: MockEventEmitter,
        window: {
            showInformationMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            showInputBox: vi.fn(),
            showQuickPick: vi.fn(),
        },
        commands: { executeCommand: vi.fn() },
        workspace: {
            getConfiguration: vi.fn(() => ({ get: () => undefined })),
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
            parse: (uriStr: string) => ({ fsPath: uriStr, scheme: 'unimap-dataset' }),
        },
        RelativePattern: class {
            constructor(public base: any, public pattern: string) {}
        },
    }
})

const getDatasetsView = async () => await import('../vscode-unidataset/src/datasetsView' as any)

let harness: Harness

beforeAll(async () => {
    harness = await startHarnessVault()
})

afterAll(async () => {
    await harness?.stop()
})

beforeEach(async () => {
    // 同时清空主数据库与旧桶，避免上个用例的归档数据进入当前视图。
    for (const cat of ['tables', 'graphs', 'code', 'literature', 'web', 'docs', 'materials', 'mixed']) {
        for (const item of await harness.client.dataset.list({ category: cat }) as Array<{ id?: string }>) {
            if (item?.id) await harness.client.dataset.delete({ category: cat, id: item.id })
        }
    }
})

describe('数据集分类元数据与路由', () => {
    it('CATEGORY_CONFIG 覆盖全部标准化分类', async () => {
        const { CATEGORY_CONFIG } = await getDatasetsView()
        const keys = Object.keys(CATEGORY_CONFIG)
        for (const cat of ['tables', 'graphs', 'code', 'literature', 'docs', 'web', 'materials', 'mixed']) {
            expect(keys).toContain(cat)
        }
        expect(CATEGORY_CONFIG.tables.label).toBe('TableDB (多维结构化数据表)')
        expect(CATEGORY_CONFIG.tables.icon).toBe('database')
        expect(CATEGORY_CONFIG.tables.itemIcon).toBe('table')
        expect(CATEGORY_CONFIG.literature.label).toBe('PaperVault (文献论文)')
        expect(CATEGORY_CONFIG.literature.icon).toBe('book')
        expect(CATEGORY_CONFIG.literature.itemIcon).toBe('bookmark')
        expect(CATEGORY_CONFIG.graphs.label).toBe('GraphDB (有向箭图与动力学网络)')
        expect(CATEGORY_CONFIG.code.label).toBe('CodeVault (代码仓切片)')
        expect(CATEGORY_CONFIG.docs.label).toBe('DocVault (知识文档)')
        expect(CATEGORY_CONFIG.web.label).toBe('WebVault (网页快照)')
        expect(CATEGORY_CONFIG.materials.label).toBe('MaterialVault (创意素材)')
        expect(CATEGORY_CONFIG.mixed.label).toBe('MixedVault (混合库)')
    })

    it('newDatasetPayload：按分类构造对应 schema 的初始载荷', async () => {
        const { newDatasetPayload, isDatasetCategory } = await getDatasetsView()
        expect(isDatasetCategory('tables')).toBe(true)
        expect(isDatasetCategory('not-a-category')).toBe(false)

        const t = newDatasetPayload('tables', 'id-t', '表') as Record<string, any>
        expect(Array.isArray(t.columns)).toBe(true)
        expect(Array.isArray(t.rows)).toBe(true)
        // 新建表格自带 1×1 空单元格起点（A 列 + 1 空行）
        expect(t.columns).toEqual([{ id: 'c1', name: 'A' }])
        expect(t.rows).toEqual([{ id: 'r1', cells: { c1: '' } }])

        const g = newDatasetPayload('graphs', 'id-g', '图') as Record<string, any>
        expect(Array.isArray(g.nodes)).toBe(true)
        expect(Array.isArray(g.edges)).toBe(true)

        const c = newDatasetPayload('code', 'id-c', '码') as Record<string, any>
        expect(c.path).toBe('src/example.ts')

        const l = newDatasetPayload('literature', 'id-l', '文献') as Record<string, any>
        expect((l.source as { title: string }).title).toBe('文献')

        const w = newDatasetPayload('web', 'id-w', '网页') as Record<string, any>
        expect(w.url).toBe('https://example.com')

        const d = newDatasetPayload('docs', 'id-d', '文档') as Record<string, any>
        expect(typeof d.content).toBe('string')
    })
})

describe('数据集增删改与远端清单（gateway dataset.*）', () => {
    it('createDatasetItem：远端创建对应 schema 的数据集', async () => {
        const { createDatasetItem } = await getDatasetsView()

        const t = await createDatasetItem('tables', '我的数据表')
        expect(t.category).toBe('tables')
        expect(t.name).toBe('我的数据表')
        const tList = await harness.client.dataset.list({ category: 'tables' }) as Array<Record<string, unknown>>
        const tRaw = tList.find(x => x.id === t.id)!
        expect(tRaw.name).toBe('我的数据表')
        expect(Array.isArray(tRaw.columns)).toBe(true)
        expect(Array.isArray(tRaw.rows)).toBe(true)

        const g = await createDatasetItem('graphs', '知识网')
        const gList = await harness.client.dataset.list({ category: 'graphs' }) as Array<Record<string, unknown>>
        const gRaw = gList.find(x => x.id === g.id)!
        expect(Array.isArray(gRaw.nodes)).toBe(true)
        expect(Array.isArray(gRaw.edges)).toBe(true)

        const c = await createDatasetItem('code', '核心切片')
        const cList = await harness.client.dataset.list({ category: 'code' }) as Array<Record<string, unknown>>
        const cRaw = cList.find(x => x.id === c.id)!
        expect(cRaw.path).toBe('src/example.ts')

        const l = await createDatasetItem('literature', '文献引用')
        const lList = await harness.client.dataset.list({ category: 'literature' }) as Array<Record<string, unknown>>
        const lRaw = lList.find(x => x.id === l.id)!
        expect((lRaw.source as { title: string }).title).toBe('文献引用')
    })

    it('listCategoryItems：按 updatedAt 降序排列', async () => {
        const { createDatasetItem, listCategoryItems } = await getDatasetsView()

        const item1 = await createDatasetItem('tables', '表 1')
        await new Promise(r => setTimeout(r, 30))
        const item2 = await createDatasetItem('tables', '表 2')

        const items = await listCategoryItems('tables')
        expect(items.length).toBe(2)
        expect(items[0].id).toBe(item2.id)
        expect(items[0].name).toBe('表 2')
        expect(items[1].id).toBe(item1.id)
        expect(items[1].name).toBe('表 1')
    })

    it('renameDatasetItem：远端读改写，保留其他字段', async () => {
        const { createDatasetItem, renameDatasetItem } = await getDatasetsView()

        const item = await createDatasetItem('graphs', '原始图谱名')
        await renameDatasetItem('graphs', item.id, '新图谱名')

        const list = await harness.client.dataset.list({ category: 'graphs' }) as Array<Record<string, unknown>>
        const after = list.find(x => x.id === item.id)!
        expect(after.name).toBe('新图谱名')
        expect(Array.isArray(after.nodes)).toBe(true)
    })

    it('deleteDataset：远端删除后清单为空', async () => {
        const { createDatasetItem, deleteDataset, listCategoryItems } = await getDatasetsView()

        const item = await createDatasetItem('code', '待删除切片')
        const deleted = await deleteDataset('code', item.id)
        expect(deleted).toBe(true)
        const list = await listCategoryItems('code')
        expect(list.length).toBe(0)
    })
})

describe('DatasetsView TreeDataProvider 表现与交互', () => {
    it('空库首屏只显示两个空的数据库分类', async () => {
        const { DatasetsView } = await getDatasetsView()
        const tree = new DatasetsView()
        expect(await tree.getChildren()).toMatchObject([
            { kind: 'category', category: 'tables', count: 0 },
            { kind: 'category', category: 'graphs', count: 0 },
        ])
    })

    it('首屏按实际数据库计数，旧数据归入末尾的单个折叠分组', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()
        await createDatasetItem('tables', '表格 A')
        await createDatasetItem('tables', '表格 B')
        await createDatasetItem('graphs', '图谱 1')
        await createDatasetItem('web', '快照 1')
        await createDatasetItem('code', '测试切片')

        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        expect(roots).toMatchObject([
            { kind: 'category', category: 'tables', count: 2 },
            { kind: 'category', category: 'graphs', count: 1 },
            { kind: 'legacyArchiveGroup', count: 2 },
        ])
        expect(tree.getTreeItem(roots[0])).toMatchObject({
            label: 'TableDB (多维结构化数据表)', description: '(2)', iconPath: { id: 'database' },
        })
        expect(tree.getTreeItem(roots[1])).toMatchObject({
            label: 'GraphDB (有向箭图与动力学网络)', description: '(1)', iconPath: { id: 'type-hierarchy-sub' },
        })
        expect(tree.getTreeItem(roots[2])).toMatchObject({
            contextValue: 'unidataset.legacyArchiveGroup',
            description: '(2)',
            collapsibleState: 1,
            iconPath: { id: 'archive' },
        })
    })

    it('旧桶归档可展开全部六种只读条目，点击后打开对应数据集', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()
        const examples = [
            ['code', '测试切片'], ['literature', '史记摘录'], ['web', '快照'],
            ['docs', '知识文档'], ['materials', '素材'], ['mixed', '混合数据'],
        ] as const
        const created = await Promise.all(examples.map(([category, name]) => createDatasetItem(category, name)))
        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        const archive = roots.find((node: any) => node.kind === 'legacyArchiveGroup')
        expect(archive).toMatchObject({ count: 6 })
        const children = await tree.getChildren(archive)
        expect(children).toHaveLength(6)
        for (const [i, [category, name]] of examples.entries()) {
            const node = children.find((child: any) => child.category === category)
            const { id } = created[i]
            expect(node).toMatchObject({ kind: 'item', id, name, readonlyLegacy: true })
            const item = tree.getTreeItem(node)
            expect(item.label).toBe(name)
            expect(item.contextValue).toBe('unidataset.legacyItem')
            expect(item.tooltip).toContain(name)
            expect(item.tooltip).toContain(id)
            expect(item.tooltip).toContain('只读')
            expect(item.command).toEqual({
                command: 'unidataset.openDataset', title: '打开数据集', arguments: [node],
            })
            if (category === 'literature') expect(item.iconPath.id).toBe('bookmark')
        }
    })

    it.each([
        ['tables', '表格 A', 'unidataset.item', 'table'],
        ['graphs', '模拟用图谱', 'unidataset.graphItem', 'type-hierarchy-sub'],
    ])('展开 %s 分类后保留常规编辑与打开入口', async (category, name, contextValue, icon) => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()
        const { id } = await createDatasetItem(category, name)
        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        const group = roots.find((r: any) => r.kind === 'category' && r.category === category)
        expect(group).toBeDefined()
        expect(tree.getTreeItem(group).contextValue).toBe('unidataset.category')
        const children = await tree.getChildren(group)
        const node = children.find((child: any) => child.id === id)
        expect(node).toMatchObject({ kind: 'item', category, name })
        expect(node.readonlyLegacy).not.toBe(true)
        const item = tree.getTreeItem(node)
        expect(item.contextValue).toBe(contextValue)
        expect(item.iconPath.id).toBe(icon)
        expect(item.command).toEqual({
            command: 'unidataset.openDataset', title: '打开数据集', arguments: [node],
        })
    })

    it('refresh：触发 onDidChangeTreeData 事件', async () => {
        const { DatasetsView } = await getDatasetsView()
        const tree = new DatasetsView()
        let fired = 0
        tree.onDidChangeTreeData(() => {
            fired++
        })
        tree.refresh()
        expect(fired).toBe(1)
    })
})

describe('用户虚拟分组与系统表', () => {
    it('读取分组不会写入同名表或图', async () => {
        const res = await harness.client.dataset.listVirtualFolders({})
        expect(res.folders.some(f => f.id === '.sort' && f.system)).toBe(false)
        for (const category of ['tables', 'graphs']) {
            expect(await harness.client.dataset.list({ category })).toEqual([])
        }
    })

    it.each(['UniData', 'UniStorage'])('%s 旧网关只隐藏有系统归属及准确元数据的历史派生项', async product => {
        const { DatasetsView } = product === 'UniData' ? await getDatasetsView()
            : await import('../vscode-unimaterials/src/datasets/datasetsView' as any)
        const folderItems = [
            { category: 'tables', id: 'sort_table_demo' },
            { category: 'graphs', id: 'sort_graph_demo' },
            { category: 'tables', id: 'sort_table_sample' },
            { category: 'tables', id: 'sort_table_demo_backup' },
        ]
        const folders = [
            { id: '.sort', name: '.sort', system: true, items: folderItems, createdAt: 0, updatedAt: 0 },
            { id: 'mine', name: '.sort', system: false, items: folderItems.slice(1, 3), createdAt: 0, updatedAt: 0 },
        ]
        const table = { id: 'sort_table_demo', name: 'Demo', virtualFolder: '.sort' }
        const graph = { id: 'sort_graph_demo', name: 'Demo', virtualFolder: '.sort' }
        const custom = [
            { id: 'sort_table_sample', name: 'Sample' },
            { ...table, id: 'sort_table_demo_backup' },
            { ...table, id: 'sort_table_unlinked', name: 'Unlinked' },
            { id: 'manual', name: 'Demo' },
        ]
        const api = harness.client.dataset
        const folderRpc = vi.spyOn(api, 'listVirtualFolders').mockResolvedValue({ vaultName: 'Demo', folders })
        const listRpc = vi.spyOn(api, 'list').mockImplementation(async ({ category } = {}) =>
            category === 'tables' ? [table, ...custom] : category === 'graphs' ? [graph] : [])
        try {
            const tree = new DatasetsView()
            const roots = await tree.getChildren()
            expect(roots.filter((r: any) => r.kind === 'virtualFolder')).toMatchObject([{ id: 'mine', name: '.sort', count: 1 }])
            const dir = roots.find((r: any) => r.id === 'mine')
            expect(await tree.getChildren(dir)).toMatchObject([{ id: 'sort_table_sample' }])
            const categories = roots.filter((r: any) => r.kind === 'category')
            expect(categories).toMatchObject([
                { category: 'tables', count: 4 }, { category: 'graphs', count: 0 },
                ...(product === 'UniStorage' ? [{ category: 'excerpts', count: 0 }] : []),
            ])
            expect((await tree.getChildren(categories[0])).map((r: any) => r.id).sort()).toEqual(custom.map(r => r.id).sort())
            expect(await tree.getChildren(categories[1])).toEqual([])
            if (product === 'UniStorage') {
                expect(roots[0]).toMatchObject({ kind: 'systemTablesGroup', count: 2 })
                expect((await tree.getChildren(roots[0])).map((r: any) => r.tableId)).toEqual(['vault_plugin_mounts', 'vault_files'])
            }
        } finally {
            listRpc.mockRestore()
            folderRpc.mockRestore()
        }
    })

    it('createVirtualFolder + assign + 树展开 + removeFromVirtualFolder 全链路', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()
        const created = await createDatasetItem('docs', '虚拟文件夹测试文档')
        const folder = await harness.client.dataset.createVirtualFolder({ name: '测试分组' })
        expect(folder.folder.name).toBe('测试分组')

        // 重名拒绝
        await expect(harness.client.dataset.createVirtualFolder({ name: '测试分组' })).rejects.toThrow()
        await harness.client.dataset.assignVirtualFolder({
            folderId: folder.folder.id,
            category: 'docs',
            id: created.id,
        })

        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        const groupNode = roots.find((r: any) => r.kind === 'virtualFolder' && r.name === '测试分组') as any
        expect(groupNode).toBeDefined()
        expect(groupNode.system).toBe(false)
        const groupItem = tree.getTreeItem(groupNode)
        expect(groupItem.contextValue).toBe('unidataset.virtualFolder')
        expect((groupItem.iconPath as any).id).toBe('symbol-folder')

        const children = await tree.getChildren(groupNode)
        expect(children.length).toBe(1)
        expect((children[0] as any).name).toBe('虚拟文件夹测试文档')
        expect((children[0] as any).category).toBe('docs')

        const removed = await harness.client.dataset.removeFromVirtualFolder({
            folderId: folder.folder.id,
            category: 'docs',
            id: created.id,
        })
        expect(removed.folders.find(f => f.id === folder.folder.id)!.items.length).toBe(0)
    })

})

void harnessState
