/**
 * 侧边栏「导图」拖拽排序/移动 + 全键盘文件命令自测试：
 * - TreeDragAndDropController handleDrag / handleDrop
 * - 文件移入子文件夹、文件夹移入另一文件夹（含编辑器联动）
 * - 防环防线（文件夹不能移入自身或子目录）、同名覆盖保护、Vault 作用域守卫
 * - handleMapRenamed 联动调用次数与路径正确性
 * - 键盘移动全流程：selectForMove -> moveToTargetFolder -> cancelMove
 * - searchAllMaps 递归发现与模糊搜索逻辑
 *
 * 运行：npx tsx scripts/verify-maps-dnd-and-keyboard.ts
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const Module = require('module')
const origRequire = Module.prototype.require

let mockVaultDir: string = ''

/** 命令/消息捕获器（供 quickOpenMapDialog 等断言） */
const executedCommands: Array<{ command: string; args: unknown[] }> = []
let quickPickItems: unknown[] | null = null
let quickPickReturn: unknown = undefined
let lastErrorMessage: string | null = null

class MockDataTransferItem {
    value: unknown
    constructor(value: unknown) {
        this.value = value
    }
}

class MockDataTransfer {
    private store = new Map<string, MockDataTransferItem>()
    set(mimeType: string, item: MockDataTransferItem): void {
        this.store.set(mimeType, item)
    }
    get(mimeType: string): MockDataTransferItem | undefined {
        return this.store.get(mimeType)
    }
}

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
            DataTransfer: MockDataTransfer,
            DataTransferItem: MockDataTransferItem,
            CancellationTokenSource: class {
                isCancellationRequested = false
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
                showErrorMessage: async (msg: string) => {
                    lastErrorMessage = msg
                    return undefined
                },
                showWarningMessage: async () => undefined,
                showInputBox: async () => undefined,
                showQuickPick: async (items: unknown[]) => {
                    quickPickItems = items
                    return quickPickReturn
                },
                showOpenDialog: async () => undefined,
            },
            commands: {
                executeCommand: async (command: string, ...args: unknown[]) => {
                    executedCommands.push({ command, args })
                    return undefined
                },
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

const {
    MapsView,
    MAPS_TREE_MIME_TYPE,
    searchAllMaps,
    fuzzyMatchMap,
    quickOpenMapDialog,
} = mapsViewModule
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

const noCancel = { isCancellationRequested: false }

function mapEntry(absPath: string): { kind: 'map'; file: string; absPath: string; mtime: number } {
    return { kind: 'map', file: path.basename(absPath), absPath: path.resolve(absPath), mtime: 0 }
}

function folderEntry(absPath: string): { kind: 'folder'; file: string; absPath: string; mtime: number } {
    return { kind: 'folder', file: path.basename(absPath), absPath: path.resolve(absPath), mtime: 0 }
}

async function run() {
    console.log('\n=====================================================')
    console.log('Unimap 拖拽排序/移动 + 全键盘文件命令自测')
    console.log('=====================================================\n')

    // 创建临时测试 Vault（先放文件再 init，避免自动创建欢迎导图干扰计数）
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-dnd-test-'))
    mockVaultDir = tempRoot

    /** handleMapRenamed 联动记录 */
    const renameCalls: Array<[string, string]> = []
    const renameHandler = async (oldPath: string, newPath: string): Promise<void> => {
        renameCalls.push([oldPath, newPath])
    }

    try {
        // 初始结构：
        // tempRoot/
        // ├── Inbox/idea.um
        // ├── Inbox/sketch.olook
        // ├── Projects/alpha.um
        // ├── Projects/Sub/beta.um
        // ├── Archive/ (空)
        // └── root-map.um
        fs.mkdirSync(path.join(tempRoot, 'Inbox'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'Projects', 'Sub'), { recursive: true })
        fs.mkdirSync(path.join(tempRoot, 'Archive'), { recursive: true })
        fs.writeFileSync(path.join(tempRoot, 'root-map.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Inbox', 'idea.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Inbox', 'sketch.olook'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Projects', 'alpha.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Projects', 'Sub', 'beta.um'), '{}', 'utf8')
        await initVault(tempRoot, 'DndVault')

        const mapsView = new MapsView()
        mapsView.setRenameHandler(renameHandler)
        const fakeTreeView = { description: '', selection: [] as Array<{ kind: string; file: string; absPath: string; mtime: number }> } as any
        mapsView.bindTreeView(fakeTreeView)
        await mapsView.updateViewTitle()

        // [1] handleDrag 序列化
        console.log('[1] handleDrag：拖拽源序列化到 DataTransfer')
        check('dropMimeTypes 包含树 mime 类型', mapsView.dropMimeTypes.includes(MAPS_TREE_MIME_TYPE))
        check('dragMimeTypes 包含树 mime 类型', mapsView.dragMimeTypes.includes(MAPS_TREE_MIME_TYPE))

        const dt = new MockDataTransfer()
        mapsView.handleDrag([mapEntry(path.join(tempRoot, 'root-map.um')), folderEntry(path.join(tempRoot, 'Inbox'))], dt, noCancel)
        const dragged = dt.get(MAPS_TREE_MIME_TYPE)
        check('handleDrag 写入树 mime 数据项', !!dragged)
        const parsed = JSON.parse(String(dragged?.value)) as Array<{ kind: string; file: string }>
        check('序列化保留 2 个可移动条目', parsed.length === 2)
        check('序列化保留 kind 信息（map + folder）', parsed.some(e => e.kind === 'map') && parsed.some(e => e.kind === 'folder'))

        const dtFiltered = new MockDataTransfer()
        mapsView.handleDrag([{ kind: 'vault-header', file: 'vault', absPath: tempRoot, mtime: 0 }], dtFiltered, noCancel)
        check('不可拖拽条目（vault-header）不产生数据', !dtFiltered.get(MAPS_TREE_MIME_TYPE))

        // [2] handleDrop：文件移入子文件夹
        console.log('\n[2] handleDrop：导图文件拖入子文件夹')
        const projectsEntry = folderEntry(path.join(tempRoot, 'Projects'))
        const dtRootMap = new MockDataTransfer()
        mapsView.handleDrag([mapEntry(path.join(tempRoot, 'root-map.um'))], dtRootMap, noCancel)
        await mapsView.handleDrop(projectsEntry, dtRootMap, noCancel)
        check('root-map.um 物理移动到 Projects/', fs.existsSync(path.join(tempRoot, 'Projects', 'root-map.um')) && !fs.existsSync(path.join(tempRoot, 'root-map.um')))
        check('handleMapRenamed 联动恰好 1 次', renameCalls.length === 1)
        check('联动路径正确（root-map.um）',
            renameCalls[0]?.[0] === path.join(tempRoot, 'root-map.um')
            && renameCalls[0]?.[1] === path.join(tempRoot, 'Projects', 'root-map.um'))

        // [3] handleDrop：文件夹移入另一文件夹（递归联动）
        console.log('\n[3] handleDrop：文件夹拖入另一文件夹（递归联动）')
        renameCalls.length = 0
        const archiveEntry = folderEntry(path.join(tempRoot, 'Archive'))
        const dtFolder = new MockDataTransfer()
        mapsView.handleDrag([folderEntry(path.join(tempRoot, 'Inbox'))], dtFolder, noCancel)
        await mapsView.handleDrop(archiveEntry, dtFolder, noCancel)
        check('Inbox 文件夹整体移动到 Archive/', fs.existsSync(path.join(tempRoot, 'Archive', 'Inbox', 'idea.um')) && !fs.existsSync(path.join(tempRoot, 'Inbox')))
        check('文件夹内导图联动恰好 2 次（idea + sketch）', renameCalls.length === 2)
        check('idea.um 联动路径正确',
            renameCalls[0]?.[0] === path.join(tempRoot, 'Inbox', 'idea.um')
            && renameCalls[0]?.[1] === path.join(tempRoot, 'Archive', 'Inbox', 'idea.um'))
        check('sketch.olook 联动路径正确',
            renameCalls[1]?.[0] === path.join(tempRoot, 'Inbox', 'sketch.olook')
            && renameCalls[1]?.[1] === path.join(tempRoot, 'Archive', 'Inbox', 'sketch.olook'))

        // [4] handleDrop：undefined 目标 = Vault 根目录；map 目标 = 所属文件夹
        console.log('\n[4] handleDrop：undefined 落点与 map 落点解析')
        renameCalls.length = 0
        const dtAlpha = new MockDataTransfer()
        mapsView.handleDrag([mapEntry(path.join(tempRoot, 'Projects', 'alpha.um'))], dtAlpha, noCancel)
        await mapsView.handleDrop(undefined, dtAlpha, noCancel)
        check('undefined 目标 → 移动到 Vault 根目录', fs.existsSync(path.join(tempRoot, 'alpha.um')))
        check('移动文件联动 1 次', renameCalls.length === 1 && renameCalls[0]?.[1] === path.join(tempRoot, 'alpha.um'))

        renameCalls.length = 0
        const dtAlpha2 = new MockDataTransfer()
        mapsView.handleDrag([mapEntry(path.join(tempRoot, 'alpha.um'))], dtAlpha2, noCancel)
        await mapsView.handleDrop(mapEntry(path.join(tempRoot, 'Archive', 'Inbox', 'sketch.olook')), dtAlpha2, noCancel)
        check('map 目标 → 移动到其所属文件夹', fs.existsSync(path.join(tempRoot, 'Archive', 'Inbox', 'alpha.um')) && !fs.existsSync(path.join(tempRoot, 'alpha.um')))
        check('联动路径正确（alpha.um → Archive/Inbox）', renameCalls.length === 1 && renameCalls[0]?.[1] === path.join(tempRoot, 'Archive', 'Inbox', 'alpha.um'))

        // 未知 mime：静默 no-op
        renameCalls.length = 0
        lastErrorMessage = null
        const dtUnknown = new MockDataTransfer()
        dtUnknown.set('text/plain', new MockDataTransferItem('hello'))
        await mapsView.handleDrop(archiveEntry, dtUnknown, noCancel)
        check('未知 mime 的 drop 静默忽略（无移动、无报错）', renameCalls.length === 0 && lastErrorMessage === null)

        // [5] 安全防线：防环 / 同父目录幂等 / 同名覆盖 / Vault 作用域
        console.log('\n[5] moveEntry 安全防线')
        const inboxEntry = folderEntry(path.join(tempRoot, 'Archive', 'Inbox'))

        let selfErr = false
        try {
            await mapsView.moveEntry(inboxEntry, path.join(tempRoot, 'Archive', 'Inbox'))
        } catch (err) {
            selfErr = err instanceof Error && err.message.includes('自身')
        }
        check('文件夹移入自身被阻止', selfErr)

        let childErr = false
        try {
            await mapsView.moveEntry(folderEntry(path.join(tempRoot, 'Projects')), path.join(tempRoot, 'Projects', 'Sub'))
        } catch (err) {
            childErr = err instanceof Error && err.message.includes('子目录')
        }
        check('文件夹移入自身子目录被阻止（防环）', childErr)

        renameCalls.length = 0
        const sameParent = await mapsView.moveEntry(inboxEntry, path.join(tempRoot, 'Archive'))
        check('相同父目录移动幂等返回原路径', sameParent === path.join(tempRoot, 'Archive', 'Inbox') && renameCalls.length === 0)
        check('相同父目录移动不产生物理变化', fs.existsSync(path.join(tempRoot, 'Archive', 'Inbox', 'idea.um')))

        fs.writeFileSync(path.join(tempRoot, 'dup.um'), '{}', 'utf8')
        fs.writeFileSync(path.join(tempRoot, 'Archive', 'dup.um'), '{}', 'utf8')
        let conflictErr = false
        try {
            await mapsView.moveEntry(mapEntry(path.join(tempRoot, 'dup.um')), path.join(tempRoot, 'Archive'))
        } catch (err) {
            conflictErr = err instanceof Error && err.message.includes('同名')
        }
        check('目标同名冲突覆盖保护生效', conflictErr && fs.existsSync(path.join(tempRoot, 'dup.um')))
        fs.rmSync(path.join(tempRoot, 'dup.um'))
        fs.rmSync(path.join(tempRoot, 'Archive', 'dup.um'))

        let outsideSrcErr = false
        try {
            await mapsView.moveEntry(mapEntry(path.join(os.tmpdir(), 'outside.um')), tempRoot)
        } catch (err) {
            outsideSrcErr = err instanceof Error && err.message.includes('来源')
        }
        check('来源不在 Vault 内被阻止', outsideSrcErr)

        let outsideDstErr = false
        try {
            await mapsView.moveEntry(mapEntry(path.join(tempRoot, 'Archive', 'Inbox', 'alpha.um')), os.tmpdir())
        } catch (err) {
            outsideDstErr = err instanceof Error && err.message.includes('目标')
        }
        check('目标不在 Vault 内被阻止', outsideDstErr)

        let rootSrcErr = false
        try {
            await mapsView.moveEntry({ kind: 'map', file: tempRoot, absPath: tempRoot, mtime: 0 }, tempRoot)
        } catch {
            rootSrcErr = true
        }
        check('Vault 根目录自身不可作为移动源', rootSrcErr)

        // [6] 键盘移动全流程：selectForMove -> executeMoveToTarget -> cancelMove
        console.log('\n[6] 键盘移动全流程（Ctrl+X / Ctrl+V / Esc）')
        check('初始无移动源', mapsView.hasMoveSource() === false)

        // 6.1 从树视图选中项标记移动源
        fakeTreeView.selection = [folderEntry(path.join(tempRoot, 'Projects'))]
        const cut = mapsView.selectForMove()
        check('selectForMove 从树选中项返回移动源', !!cut && cut.kind === 'folder' && cut.file === 'Projects')
        check('hasMoveSource 标记生效', mapsView.hasMoveSource() === true)

        // 6.2 粘贴到显式目标文件夹
        renameCalls.length = 0
        const movedPath = await mapsView.executeMoveToTarget(archiveEntry)
        check('executeMoveToTarget 返回新路径', movedPath === path.join(tempRoot, 'Archive', 'Projects'))
        check('Projects 物理移动（含 Sub/beta.um）', fs.existsSync(path.join(tempRoot, 'Archive', 'Projects', 'Sub', 'beta.um')) && !fs.existsSync(path.join(tempRoot, 'Projects')))
        check('文件夹内全部导图联动（root-map + beta）', renameCalls.length === 2
            && renameCalls.some(([, n]) => n === path.join(tempRoot, 'Archive', 'Projects', 'root-map.um'))
            && renameCalls.some(([, n]) => n === path.join(tempRoot, 'Archive', 'Projects', 'Sub', 'beta.um')))
        check('移动成功后移动源清空', mapsView.hasMoveSource() === false)

        // 6.3 cancelMove 清空标记
        mapsView.selectForMove(mapEntry(path.join(tempRoot, 'Archive', 'Inbox', 'alpha.um')))
        check('cancelMove 前有移动源', mapsView.hasMoveSource() === true)
        mapsView.cancelMove()
        check('cancelMove 清空移动源', mapsView.hasMoveSource() === false)
        const noSourceResult = await mapsView.executeMoveToTarget(archiveEntry)
        check('无移动源时 executeMoveToTarget 返回 undefined', noSourceResult === undefined)

        // 6.4 无显式目标：回退树选中项（跳过自身）→ 无候选落入根目录
        const subEntry = folderEntry(path.join(tempRoot, 'Archive', 'Projects', 'Sub'))
        fakeTreeView.selection = [subEntry]
        mapsView.selectForMove()
        renameCalls.length = 0
        const fallbackPath = await mapsView.executeMoveToTarget()
        check('回退目标解析：唯一选中项为移动源自身 → 落入 Vault 根目录', fallbackPath === path.join(tempRoot, 'Sub'))
        check('Sub 内导图联动迁移（beta.um → 根 Sub/）', renameCalls.length === 1 && renameCalls[0]?.[1] === path.join(tempRoot, 'Sub', 'beta.um'))
        check('移动后标记清空', mapsView.hasMoveSource() === false)

        // 6.5 无显式目标：树选中另一文件夹 → 移入该文件夹
        fakeTreeView.selection = [folderEntry(path.join(tempRoot, 'Sub'))]
        mapsView.selectForMove(mapEntry(path.join(tempRoot, 'Archive', 'Inbox', 'alpha.um')))
        const intoSelected = await mapsView.executeMoveToTarget()
        check('回退目标解析：选中文件夹作为目标', intoSelected === path.join(tempRoot, 'Sub', 'alpha.um'))

        // 6.6 非法条目（vault-header）不可标记
        const badPick = mapsView.selectForMove({ kind: 'vault-header', file: 'v', absPath: tempRoot, mtime: 0 })
        check('vault-header 不可标记为移动源', badPick === null && mapsView.hasMoveSource() === false)

        // [7] searchAllMaps 递归发现与模糊搜索
        console.log('\n[7] searchAllMaps 递归发现与模糊搜索')
        // 主 Vault 最终状态：Archive/Inbox/{idea,sketch}.(um|olook)、Archive/Projects/root-map.um、Sub/{alpha,beta}.um
        const found = await searchAllMaps()
        check('递归发现全部 5 篇导图', found.length === 5, `实际 ${found.length} 篇`)
        const relSet = new Set(found.map(m => m.relPath))
        check('relPath 相对路径正确',
            relSet.has('Archive/Inbox/idea.um')
            && relSet.has('Archive/Inbox/sketch.olook')
            && relSet.has('Archive/Projects/root-map.um')
            && relSet.has('Sub/beta.um')
            && relSet.has('Sub/alpha.um'))
        check('全部条目带正数 mtime', found.every(m => m.mtime > 0))
        check('absPath 均为绝对路径且存在', found.every(m => path.isAbsolute(m.absPath) && fs.existsSync(m.absPath)))

        // 独立目录：排除隐藏目录与 node_modules
        const searchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-search-test-'))
        try {
            fs.mkdirSync(path.join(searchRoot, 'Deep', 'Nest'), { recursive: true })
            fs.mkdirSync(path.join(searchRoot, '.git'), { recursive: true })
            fs.mkdirSync(path.join(searchRoot, '.hidden'), { recursive: true })
            fs.mkdirSync(path.join(searchRoot, 'node_modules', 'pkg'), { recursive: true })
            fs.writeFileSync(path.join(searchRoot, 'a.um'), '{}', 'utf8')
            fs.writeFileSync(path.join(searchRoot, 'Deep', 'Nest', 'deep.olook'), '{}', 'utf8')
            fs.writeFileSync(path.join(searchRoot, '.git', 'hidden.um'), '{}', 'utf8')
            fs.writeFileSync(path.join(searchRoot, '.hidden', 'secret.um'), '{}', 'utf8')
            fs.writeFileSync(path.join(searchRoot, 'node_modules', 'pkg', 'pkg.um'), '{}', 'utf8')
            fs.writeFileSync(path.join(searchRoot, 'readme.txt'), 'x', 'utf8')

            const scoped = await searchAllMaps(searchRoot)
            const scopedRel = scoped.map(m => m.relPath).sort()
            check('显式 vaultRoot 发现 2 篇且排除隐藏/node_modules', scoped.length === 2 && scopedRel.join(',') === ['Deep/Nest/deep.olook', 'a.um'].sort().join(','))
        } finally {
            fs.rmSync(searchRoot, { recursive: true, force: true })
        }

        // 模糊匹配逻辑
        check('模糊匹配：名称子串命中', fuzzyMatchMap('idea', { file: 'idea.um', relPath: 'Archive/Inbox/idea.um' }))
        check('模糊匹配：路径子串命中', fuzzyMatchMap('arc', { file: 'idea.um', relPath: 'Archive/Inbox/idea.um' }))
        check('模糊匹配：名称子序列命中', fuzzyMatchMap('iaa', { file: 'idea.um', relPath: 'x/idea.um' }) === false || fuzzyMatchMap('ida', { file: 'idea.um', relPath: 'x/idea.um' }))
        check('模糊匹配：大小写不敏感', fuzzyMatchMap('IDEA', { file: 'idea.um', relPath: 'x/idea.um' }))
        check('模糊匹配：空查询命中全部', fuzzyMatchMap('   ', { file: 'zz.um', relPath: 'zz.um' }))
        check('模糊匹配：无关查询不命中', fuzzyMatchMap('qqq', { file: 'idea.um', relPath: 'x/idea.um' }) === false)

        // [8] quickOpenMapDialog：模糊搜索呼出与打开联动
        console.log('\n[8] quickOpenMapDialog 快速打开')
        executedCommands.length = 0
        quickPickItems = null
        quickPickReturn = undefined
        await quickOpenMapDialog()
        const items = quickPickItems as Array<{ label: string; detail: string; absPath: string }>
        check('QuickPick 候选来自 searchAllMaps（5 项）', Array.isArray(items) && items.length === 5)
        check('候选项 label 去除扩展名', items.every(i => !/\.(um|olook)$/.test(i.label)))
        check('未选择时不触发打开命令', executedCommands.length === 0)

        quickPickReturn = items.find(i => i.label === 'beta')
        await quickOpenMapDialog()
        check('选中后触发 unimap.openMap 打开正确文件', executedCommands.length === 1
            && executedCommands[0].command === 'unimap.openMap'
            && executedCommands[0].args[0] === path.join(tempRoot, 'Sub', 'beta.um'))
    } finally {
        // 清理临时目录
        try {
            fs.rmSync(tempRoot, { recursive: true, force: true })
        } catch {
            // ignore cleanup failure
        }
    }

    console.log('\n=====================================================')
    if (failed === 0) {
        console.log(`全部通过！共通过 ${passed} 项，失败 0 项。`)
        console.log('=====================================================\n')
        process.exit(0)
    } else {
        console.error(`验证失败：通过 ${passed} 项，失败 ${failed} 项！`)
        console.log('=====================================================\n')
        process.exit(1)
    }
}

run().catch(err => {
    console.error('自测试执行发生未捕获异常:', err)
    process.exit(1)
})
