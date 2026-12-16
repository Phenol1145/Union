import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessState, makeUnimapGatewayMock, startHarnessVault, type Harness } from './helpers/gatewayHarness'

/** 薄客户端测试：把 vscode-unidataset 网关装配层指向真实 UniGateway 挂具（HTTP 同进程） */
vi.mock('../vscode-unidataset/src/gateway', () => makeUnimapGatewayMock())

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
    // 每用例清空 tables/graphs/code/literature/web 分类，隔离数据
    for (const cat of ['tables', 'graphs', 'code', 'literature', 'web']) {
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
        expect(CATEGORY_CONFIG.tables.label).toBe('TableDB (多维表格)')
        expect(CATEGORY_CONFIG.tables.icon).toBe('database')
        expect(CATEGORY_CONFIG.tables.itemIcon).toBe('table')
        expect(CATEGORY_CONFIG.literature.label).toBe('PaperVault (文献论文)')
        expect(CATEGORY_CONFIG.literature.icon).toBe('book')
        expect(CATEGORY_CONFIG.literature.itemIcon).toBe('bookmark')
        // Wave6 分类去 Dataset 后缀：GraphDB / CodeVault / DocVault / WebVault / MaterialVault / MixedVault
        expect(CATEGORY_CONFIG.graphs.label).toBe('GraphDB (知识图谱)')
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
    it('getChildren 根层级：.sort 虚拟文件夹置顶 + 8 个分类且计数准确', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()

        await createDatasetItem('tables', '表格 A')
        await createDatasetItem('tables', '表格 B')
        await createDatasetItem('graphs', '图谱 1')
        await createDatasetItem('web', '快照 1')

        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        // Wave6：根层级 = .sort 系统虚拟文件夹 + 8 个分类
        expect(roots.length).toBe(9)
        expect(roots[0].kind).toBe('virtualFolder')
        expect((roots[0] as any).name).toBe('.sort')
        expect((roots[0] as any).system).toBe(true)
        expect(roots.filter((r: any) => r.kind === 'category').length).toBe(8)

        // listVirtualFolders 自动确保 .sort 同名 TableDB + GraphDB → tables/graphs 计数含索引库
        expect(roots.find((r: any) => r.category === 'tables')?.count).toBe(3)
        expect(roots.find((r: any) => r.category === 'graphs')?.count).toBe(2)
        expect(roots.find((r: any) => r.category === 'web')?.count).toBe(1)
        expect(roots.find((r: any) => r.category === 'code')?.count).toBe(0)
        expect(roots.find((r: any) => r.category === 'mixed')?.count).toBe(0)
    })

    it('getChildren 分类子项列出具体 DatasetItemNode', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()

        const created = await createDatasetItem('code', '测试切片')
        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        const codeCat = roots.find((r: any) => r.category === 'code')

        const children = await tree.getChildren(codeCat)
        expect(children.length).toBe(1)
        expect(children[0].kind).toBe('item')
        expect(children[0].id).toBe(created.id)
        expect(children[0].name).toBe('测试切片')
    })

    it('getTreeItem 正确生成分类与条目节点的 UI 属性及打开命令', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()

        const created = await createDatasetItem('literature', '史记摘录')
        const tree = new DatasetsView()

        const catItem = tree.getTreeItem({
            kind: 'category',
            category: 'literature',
            label: 'PaperVault (文献论文)',
            count: 1,
        })
        expect(catItem.label).toBe('PaperVault (文献论文)')
        expect(catItem.description).toBe('(1)')
        expect(catItem.contextValue).toBe('unidataset.literatureCategory')
        expect((catItem.iconPath as any).id).toBe('book')

        const tablesCatItem = tree.getTreeItem({
            kind: 'category',
            category: 'tables',
            label: 'TableDB (多维表格)',
            count: 0,
        })
        expect(tablesCatItem.contextValue).toBe('unidataset.category')

        const itemNode = {
            kind: 'item' as const,
            category: 'literature' as const,
            id: created.id,
            name: '史记摘录',
            ref: `literature/${created.id}`,
            mtime: Date.now(),
        }
        const treeItem = tree.getTreeItem(itemNode)
        expect(treeItem.label).toBe('史记摘录')
        expect(treeItem.contextValue).toBe('unidataset.item')
        expect((treeItem.iconPath as any).id).toBe('bookmark')
        expect(treeItem.tooltip).toContain('史记摘录')
        expect(treeItem.tooltip).toContain(created.id)
        expect(treeItem.command).toEqual({
            command: 'unidataset.openDataset',
            title: '打开数据集',
            arguments: [itemNode],
        })

        // graphs 条目使用独立 contextValue（挂动力学模拟入口）
        const graphCreated = await createDatasetItem('graphs', '模拟用图谱')
        const graphItem = tree.getTreeItem({
            kind: 'item',
            category: 'graphs',
            id: graphCreated.id,
            name: '模拟用图谱',
            ref: `graphs/${graphCreated.id}`,
            mtime: Date.now(),
        })
        expect(graphItem.contextValue).toBe('unidataset.graphItem')
        expect(graphItem.command).toMatchObject({ command: 'unidataset.openDataset', title: '打开数据集' })
        expect((graphItem.command as any).arguments[0]).toMatchObject({ id: graphCreated.id, category: 'graphs' })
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

describe('虚拟文件夹（.sort 索引 + 用户自建）', () => {
    it('dataset.listVirtualFolders 自动确保 .sort 与同名 TableDB + GraphDB', async () => {
        const res = await harness.client.dataset.listVirtualFolders({})
        expect(typeof res.vaultName).toBe('string')
        const sort = res.folders.find(f => f.id === '.sort')
        expect(sort).toBeDefined()
        expect(sort!.system).toBe(true)
        expect(sort!.items.length).toBe(2)

        const tableRef = sort!.items.find(i => i.category === 'tables')!
        const graphRef = sort!.items.find(i => i.category === 'graphs')!
        const tables = await harness.client.dataset.list({ category: 'tables' }) as Array<Record<string, any>>
        const graphs = await harness.client.dataset.list({ category: 'graphs' }) as Array<Record<string, any>>
        expect(tables.find(t => t.id === tableRef.id)?.name).toBe(res.vaultName)
        expect(tables.find(t => t.id === tableRef.id)?.virtualFolder).toBe('.sort')
        expect(graphs.find(g => g.id === graphRef.id)?.virtualFolder).toBe('.sort')
    })

    it('.sort 树节点：图标 / contextValue / 展开为同名 TableDB 与 GraphDB 项', async () => {
        const { DatasetsView } = await getDatasetsView()
        const tree = new DatasetsView()
        const roots = await tree.getChildren()
        const sortNode = roots.find((r: any) => r.kind === 'virtualFolder' && r.name === '.sort') as any

        const treeItem = tree.getTreeItem(sortNode)
        expect(treeItem.contextValue).toBe('unidataset.sortFolder')
        expect(treeItem.description).toBe('Vault 索引库')
        expect((treeItem.iconPath as any).id).toBe('archive')

        const children = await tree.getChildren(sortNode)
        expect(children.length).toBe(2)
        const categories = children.map((c: any) => c.category).sort()
        expect(categories).toEqual(['graphs', 'tables'])
        for (const child of children as any[]) {
            const item = tree.getTreeItem(child)
            expect(item.contextValue).toBe('unidataset.virtualFolderItem')
            expect(item.command).toMatchObject({ command: 'unidataset.openDataset' })
            expect(item.command.arguments[0]).toMatchObject({ id: child.id, category: child.category })
        }
    })

    it('createVirtualFolder + assign + 树展开 + removeFromVirtualFolder 全链路', async () => {
        const { DatasetsView, createDatasetItem } = await getDatasetsView()
        const created = await createDatasetItem('docs', '虚拟文件夹测试文档')
        const folder = await harness.client.dataset.createVirtualFolder({ name: '测试分组' })
        expect(folder.folder.name).toBe('测试分组')

        // 重名拒绝
        await expect(harness.client.dataset.createVirtualFolder({ name: '测试分组' })).rejects.toThrow()
        // .sort 保留名拒绝
        await expect(harness.client.dataset.createVirtualFolder({ name: '.sort' })).rejects.toThrow()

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

    it('rebuildVaultIndex 返回同名索引库 id 与条目数', async () => {
        const res = await harness.client.dataset.rebuildVaultIndex({})
        expect(res.tableId.startsWith('sort_table_')).toBe(true)
        expect(res.graphId.startsWith('sort_graph_')).toBe(true)
        expect(res.indexedItems).toBeGreaterThanOrEqual(1)
    })
})

void harnessState
