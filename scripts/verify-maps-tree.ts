/**
 * 侧边栏「导图」树视图自测试：
 * 验证多级子目录（如 Work/2026/plan.um）下钻结构、过滤项与排序规则
 * 验证文件夹新建、重命名、删除及指定目录下新建导图等完整 CRUD
 *
 * 运行：npx tsx scripts/verify-maps-tree.ts
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const Module = require('module')
const origRequire = Module.prototype.require

let mockVaultDir: string = ''

// Mock VSCode 运行时依赖，使 MapsView 在 Node/tsx 下完全可用
Module.prototype.require = function (id: string) {
    if (id === 'vscode') {
        return {
            TreeItem: class TreeItem {
                label: string
                collapsibleState: number
                description?: string
                tooltip?: string
                iconPath?: unknown
                contextValue?: string
                command?: unknown
                constructor(label: string, collapsibleState: number = 0) {
                    this.label = label
                    this.collapsibleState = collapsibleState
                }
            },
            TreeItemCollapsibleState: {
                None: 0,
                Collapsed: 1,
                Expanded: 2,
            },
            ThemeIcon: class ThemeIcon {
                id: string
                color?: unknown
                constructor(id: string, color?: unknown) {
                    this.id = id
                    this.color = color
                }
            },
            ThemeColor: class ThemeColor {
                id: string
                constructor(id: string) {
                    this.id = id
                }
            },
            EventEmitter: class EventEmitter {
                private listeners: Array<() => void> = []
                event = (listener: () => void) => {
                    this.listeners.push(listener)
                    return { dispose: () => { /* noop */ } }
                }
                fire() {
                    for (const l of this.listeners) l()
                }
            },
            workspace: {
                getConfiguration: (section: string) => ({
                    get: (key: string) => {
                        if (section === 'unimap' && key === 'vaultPath') {
                            return mockVaultDir
                        }
                        return undefined
                    },
                    update: async () => undefined,
                }),
                workspaceFolders: mockVaultDir ? [{ uri: { fsPath: mockVaultDir } }] : [],
            },
            window: {
                showInformationMessage: async () => undefined,
                showErrorMessage: async () => undefined,
                showWarningMessage: async () => undefined,
                showInputBox: async () => undefined,
                showQuickPick: async () => undefined,
                showOpenDialog: async () => undefined,
            },
            commands: {
                executeCommand: async () => undefined,
            },
            Uri: {
                file: (p: string) => ({ fsPath: p, scheme: 'file' }),
            },
        }
    }
    return origRequire.apply(this, arguments)
}

// 加载被测模块
const mapsViewModule = require('../vscode-unimap/src/mapsView') as typeof import('../vscode-unimap/src/mapsView')
const volFsModule = require('../vscode-unimap/src/volFs') as typeof import('../vscode-unimap/src/volFs')

const { MapsView, readDirEntries, createMap, createFolder, renameFolder, deleteFolder } = mapsViewModule
const { initVault } = volFsModule

let passed = 0
let failed = 0

function check(name: string, ok: boolean, detail?: string): void {
    if (ok) {
        passed++
        console.log(`  ✓ ${name}`)
    } else {
        failed++
        console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
    }
}

async function run() {
    console.log('\n========================================')
    console.log('Unimap 导图树视图自测（verify-maps-tree）')
    console.log('========================================\n')

    // 创建临时测试 Vault
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-tree-test-'))
    mockVaultDir = tempRoot

    try {
        // [1] 未初始化状态测试
        console.log('[1] 未初始化 Vault 状态')
        const uninitMapsView = new MapsView()
        const uninitChildren = await uninitMapsView.getChildren()
        check('未初始化根节点只有 1 个引导项', uninitChildren.length === 1)
        check('引导项 kind 为 uninitialized', uninitChildren[0].kind === 'uninitialized')
        const uninitTreeItem = uninitMapsView.getTreeItem(uninitChildren[0])
        check('引导项 contextValue 为 unimap.uninitialized', uninitTreeItem.contextValue === 'unimap.uninitialized')

        // 初始化 Vault
        await initVault(tempRoot, 'TestVault')

        // 构造多级目录与测试文件结构：
        // tempRoot/
        // ├── .git/ (过滤)
        // ├── .unimap/ (过滤)
        // ├── node_modules/ (过滤)
        // ├── .hidden.um (过滤)
        // ├── readme.txt (过滤)
        // ├── Work/
        // │   ├── 2025/
        // │   ├── 2026/
        // │   │   ├── Q1/
        // │   │   │   └── sprint.um
        // │   │   ├── plan.um
        // │   │   ├── review.olook
        // │   │   └── draft.md (过滤)
        // │   ├── .secret/ (过滤)
        // │   ├── notes.txt (过滤)
        // │   └── summary.um
        // ├── Zeta/
        // ├── alpha-map.um
        // └── beta-map.olook

        fs.mkdirSync(path.join(tempRoot, '.git'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'node_modules'), { recursive: true })
        fs.writeFileSync(path.join(tempRoot, '.hidden.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'readme.txt'), 'hello', 'utf8')

        fs.mkdirSync(path.join(tempRoot, 'Zeta'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'Work', '2025'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'Work', '2026', 'Q1'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'Work', '.secret'), { recursive: true })

        fs.writeFileSync(path.join(tempRoot, 'Work', 'notes.txt'), 'text', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Work', 'summary.um'), '{}', 'utf8')

        fs.writeFileSync(path.join(tempRoot, 'Work', '2026', 'draft.md'), '# draft', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Work', '2026', 'plan.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Work', '2026', 'review.olook'), '{}', 'utf8')

        fs.writeFileSync(path.join(tempRoot, 'Work', '2026', 'Q1', 'sprint.um'), '{}', 'utf8')

        fs.writeFileSync(path.join(tempRoot, 'alpha-map.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'beta-map.olook'), '{}', 'utf8')

        // 调整 mtime 以确保 beta-map 比 alpha-map 新
        const now = Date.now()
        fs.utimesSync(path.join(tempRoot, 'alpha-map.um'), new Date((now - 100000) / 1000), new Date((now - 100000) / 1000))
        fs.utimesSync(path.join(tempRoot, 'beta-map.olook'), new Date(now / 1000), new Date(now / 1000))

        const mapsView = new MapsView()

        // [2] 根目录测试：下钻结构、过滤项与排序规则（纯正 Explorer 目录树）
        console.log('\n[2] 根目录：过滤与文件夹置顶排序（纯正 Explorer 目录树）')
        const fakeTreeView = { description: '' } as any
        mapsView.bindTreeView(fakeTreeView)
        await mapsView.updateViewTitle()
        check('TreeView 标题描述更新为 Vault 名称', fakeTreeView.description.includes('TestVault'))

        const rootEntries = await mapsView.getChildren()
        check('根目录不再包含占位 vault-header（纯 Explorer 形式）', rootEntries.every(e => e.kind !== 'vault-header'))

        const contentEntries = rootEntries
        const contentFiles = contentEntries.map(e => e.file)

        // 过滤项检查
        check('过滤 .git', !contentFiles.includes('.git'))
        check('过滤 .unimap', !contentFiles.includes('.unimap'))
        check('过滤 node_modules', !contentFiles.includes('node_modules'))
        check('过滤以点开头的隐藏导图 .hidden.um', !contentFiles.includes('.hidden.um'))
        check('过滤非导图文件 readme.txt', !contentFiles.includes('readme.txt'))

        // 包含项检查
        check('包含文件夹 Work', contentFiles.includes('Work'))
        check('包含文件夹 Zeta', contentFiles.includes('Zeta'))
        check('包含导图 alpha-map.um', contentFiles.includes('alpha-map.um'))
        check('包含导图 beta-map.olook', contentFiles.includes('beta-map.olook'))

        // 文件夹置顶排序检查
        const workIdx = contentEntries.findIndex(e => e.file === 'Work')
        const zetaIdx = contentEntries.findIndex(e => e.file === 'Zeta')
        const alphaIdx = contentEntries.findIndex(e => e.file === 'alpha-map.um')
        const betaIdx = contentEntries.findIndex(e => e.file === 'beta-map.olook')

        check('文件夹置顶：Work 在导图之前', workIdx < alphaIdx && workIdx < betaIdx)
        check('文件夹置顶：Zeta 在导图之前', zetaIdx < alphaIdx && zetaIdx < betaIdx)
        check('文件夹按名称字母排序：Work 在 Zeta 之前', workIdx < zetaIdx)
        check('导图按更新时间倒序：beta-map 在 alpha-map 之前', betaIdx < alphaIdx)

        // 树项检查
        const workEntry = contentEntries[workIdx]
        const workTreeItem = mapsView.getTreeItem(workEntry)
        check('文件夹节点 kind 为 folder', workEntry.kind === 'folder')
        check('文件夹节点 contextValue 为 unimap.folder', workTreeItem.contextValue === 'unimap.folder')
        check('文件夹节点默认处于折叠状态 (Collapsed = 1)', workTreeItem.collapsibleState === 1)

        const mapEntry = contentEntries[betaIdx]
        const mapTreeItem = mapsView.getTreeItem(mapEntry)
        check('导图节点 kind 为 map', mapEntry.kind === 'map')
        check('导图节点 contextValue 为 unimap.map', mapTreeItem.contextValue === 'unimap.map')
        check('导图节点处于无子节点状态 (None = 0)', mapTreeItem.collapsibleState === 0)
        check('导图节点名称去除扩展名 (beta-map)', mapTreeItem.label === 'beta-map')

        // [3] 多级下钻：Work -> 2026 -> plan.um
        console.log('\n[3] 多级目录逐级下钻（Work -> 2026 -> plan.um）')
        const workChildren = await mapsView.getChildren(workEntry)
        const workChildNames = workChildren.map(e => e.file)

        check('Work 目录下过滤 .secret', !workChildNames.includes('.secret'))
        check('Work 目录下过滤 notes.txt', !workChildNames.includes('notes.txt'))
        check('Work 包含 2025、2026、summary.um', workChildNames.includes('2025') && workChildNames.includes('2026') && workChildNames.includes('summary.um'))
        const idx2025 = workChildren.findIndex(e => e.file === '2025')
        const idx2026 = workChildren.findIndex(e => e.file === '2026')
        const idxSummary = workChildren.findIndex(e => e.file === 'summary.um')
        check('Work 目录下文件夹置顶：2025 和 2026 在 summary.um 之前', idx2025 < idxSummary && idx2026 < idxSummary)
        check('Work 目录下文件夹字母升序：2025 在 2026 之前', idx2025 < idx2026)

        // 下钻进入 2026
        const entry2026 = workChildren[idx2026]
        const children2026 = await mapsView.getChildren(entry2026)
        const names2026 = children2026.map(e => e.file)

        check('2026 目录下过滤 draft.md', !names2026.includes('draft.md'))
        check('2026 目录下包含子文件夹 Q1', names2026.includes('Q1'))
        check('2026 目录下包含 plan.um 与 review.olook', names2026.includes('plan.um') && names2026.includes('review.olook'))
        const idxQ1 = children2026.findIndex(e => e.file === 'Q1')
        const idxPlan = children2026.findIndex(e => e.file === 'plan.um')
        check('2026 目录下文件夹 Q1 置顶', idxQ1 < idxPlan)

        const planEntry = children2026[idxPlan]
        const planItem = mapsView.getTreeItem(planEntry)
        check('plan.um 显示名称为 plan', planItem.label === 'plan')
        check('plan.um 绝对路径正确', planEntry.absPath === path.join(tempRoot, 'Work', '2026', 'plan.um'))

        // 下钻进入 Q1
        const entryQ1 = children2026[idxQ1]
        const childrenQ1 = await mapsView.getChildren(entryQ1)
        check('Q1 目录下包含 sprint.um', childrenQ1.length === 1 && childrenQ1[0].file === 'sprint.um')

        // 叶子导图节点 getChildren 返回空数组
        const planChildren = await mapsView.getChildren(planEntry)
        check('导图叶子节点 getChildren 返回空数组', Array.isArray(planChildren) && planChildren.length === 0)

        // 父级导航 getParent 测试
        check('planEntry 的父级为 2026', mapsView.getParent(planEntry)?.file === '2026')
        check('entry2026 的父级为 Work', mapsView.getParent(entry2026)?.file === 'Work')
        check('workEntry 的父级为 null（根目录）', mapsView.getParent(workEntry) === null)

        // [4] 文件夹 CRUD 与指定目录下新建导图操作
        console.log('\n[4] 文件夹与导图管理 CRUD 操作')
        // 4.1 新建文件夹
        const newFolder1 = await createFolder(path.join(tempRoot, 'Work'), '2027')
        check('新建文件夹成功创建物理目录', fs.existsSync(newFolder1))
        const workChildrenAfterNew = await mapsView.getChildren(workEntry)
        check('getChildren 刷新可见新文件夹 2027', workChildrenAfterNew.some(e => e.file === '2027' && e.kind === 'folder'))

        // 重复新建抛错
        let duplicateFolderErr = false
        try {
            await createFolder(path.join(tempRoot, 'Work'), '2027')
        } catch {
            duplicateFolderErr = true
        }
        check('同名文件夹重复创建被阻止', duplicateFolderErr)

        // 4.2 指定目录下新建导图
        const newMapPath = await createMap(path.join(tempRoot, 'Work', '2026'))
        check('指定 Work/2026 目录新建导图创建成功', fs.existsSync(newMapPath))
        check('新导图文件名规范（未命名导图 1.um）', path.basename(newMapPath) === '未命名导图 1.um')
        const children2026AfterMap = await mapsView.getChildren(entry2026)
        check('2026 下钻列表中包含新建导图', children2026AfterMap.some(e => e.file === '未命名导图 1.um'))

        // 4.3 重命名文件夹
        const renamedFolderPath = await renameFolder(newFolder1, '2027-Archive')
        check('重命名文件夹成功修改磁盘路径', fs.existsSync(renamedFolderPath) && !fs.existsSync(newFolder1))
        const workChildrenAfterRename = await mapsView.getChildren(workEntry)
        check('列表中旧名称消失，新名称 2027-Archive 呈现', !workChildrenAfterRename.some(e => e.file === '2027') && workChildrenAfterRename.some(e => e.file === '2027-Archive'))

        // 4.4 删除文件夹
        await deleteFolder(renamedFolderPath)
        check('删除文件夹成功移除磁盘目录', !fs.existsSync(renamedFolderPath))
        const workChildrenAfterDelete = await mapsView.getChildren(workEntry)
        check('列表中已无 2027-Archive', !workChildrenAfterDelete.some(e => e.file === '2027-Archive'))

        // 4.5 安全防线：防止重命名或删除 Vault 根目录
        let deleteRootErr = false
        try {
            await deleteFolder(tempRoot)
        } catch {
            deleteRootErr = true
        }
        check('严禁删除 Vault 根目录（防线生效）', deleteRootErr)

        let renameRootErr = false
        try {
            await renameFolder(tempRoot, 'HackedVault')
        } catch {
            renameRootErr = true
        }
        check('严禁重命名 Vault 根目录（防线生效）', renameRootErr)

        let deleteOutsideErr = false
        try {
            await deleteFolder(os.tmpdir())
        } catch {
            deleteOutsideErr = true
        }
        check('严禁越界删除 Vault 外部路径（作用域守卫生效）', deleteOutsideErr)

        // [5] 纯函数 readDirEntries 独立验证
        console.log('\n[5] 纯函数 readDirEntries 独立验证')
        const directEntries = await readDirEntries(path.join(tempRoot, 'Work', '2026'))
        check('readDirEntries 返回数组', Array.isArray(directEntries))
        check('readDirEntries 包含 Q1 文件夹', directEntries.some(e => e.kind === 'folder' && e.file === 'Q1'))
        check('readDirEntries 包含 plan.um', directEntries.some(e => e.kind === 'map' && e.file === 'plan.um'))

    } finally {
        // 清理临时目录
        try {
            fs.rmSync(tempRoot, { recursive: true, force: true })
        } catch {
            // ignore cleanup failure
        }
    }

    console.log('\n========================================')
    if (failed === 0) {
        console.log(`全部通过！共通过 ${passed} 项，失败 0 项。`)
        console.log('========================================\n')
        process.exit(0)
    } else {
        console.error(`验证失败：通过 ${passed} 项，失败 ${failed} 项！`)
        console.log('========================================\n')
        process.exit(1)
    }
}

run().catch(err => {
    console.error('自测试执行发生未捕获异常:', err)
    process.exit(1)
})
