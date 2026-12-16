/**
 * Unikeys 视窗状态向量感知器与现代模态引擎全量自动化自证脚本
 *
 * 验证目标：
 * 1. 7 维状态向量 S = [W1, W2, W3, W4, W5, W6, W7] 空间定义与三态计算；
 * 2. 状态 2 唯一性约束公理（任意时刻至多一个组件聚焦，冲突时仲裁退化为 1）；
 * 3. 终端安全绝对隔离（W5=2 时零拦截，完全透传原生输入）；
 * 4. 编辑器聚焦态（W1=2/W2=2）Normal 与 Insert 模式切换与按键映射；
 * 5. 侧边栏聚焦态（W3=2）大纲目录导航（h/j/k/l）；
 * 6. 导图画布聚焦态（W7=2）AST 节点遍历与编辑（h/j/k/l/tab/enter/space）；
 * 7. Context Key 上下文写回正确性；
 * 8. package.json 声明的命令与快捷键 when 隔离守卫。
 *
 * 运行方式：npx tsx scripts/verify-unikeys-vector-modes.ts
 */

import * as fs from 'fs'
import * as path from 'path'
import { Module } from 'module'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// 注入模拟的 vscode 运行时支持（允许纯 Node / tsx 环境直接加载执行）
const origRequire = (Module.prototype as any).require
;(Module.prototype as any).require = function (id: string, ...rest: any[]) {
    if (id === 'vscode') {
        return {
            commands: {
                executeCommand: async () => {},
                registerCommand: () => ({ dispose: () => {} }),
            },
            window: {
                onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
                onDidChangeVisibleTextEditors: () => ({ dispose: () => {} }),
                onDidChangeActiveTerminal: () => ({ dispose: () => {} }),
                onDidOpenTerminal: () => ({ dispose: () => {} }),
                onDidCloseTerminal: () => ({ dispose: () => {} }),
                createStatusBarItem: () => ({ show: () => {}, hide: () => {}, text: '', tooltip: '', dispose: () => {} }),
                tabGroups: {
                    onDidChangeTabs: () => ({ dispose: () => {} }),
                    onDidChangeTabGroups: () => ({ dispose: () => {} }),
                },
            },
            ViewColumn: { One: 1, Two: 2, Three: 3 },
            StatusBarAlignment: { Left: 1, Right: 2 },
            ThemeColor: class { constructor(public id: string) {} },
        }
    }
    return origRequire.apply(this, [id, ...rest])
}

let passed = 0
let failed = 0

function assert(title: string, condition: boolean, detail?: string): void {
    if (condition) {
        passed++
        console.log(`  ✓ ${title}`)
    } else {
        failed++
        console.error(`  ✗ ${title}${detail ? ` — 详情: ${detail}` : ''}`)
    }
}

class TestContextDispatcher {
    readonly store = new Map<string, unknown>()
    setContext(key: string, value: unknown): void {
        this.store.set(key, value)
    }
}

class TestCommandRunner {
    readonly calls: Array<{ command: string; args: unknown[] }> = []
    run = async (command: string, ...args: unknown[]): Promise<unknown> => {
        this.calls.push({ command, args })
        return undefined
    }
}

async function runVerificationSuite(): Promise<void> {
    const {
        WINDOW_DIMENSIONS,
        INITIAL_VECTOR_STATE,
        getVectorHash,
        parseVectorHash,
        normalizeVector,
        getFocusedDimension,
        VectorStateTracker,
    } = await import('../unikeys/src/vectorState')
    const { ModeManager } = await import('../unikeys/src/modeManager')
    type VectorState = import('../unikeys/src/vectorState').VectorState
    console.log('===============================================================')
    console.log('Unikeys 现代模态引擎：视窗状态向量感知器与模式分派自证套件')
    console.log('===============================================================\n')

    // ---------- [1] 7 维状态向量定义与三态计算 ----------
    console.log('[1] 7 维状态向量空间定义与计算验证')
    assert('7 维分量完整性', WINDOW_DIMENSIONS.length === 7 &&
        WINDOW_DIMENSIONS.join(',') === 'W1,W2,W3,W4,W5,W6,W7')

    const initial = { ...INITIAL_VECTOR_STATE }
    assert('初始状态为全 0 (不可见态)', getVectorHash(initial) === '0000000')

    const sample: VectorState = {
        W1: 2, W2: 1, W3: 1, W4: 0, W5: 0, W6: 0, W7: 0
    }
    const hash = getVectorHash(sample)
    assert('哈希输出 7 位字符串', hash === '2110000')

    const parsed = parseVectorHash('1201002')
    assert('从哈希反解向量三态值', parsed.W1 === 1 && parsed.W2 === 2 && parsed.W4 === 1 && parsed.W7 === 1,
        `parsed=${JSON.stringify(parsed)}`)

    assert('获取聚焦维度 (getFocusedDimension)', getFocusedDimension(sample) === 'W1')
    assert('无聚焦视窗返回 null', getFocusedDimension(initial) === null)

    // ---------- [2] 状态 2 唯一性约束公理验证 ----------
    console.log('\n[2] 状态 2 唯一性约束公理验证（至多 1 个分量为 2）')

    // 冲突向量：W1=2, W3=2, W7=2（同时试图聚焦）
    const multiFocused: VectorState = {
        W1: 2, W2: 0, W3: 2, W4: 0, W5: 0, W6: 0, W7: 2
    }
    const normalizedW3 = normalizeVector(multiFocused, 'W3')
    assert('指定优先聚焦视窗 W3 胜出', normalizedW3.W3 === 2)
    assert('其余竞争聚焦视窗退化为可见非焦点 1 (W1=1, W7=1)', normalizedW3.W1 === 1 && normalizedW3.W7 === 1)
    assert('归一化后系统中处于 2 的分量恰好为 1', Object.values(normalizedW3).filter(v => v === 2).length === 1)

    const normalizedDefault = normalizeVector(multiFocused)
    assert('未指定优先视窗时仲裁后仍保持状态 2 唯一性', Object.values(normalizedDefault).filter(v => v === 2).length === 1)

    const allUnfocused: VectorState = {
        W1: 1, W2: 1, W3: 1, W4: 0, W5: 0, W6: 0, W7: 0
    }
    const normAllUnfocused = normalizeVector(allUnfocused)
    assert('无聚焦视窗时所有分量保持 <= 1', Object.values(normAllUnfocused).every(v => v <= 1))

    // ---------- [3] 状态向量感知器与 Context Key 联动 ----------
    console.log('\n[3] 视窗状态向量感知器 (VectorStateTracker) 与 Context Key 回写')
    const ctx = new TestContextDispatcher()
    const tracker = new VectorStateTracker(ctx)

    tracker.applyVector({ W1: 2, W3: 1 })
    assert('感知器同步 unikeys.vectorState', ctx.store.get('unikeys.vectorState') === '2010000')
    assert('感知器同步 unikeys.focusTarget', ctx.store.get('unikeys.focusTarget') === 'w1')
    assert('感知器同步 unikeys.w1 = 2', ctx.store.get('unikeys.w1') === 2)
    assert('感知器同步 unikeys.w3 = 1', ctx.store.get('unikeys.w3') === 1)
    assert('感知器同步 unikeys.editorFocused = true', ctx.store.get('unikeys.editorFocused') === true)
    assert('感知器同步 unikeys.terminalIsolated = false', ctx.store.get('unikeys.terminalIsolated') === false)

    // 监听器广播测试
    let receivedHash = ''
    const sub = tracker.onDidChangeVectorState((curr, prev, h) => {
        receivedHash = h
    })
    tracker.applyVector({ W1: 1, W5: 2 })
    assert('状态变更广播成功触发且哈希准确', receivedHash === '1010200', `hash=${receivedHash}`)
    sub.dispose()

    // ---------- [4] 终端安全绝对隔离验证 (W5=2) ----------
    console.log('\n[4] 终端安全绝对隔离验证 (W5=2 零拦截/零干扰)')
    const runner = new TestCommandRunner()
    const modeMgr = new ModeManager(tracker, ctx, runner.run)

    tracker.applyVector({ W5: 2 })
    assert('终端处于聚焦态，isTerminalIsolated() 为 true', modeMgr.isTerminalIsolated() === true)
    assert('上下文标记 unikeys.terminalIsolated 为 true', ctx.store.get('unikeys.terminalIsolated') === true)

    // 终端聚焦下尝试输入各类按键，必须全部返回 false（即不拦截、零干扰）
    const testKeys = ['i', 'h', 'j', 'k', 'l', 'w', 'b', 'x', 'u', 'Escape', 'Enter', 'Tab', 'Space']
    let anyIntercepted = false
    for (const key of testKeys) {
        const handled = await modeMgr.handleKey(key)
        if (handled) anyIntercepted = true
    }
    assert('所有按键在 W5=2 时均未被拦截（handleKey 返回 false）', anyIntercepted === false)
    assert('终端聚焦态下未触发任何 VSCode 命令', runner.calls.length === 0)

    // ---------- [5] 编辑器聚焦态 (W1=2/W2=2) Normal 与 Insert 模态流转 ----------
    console.log('\n[5] 编辑器聚焦态 (W1=2) 模态流转与按键映射验证')
    tracker.applyVector({ W1: 2, W5: 0 }, 'W1')
    modeMgr.enterNormalMode()

    assert('初始为 Normal 模式', modeMgr.currentMode === 'normal')
    assert('Context 写入 unikeys.mode = normal', ctx.store.get('unikeys.mode') === 'normal')
    assert('Context 写入 unikeys.isNormal = true', ctx.store.get('unikeys.isNormal') === true)

    // 在 Normal 模式下按 i 切换到 Insert
    const hitI = await modeMgr.handleKey('i')
    assert('Normal 模式下按 i 被成功消费并切换', hitI === true && modeMgr.currentMode === 'insert')
    assert('Context 写入 unikeys.mode = insert', ctx.store.get('unikeys.mode') === 'insert')

    // Insert 模式下按普通键不拦截（透传文本输入）
    const hitAInInsert = await modeMgr.handleKey('a')
    assert('Insert 模式下普通字符不拦截 (透传原生输入)', hitAInInsert === false)

    // Insert 模式下按 Escape 回到 Normal
    const hitEsc = await modeMgr.handleKey('Escape')
    assert('Insert 模式下按 Escape 成功返回 Normal 模式', hitEsc === true && modeMgr.currentMode === 'normal')

    // Normal 模式下 h/j/k/l 光标导航
    runner.calls.length = 0
    await modeMgr.handleKey('h')
    await modeMgr.handleKey('j')
    await modeMgr.handleKey('k')
    await modeMgr.handleKey('l')
    const executedNormalCmds = runner.calls.map(c => c.command)
    assert('Normal 模式下 h/j/k/l 映射到光标移动命令',
        executedNormalCmds.join(',') === 'cursorLeft,cursorDown,cursorUp,cursorRight',
        `executed=${executedNormalCmds.join(',')}`)

    // ---------- [6] 侧边栏聚焦态 (W3=2) 大纲目录导航 ----------
    console.log('\n[6] 侧边栏目录树聚焦态 (W3=2) 导航按键映射验证')
    tracker.applyVector({ W3: 2 }, 'W3')
    assert('当前聚焦视窗为 W3', tracker.currentFocusTarget === 'W3')

    runner.calls.length = 0
    await modeMgr.handleKey('j')
    await modeMgr.handleKey('k')
    await modeMgr.handleKey('h')
    await modeMgr.handleKey('l')
    const executedSidebarCmds = runner.calls.map(c => c.command)
    assert('W3=2 时 h/j/k/l 映射为侧边栏大纲导航',
        executedSidebarCmds.join(',') === 'list.focusDown,list.focusUp,list.collapse,list.select',
        `executed=${executedSidebarCmds.join(',')}`)

    // ---------- [7] 导图画布聚焦态 (W7=2) 节点 AST 遍历与编辑 ----------
    console.log('\n[7] 导图画布聚焦态 (W7=2) 节点 AST 遍历与编辑按键验证')
    tracker.applyVector({ W7: 2 }, 'W7')
    assert('当前聚焦视窗为 W7', tracker.currentFocusTarget === 'W7')

    runner.calls.length = 0
    await modeMgr.handleKey('h')
    await modeMgr.handleKey('j')
    await modeMgr.handleKey('k')
    await modeMgr.handleKey('l')
    await modeMgr.handleKey('tab')
    await modeMgr.handleKey('enter')
    await modeMgr.handleKey('space')
    const executedMindmapCmds = runner.calls.map(c => c.command)
    assert('W7=2 时导航与节点增编命令正确派发',
        executedMindmapCmds.join(',') === 'unimap.navLeft,unimap.navDown,unimap.navUp,unimap.navRight,unimap.addChildNode,unimap.addSiblingNode,unimap.editNode',
        `executed=${executedMindmapCmds.join(',')}`)

    // ---------- [8] package.json 声明的按键隔离守卫校验 ----------
    console.log('\n[8] package.json 配置静态语法与条件隔离守卫断言')
    const pkgPath = path.resolve(__dirname, '../unikeys/package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))

    const commands: Array<{ command: string }> = pkg.contributes?.commands ?? []
    const keybindings: Array<{ command: string; key: string; when?: string }> = pkg.contributes?.keybindings ?? []

    const requiredCmds = [
        'unikeys.enterNormalMode',
        'unikeys.enterInsertMode',
        'unikeys.sidebarNavDown',
        'unikeys.sidebarNavUp',
        'unikeys.sidebarNavCollapse',
        'unikeys.sidebarNavExpand',
        'unikeys.mindmapNavLeft',
        'unikeys.mindmapNavRight',
        'unikeys.mindmapAddChild',
        'unikeys.mindmapAddSibling',
        'unikeys.getVectorState',
        'unikeys.setVectorState',
    ]
    for (const cmd of requiredCmds) {
        assert(`package.json 注册命令 ${cmd}`, commands.some(c => c.command === cmd))
    }

    // 检查所有非 leader/cancel 键位均带有终端隔离防护条件
    const terminalGuarded = keybindings.filter(kb =>
        kb.command.startsWith('unikeys.') && kb.command !== 'unikeys.leader' && kb.command !== 'unikeys.cancel'
    )
    const allGuarded = terminalGuarded.every(kb =>
        typeof kb.when === 'string' &&
        kb.when.includes('!terminalFocus') &&
        kb.when.includes('unikeys.w5 != 2')
    )
    assert(`所有核心键位绑定 (${terminalGuarded.length} 个) 均严格带有 !terminalFocus && unikeys.w5 != 2`, allGuarded)

    console.log('\n===============================================================')
    console.log(`自证结果汇报：总计 ${passed + failed} 项断言，通过: ${passed}，失败: ${failed}`)
    console.log('===============================================================')

    if (failed > 0) {
        process.exit(1)
    }
}

void runVerificationSuite()
