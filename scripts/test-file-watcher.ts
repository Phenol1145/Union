/**
 * 外部文件变更侦听 / 静默热重载 / 冲突防护 模拟测试
 *
 * 验证目标（与 vscode/src/fileWatcher.ts 的协调器真实逻辑端到端对接）：
 * 1. 自写抑制：webview 经 RPC（volFs.writeMap / saveDataset）保存触发的磁盘事件被忽略
 * 2. 洁净状态（Clean）：外部写入 .um 文件 → watcher 触发 → webview 收到 external-reload（静默热重载）
 * 3. 脏状态（Dirty）：外部写入 → 三路冲突防护对话框拦截 →
 *    覆盖磁盘 / 重载磁盘 / 另存副本 三种决策分别下发正确的 external-conflict 指令；取消不下发
 * 4. 外部删除：洁净状态下收到 kind=deleted 的 external-reload
 * 5. 数据集目录侦听：.unimap/datasets/ 下所有文件的外部增删改 → 广播 datasets-changed（含分类）
 * 6. 纯逻辑单测：routeExternalDocChange 分流、SelfWriteGate 哈希/删除窗口、conflictCopyPath 命名
 *
 * 运行：pnpm verify:file-watcher（即 tsx scripts/test-file-watcher.ts）
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createRequire } from 'module'

// 1. Mock vscode 模块：createFileSystemWatcher 用真实 fs.watch(recursive) 实现，
//    使协调器的防抖 / 自写抑制 / 分流逻辑在真实磁盘事件下运转
const require = createRequire(import.meta.url)
const Module = require('module')
const origRequire = Module.prototype.require

let mockConfiguredVaultDir: string | undefined

class MockRelativePattern {
    base: string
    pattern: string
    constructor(base: string | { uri?: { fsPath: string }; fsPath?: string }, pattern: string) {
        this.base = typeof base === 'string' ? base : (base.uri?.fsPath ?? base.fsPath ?? String(base))
        this.pattern = pattern
    }
}

function mockCreateFileSystemWatcher(target: MockRelativePattern | string): {
    onDidChange(cb: (uri: { fsPath: string }) => void): { dispose(): void }
    onDidCreate(cb: (uri: { fsPath: string }) => void): { dispose(): void }
    onDidDelete(cb: (uri: { fsPath: string }) => void): { dispose(): void }
    dispose(): void
} {
    const base = typeof target === 'string' ? String(mockConfiguredVaultDir ?? process.cwd()) : target.base
    const pattern = typeof target === 'string' ? target : target.pattern
    const listeners: Record<'change' | 'create' | 'delete', Array<(uri: { fsPath: string }) => void>> = {
        change: [], create: [], delete: [],
    }
    // 协调器只用到两种 pattern：精确文件名（文档侦听）与 .unimap/datasets/ 前缀（数据集侦听）
    const matches = (rel: string): boolean => {
        if (pattern.includes('**')) {
            const prefix = pattern.split('/**')[0] + '/'
            return rel.split(path.sep).join('/').startsWith(prefix.split(path.sep).join('/'))
        }
        return rel === pattern
    }
    const raw = fs.watch(base, { recursive: true }, (_evt, filename) => {
        const rel = String(filename)
        if (!matches(rel)) return
        if (path.basename(rel).startsWith('.')) return // 原子写临时文件
        const abs = path.join(base, rel)
        const exists = fs.existsSync(abs)
        // create 与 change 在协调器中等价处理（防抖后统一读盘判定）
        const emit = (kind: 'change' | 'delete'): void => {
            for (const cb of listeners[kind]) cb({ fsPath: abs })
        }
        if (exists) emit('change')
        else emit('delete')
    })
    return {
        onDidChange(cb) { listeners.change.push(cb); return { dispose() { /* 汇总 dispose */ } } },
        onDidCreate(cb) { listeners.create.push(cb); return { dispose() { /* 汇总 dispose */ } } },
        onDidDelete(cb) { listeners.delete.push(cb); return { dispose() { /* 汇总 dispose */ } } },
        dispose() { raw.close() },
    }
}

Module.prototype.require = function (id: string) {
    if (id === 'vscode') {
        return {
            RelativePattern: MockRelativePattern,
            workspace: {
                getConfiguration: (section: string) => ({
                    get: (key: string) => {
                        if (section === 'unimap' && key === 'vaultPath') return mockConfiguredVaultDir
                        return undefined
                    },
                }),
                workspaceFolders: mockConfiguredVaultDir ? [{ uri: { fsPath: mockConfiguredVaultDir } }] : [],
                createFileSystemWatcher: mockCreateFileSystemWatcher,
            },
        }
    }
    return origRequire.apply(this, arguments)
}

// 引入被测真实模块：走 CJS require 管线（使上面的 vscode mock 生效）；
// import type 仅作类型标注，运行时被擦除
import type * as volFsType from '../vscode-unimap/src/volFs'
import type * as fwType from '../vscode-unimap/src/fileWatcher'
const volFs = require('../vscode-unimap/src/volFs') as typeof volFsType
const fw = require('../vscode-unimap/src/fileWatcher') as typeof fwType
const {
    UnimapWatcherCoordinator,
    SelfWriteGate,
    hashBuffer,
    routeExternalDocChange,
    CONFLICT_OVERWRITE,
    CONFLICT_RELOAD,
    CONFLICT_COPY,
} = fw
type WatchView = fwType.WatchView

// ---------- 断言与工具 ----------

let passCount = 0
let failCount = 0

function assert(cond: unknown, label: string): void {
    if (cond) {
        passCount++
        console.log(`  ✓ ${label}`)
    } else {
        failCount++
        console.error(`  ✗ ${label}`)
    }
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
    assert(
        JSON.stringify(actual) === JSON.stringify(expected),
        `${label}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`,
    )
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

interface CapturedCommand {
    view: string
    action: string
    payload?: unknown
}

function makeWrapper(text: string, extra = ''): Record<string, unknown> {
    return {
        version: '1.0.0',
        app: 'Unimap',
        created: 1,
        modified: 1,
        document: {
            id: 'doc-selftest',
            name: text,
            root: { id: 'root', text, children: extra ? [{ id: extra, text: extra, children: [] }] : [] },
            layout: 'mind',
            theme: 'light',
            createdAt: 1,
            updatedAt: 1,
            version: '1.0.0',
        },
    }
}

async function runVerification(): Promise<void> {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-filewatcher-'))
    mockConfiguredVaultDir = vault
    console.log(`\n[1] 临时 Vault: ${vault}`)

    try {
        // ---------- 纯逻辑单测 ----------
        console.log('\n[2] 纯逻辑：分流 / 自写门 / 副本命名')
        assertEqual(routeExternalDocChange(false), 'silent-reload', '洁净状态 → 静默热重载')
        assertEqual(routeExternalDocChange(true), 'conflict', '脏状态 → 冲突防护')

        const gate = new SelfWriteGate()
        const h1 = hashBuffer(Buffer.from('{"a":1}'))
        gate.noteWrite('/x/a.um', h1)
        assert(gate.isSelfWrite('/x/a.um', h1), '自写哈希一致 → 识别为自写')
        assert(!gate.isSelfWrite('/x/a.um', hashBuffer(Buffer.from('{"a":2}'))), '外部内容哈希不同 → 放行')
        assert(!gate.isSelfWrite('/x/other.um', h1), '未登记文件 → 放行')
        gate.noteDelete('/x/a.um')
        assert(gate.isRecentSelfDelete('/x/a.um'), '自删 grace 窗口内 → 抑制')
        assert(!gate.isRecentSelfDelete('/x/b.um'), '未自删文件不抑制')

        const copyName = path.basename(volFs.conflictCopyPath(path.join(vault, '测试导图.um')))
        assert(/^测试导图\.conflict-\d{8}-\d{6}\.um$/.test(copyName), `冲突副本命名符合 <原名>.conflict-<时间戳>.um（${copyName}）`)

        // ---------- 协调器 + 真实 watcher ----------
        console.log('\n[3] 协调器装配（真实 fs.watch 驱动）')
        const commands: CapturedCommand[] = []
        let editorDirty = false
        let dialogChoice: string | undefined
        let dialogCalls = 0

        const coordinator = new UnimapWatcherCoordinator({
            showDialog: () => {
                dialogCalls++
                return Promise.resolve(dialogChoice)
            },
            getVaultDir: () => vault,
        })

        const editorView: WatchView = {
            mode: 'editor',
            file: null,
            label: '测试导图.um',
            get dirty() { return editorDirty },
            postCommand: (action, payload) => commands.push({ view: 'editor', action, payload }),
        }
        const panelView: WatchView = {
            mode: 'panel',
            file: null,
            label: 'panel',
            get dirty() { return false },
            postCommand: (action, payload) => commands.push({ view: 'panel', action, payload }),
        }
        coordinator.addView(panelView)

        // 初始文档：模拟 webview 保存 + 自写登记
        const docFile = await volFs.writeMap('测试导图.um', makeWrapper('测试导图', '节点A'))
        editorView.file = docFile
        coordinator.addView(editorView)
        const unwatchDoc = coordinator.watchDoc(docFile)
        await coordinator.noteSelfWrite(docFile)
        console.log(`  文档: ${docFile}`)

        // ---------- 自写抑制 ----------
        console.log('\n[4] 自写抑制：RPC 保存（防抖窗口后）不触发任何通知')
        await volFs.writeMap('测试导图.um', makeWrapper('测试导图', '节点A-自写'))
        await coordinator.noteSelfWrite(docFile)
        await sleep(1000)
        assertEqual(commands, [], 'webview 自身保存不产生 external-* / datasets-changed 命令')

        // ---------- 洁净状态 → 静默热重载 ----------
        console.log('\n[5] 洁净状态：外部写入 → external-reload（静默热重载）')
        fs.writeFileSync(docFile, JSON.stringify(makeWrapper('测试导图-外部1', 'Git 切换'), null, 2))
        await sleep(1000)
        assertEqual(commands.length, 1, '仅通知目标 editor 视图')
        assertEqual(commands[0]?.action, 'external-reload', '洁净状态下发 external-reload')
        assertEqual((commands[0]?.payload as { file?: string; kind?: string })?.file, docFile, 'payload 携带绝对路径')
        assertEqual((commands[0]?.payload as { kind?: string })?.kind, 'changed', '变更类型为 changed')

        // ---------- 脏状态 → 三路冲突防护 ----------
        console.log('\n[6] 脏状态：外部写入 → 冲突防护对话框拦截')
        for (const [choice, resolution] of [
            [CONFLICT_RELOAD, 'reload'],
            [CONFLICT_OVERWRITE, 'overwrite'],
            [CONFLICT_COPY, 'copy'],
        ] as const) {
            commands.length = 0
            dialogCalls = 0
            editorDirty = true
            dialogChoice = choice
            fs.writeFileSync(docFile, JSON.stringify(makeWrapper(`测试导图-外部-${resolution}`, '外部修改'), null, 2))
            await sleep(1000)
            assertEqual(dialogCalls, 1, `选择「${choice}」时对话框弹出一次`)
            assertEqual(commands.length, 1, '仅目标 editor 视图收到冲突决策')
            assertEqual(commands[0]?.action, 'external-conflict', '下发 external-conflict')
            assertEqual((commands[0]?.payload as { resolution?: string })?.resolution, resolution, `决策透传 ${resolution}`)
        }

        // 取消对话框 → 不下发任何命令
        commands.length = 0
        dialogCalls = 0
        editorDirty = true
        dialogChoice = undefined
        fs.writeFileSync(docFile, JSON.stringify(makeWrapper('测试导图-外部-取消', '外部修改'), null, 2))
        await sleep(1000)
        assertEqual(dialogCalls, 1, '取消场景：对话框弹出一次')
        assertEqual(commands, [], '用户取消（保留现场）不下发命令')

        // ---------- 外部删除（洁净） ----------
        console.log('\n[7] 外部删除：洁净状态 → external-reload(kind=deleted)')
        commands.length = 0
        editorDirty = false
        dialogChoice = CONFLICT_RELOAD
        fs.rmSync(docFile)
        await sleep(1000)
        assertEqual(commands.length, 1, '删除事件通知目标视图')
        assertEqual((commands[0]?.payload as { kind?: string })?.kind, 'deleted', '变更类型为 deleted')
        unwatchDoc.dispose()
        commands.length = 0

        // ---------- 数据集目录侦听 ----------
        console.log('\n[8] 数据集：自写抑制 + 外部写入广播')
        const dsData = { id: 'ds1', name: '数据集1', columns: [], rows: [], createdAt: 1, updatedAt: 1 }
        const dsPath = await volFs.saveDataset('tables', 'ds1', dsData)
        await coordinator.noteSelfWrite(dsPath)
        await sleep(1000)
        assertEqual(commands, [], '数据集 RPC 保存被自写抑制')

        fs.writeFileSync(path.join(vault, '.unimap', 'datasets', 'tables', 'ds2.json'), JSON.stringify({
            id: 'ds2', name: '外部数据集', columns: [], rows: [], createdAt: 1, updatedAt: 2,
        }), 'utf8')
        await sleep(1000)
        const datasetCmds = commands.filter(c => c.action === 'datasets-changed')
        assertEqual(datasetCmds.length, 2, 'editor 与 panel 视图都收到广播')
        assertEqual(
            datasetCmds.every(c => (c.payload as { category?: string })?.category === 'tables'),
            true,
            'payload 携带数据集分类 tables',
        )

        // 数据集外部删除同样广播
        commands.length = 0
        fs.rmSync(path.join(vault, '.unimap', 'datasets', 'tables', 'ds2.json'))
        await sleep(1000)
        assertEqual(
            commands.some(c => c.action === 'datasets-changed'),
            true,
            '数据集外部删除触发广播',
        )

        // ---------- writeMapCopy（冲突副本落盘） ----------
        console.log('\n[9] 冲突副本：writeMapCopy 原子写入 + 命名')
        const srcFile = await volFs.writeMap('冲突源.um', makeWrapper('冲突源', '本地更改'))
        const copy1 = await volFs.writeMapCopy(srcFile, makeWrapper('冲突源', '本地更改'), new Set([srcFile]))
        assert(fs.existsSync(copy1), '副本已写入磁盘')
        assert(path.dirname(copy1) === path.dirname(srcFile), '副本与原文件同目录')
        assert(
            /冲突源\.conflict-\d{8}-\d{6}(-\d+)?\.um$/.test(path.basename(copy1)),
            `副本命名符合冲突副本规范（${path.basename(copy1)}）`,
        )
        let rejected = false
        try {
            await volFs.writeMapCopy('/etc/passwd', makeWrapper('x'), new Set([srcFile]))
        } catch {
            rejected = true
        }
        assert(rejected, '未登记绝对路径拒绝写副本（作用域守卫）')

        // ---------- 导图重命名与侦听自写迁移 ----------
        console.log('\n[10] 导图重命名：root 同步 + 协调器侦听迁移')
        const toRenameFile = await volFs.writeMap('待重命名导图.um', makeWrapper('待重命名导图', '原始内容'))
        const renameViewCommands: Array<{ action: string; payload?: unknown }> = []
        const renameWatchView: WatchView = {
            mode: 'editor',
            file: toRenameFile,
            label: '待重命名导图.um',
            dirty: false,
            postCommand: (action, payload) => renameViewCommands.push({ action, payload }),
        }
        coordinator.addView(renameWatchView)
        coordinator.watchDoc(toRenameFile)

        const renamedFile = await volFs.renameMap(toRenameFile, '已重命名导图')
        const renamedContent = JSON.parse(fs.readFileSync(renamedFile, 'utf8')) as { document?: { name?: string; root?: { text?: string } } }
        assertEqual(renamedContent.document?.name, '已重命名导图', 'renameMap 写入新 document.name')
        assertEqual(renamedContent.document?.root?.text, '已重命名导图', 'renameMap 强制同步 document.root.text')

        await coordinator.noteRename(toRenameFile, renamedFile)
        assertEqual(renameWatchView.file, renamedFile, 'coordinator 迁移 view.file 为新路径')
        assertEqual(renameWatchView.label, '已重命名导图.um', 'coordinator 迁移 view.label 为新文件名')

        await sleep(1000)
        assertEqual(
            renameViewCommands.length,
            0,
            '重命名产生的自写与自删不触发外部变更通知',
        )

        coordinator.dispose()
        console.log(`\n========================================`)
        console.log(`验证${failCount === 0 ? '全部通过' : '存在失败'}！共通过 ${passCount} 项，失败 ${failCount} 项`)
        console.log(`========================================\n`)
        if (failCount > 0) process.exitCode = 1
    } finally {
        try {
            fs.rmSync(vault, { recursive: true, force: true })
        } catch {
            // 容错忽略
        }
    }
}

runVerification().catch(err => {
    console.error('\n校验失败异常终止:\n', err)
    process.exit(1)
})
