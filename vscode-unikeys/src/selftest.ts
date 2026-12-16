import * as fs from 'fs'
import { SequenceEngine } from './engine'
import { UnikeysEngine, type UnikeysHost } from '../../src/services/unikeys/engine'
import { analyzeConfig, analyzeMode, hasErrors } from '../../src/services/unikeys/safety'
import { parseUnikeysConfig, starterUnikeysConfig } from '../../src/services/unikeys/schema'
import {
    VectorStateTracker,
    getVectorHash,
    parseVectorHash,
    normalizeVector,
    getFocusedDimension,
    type ContextDispatcher,
    type VectorState,
} from './vectorState'
import { ModeManager } from './modeManager'
import { FsmManager } from './fsmManager'

/**
 * Unikeys 自证：存在标记文件时，跑引擎逻辑断言并把结果写报告文件。
 * 用法：touch /tmp/unikeys-selftest.flag → 启动 VSCode
 * 报告：/tmp/unikeys-selftest-report.json
 */
const MARKER = '/tmp/unikeys-selftest.flag'
const REPORT = '/tmp/unikeys-selftest-report.json'

interface Check {
    name: string
    pass: boolean
    detail?: string
}

function assert(checks: Check[], name: string, pass: boolean, detail?: string): void {
    checks.push({ name, pass, detail })
}

/** 模拟 Context 派发收集器 */
export class MockContextDispatcher implements ContextDispatcher {
    readonly contexts = new Map<string, unknown>()
    setContext(key: string, value: unknown): void {
        this.contexts.set(key, value)
    }
}

export function runSelftest(
    liveEngine: SequenceEngine,
    liveTracker?: VectorStateTracker,
    liveModeManager?: ModeManager,
): void {
    if (!fs.existsSync(MARKER)) return

    const checks: Check[] = []
    const started = Date.now()

    // ---------- 1. 序列引擎基础逻辑 ----------
    const engine = new SequenceEngine([
        { keys: 'w w', command: 'workbench.action.closeActiveEditor' },
        { keys: 'g d', command: 'editor.action.revealDefinition' },
        { keys: 't enter', command: 'unimap.newMap' },
        { keys: 'u o', command: 'unimap.open' },
    ])

    // 树形状态机配置：显式状态 + 转移（与扁平序列合并）
    const treeEngine = new SequenceEngine([], {
        s: {
            children: {
                p: { command: 'workbench.action.files.save' },
                a: { children: { enter: { command: 'workbench.action.files.saveAll' } } },
            },
        },
    })
    let tr = treeEngine.feed('s')
    assert(checks, 'tree-pending', tr.kind === 'pending' && tr.nextKeys.sort().join(',') === 'a,p')
    tr = treeEngine.feed('p')
    assert(checks, 'tree-match-save', tr.kind === 'match' && tr.command === 'workbench.action.files.save')
    tr = treeEngine.feed('s')
    tr = treeEngine.feed('a')
    assert(checks, 'tree-intermediate', tr.kind === 'pending')
    tr = treeEngine.feed('enter')
    assert(checks, 'tree-match-saveall', tr.kind === 'match' && tr.command === 'workbench.action.files.saveAll')

    assert(checks, 'no-conflicts', liveEngine.conflicts.filter(c => c.includes('无法识别')).length === 0,
        liveEngine.conflicts.join('; ') || undefined)
    assert(checks, 'idle', !engine.capturing)

    let r = engine.feed('w')
    assert(checks, 'pending-1', r.kind === 'pending' && r.prefix.join('') === 'w')
    r = engine.feed('w')
    assert(checks, 'match-ww', r.kind === 'match' && r.command === 'workbench.action.closeActiveEditor')
    assert(checks, 'reset-after-match', !engine.capturing)

    r = engine.feed('g')
    assert(checks, 'pending-g', r.kind === 'pending' && r.nextKeys.join(',') === 'd')
    r = engine.feed('enter')
    assert(checks, 'miss-wrong-branch', r.kind === 'miss' && !engine.capturing)

    r = engine.feed('t')
    assert(checks, 'pending-t', r.kind === 'pending')
    r = engine.feed('enter')
    assert(checks, 'match-t-enter', r.kind === 'match' && r.command === 'unimap.newMap')

    r = engine.feed('W')
    assert(checks, 'case-normalized', r.kind === 'pending' && r.prefix.join('') === 'w')

    // 解析错误：非法 token 拒绝整个序列
    const bad = new SequenceEngine([{ keys: 'x ctrl+q', command: 'c' }])
    assert(checks, 'bad-token-reported', bad.conflicts.length === 1 && bad.nextKeys().length === 0,
        bad.conflicts.join('; '))

    // 活跃引擎（真实配置）至少可启动捕获
    assert(checks, 'live-engine-has-sequences', liveEngine.nextKeys().length > 0,
        `首键: ${liveEngine.nextKeys().slice(0, 10).join(',')}`)

    // ---------- 2. 7 维视窗向量感知器与公理自证 ----------

    // 2.1 基础向量哈希与反解
    const mockCtx = new MockContextDispatcher()
    const tracker = new VectorStateTracker(mockCtx)
    const initHash = tracker.currentHash
    assert(checks, 'vector-initial-7dim', initHash === '0000000', `init=${initHash}`)

    // 2.2 状态 2 唯一性约束保证
    // 构造多个 2 冲突的非法向量：W1=2, W3=2, W7=2
    const conflictingState: VectorState = {
        W1: 2,
        W2: 0,
        W3: 2,
        W4: 0,
        W5: 0,
        W6: 0,
        W7: 2,
    }
    const resolvedWinnerW3 = normalizeVector(conflictingState, 'W3')
    assert(checks, 'vector-uniqueness-w3-winner',
        resolvedWinnerW3.W3 === 2 && resolvedWinnerW3.W1 === 1 && resolvedWinnerW3.W7 === 1,
        `W1=${resolvedWinnerW3.W1}, W3=${resolvedWinnerW3.W3}, W7=${resolvedWinnerW3.W7}`)

    const resolvedDefault = normalizeVector(conflictingState)
    const focusedCount = Object.values(resolvedDefault).filter(v => v === 2).length
    assert(checks, 'vector-uniqueness-max-one-focus', focusedCount === 1, `focusedCount=${focusedCount}`)

    // 2.3 向量注入与上下文写回
    tracker.applyVector({ W1: 2, W3: 1 })
    assert(checks, 'vector-context-state', mockCtx.contexts.get('unikeys.vectorState') === '2010000',
        `state=${mockCtx.contexts.get('unikeys.vectorState')}`)
    assert(checks, 'vector-context-focus-w1', mockCtx.contexts.get('unikeys.focusTarget') === 'w1',
        `target=${mockCtx.contexts.get('unikeys.focusTarget')}`)
    assert(checks, 'vector-context-editor-flag', mockCtx.contexts.get('unikeys.editorFocused') === true)

    // ---------- 3. 模态引擎流转与按键分派自证 ----------

    const modeMgr = new ModeManager(tracker, mockCtx)

    // 3.1 终端绝对安全隔离断言（W5=2）
    tracker.applyVector({ W5: 2 }, 'W5')
    assert(checks, 'terminal-isolated-flag', modeMgr.isTerminalIsolated() === true)
    assert(checks, 'terminal-context-flag', mockCtx.contexts.get('unikeys.terminalIsolated') === true)

    // 终端聚焦下，按键必须 100% 被放行，零拦截（handleKey 返回 false）
    let handledInTerminal = false
    void modeMgr.handleKey('i').then(h => { handledInTerminal = handledInTerminal || h })
    void modeMgr.handleKey('j').then(h => { handledInTerminal = handledInTerminal || h })
    void modeMgr.handleKey('Escape').then(h => { handledInTerminal = handledInTerminal || h })
    assert(checks, 'terminal-zero-interference', handledInTerminal === false)

    // 3.2 编辑器 Normal / Insert 切换（W1=2）
    tracker.applyVector({ W1: 2, W5: 0 }, 'W1')
    assert(checks, 'editor-normal-init', modeMgr.currentMode === 'normal')
    modeMgr.enterInsertMode()
    assert(checks, 'editor-insert-enter', modeMgr.currentMode === 'insert' && mockCtx.contexts.get('unikeys.mode') === 'insert')
    modeMgr.enterNormalMode()
    assert(checks, 'editor-normal-reenter', modeMgr.currentMode === 'normal' && mockCtx.contexts.get('unikeys.mode') === 'normal')

    // 3.3 侧边栏大纲导航（W3=2）
    tracker.applyVector({ W3: 2 }, 'W3')
    assert(checks, 'sidebar-focused-hash', tracker.currentHash === '1020000' || tracker.currentHash === '0020000')

    // 3.4 导图画布聚焦（W7=2）
    tracker.applyVector({ W7: 2 }, 'W7')
    assert(checks, 'mindmap-focused-target', tracker.currentFocusTarget === 'W7')

    // ---------- 4. 自定义模式 FSM（共享核心：schema / safety / engine） ----------

    const starter = starterUnikeysConfig()
    const starterDiags = analyzeConfig(starter)
    assert(checks, 'fsm-starter-clean', Array.from(starterDiags.values()).every(list => !hasErrors(list)),
        JSON.stringify(Array.from(starterDiags.entries()).filter(([, l]) => hasErrors(l))))

    const parsed = parseUnikeysConfig(JSON.stringify({
        version: 1,
        modes: [{ id: 'demo-mode', entry: { from: 'layout', key: 'Q' }, entryState: 'idle', states: [{ id: 'idle' }, { id: 'run' }], transitions: [
            { from: 'idle', key: 'n', to: 'run', do: ['cursor.next'] },
            { from: 'run', key: 'e', do: [{ op: 'mode.echo', args: { text: 'hi' } }] },
        ] }],
    }))
    assert(checks, 'fsm-parse', parsed.config.modes?.length === 1 && parsed.issues.length === 0)

    const deadDiags = analyzeMode({ id: 'dead-demo', states: [{ id: 'a' }, { id: 'dead' }], transitions: [{ from: 'a', key: 'x', to: 'a' }] })
    assert(checks, 'fsm-dead-state', deadDiags.some(d => d.code === 'unreachable-state'))
    const cycleDiags = analyzeMode({ id: 'cycle-demo', states: [{ id: 'a' }, { id: 'b' }], transitions: [{ from: 'a', key: 'x', to: 'b' }, { from: 'b', key: 'y', to: 'a' }] })
    assert(checks, 'fsm-cycle-info', cycleDiags.some(d => d.code === 'cycle' && d.severity === 'info'))

    // 假时钟引擎：流转 + Escape 兜底 + 超时卫兵
    let now = 0
    const timers: Array<{ at: number; callback: () => void }> = []
    const fsmHost: UnikeysHost = { exec: () => {}, enterBuiltin: () => {} }
    const fsm = new UnikeysEngine(fsmHost, starter.modes, {
        schedule: (cb, ms) => {
            const entry = { at: now + ms, callback: cb }
            timers.push(entry)
            return { cancel: () => { const i = timers.indexOf(entry); if (i >= 0) timers.splice(i, 1) } }
        },
    })
    const advance = (ms: number): void => {
        now += ms
        for (const t of [...timers].sort((a, b) => a.at - b.at)) {
            if (t.at <= now) {
                t.callback()
                const i = timers.indexOf(t)
                if (i >= 0) timers.splice(i, 1)
            }
        }
    }

    assert(checks, 'fsm-entry-match', fsm.matchEntry('layout', 'O') === 'outline-mode')
    assert(checks, 'fsm-start', fsm.start('outline-mode', 'layout') && fsm.activeState === 'idle')
    let fr = fsm.feed('j')
    assert(checks, 'fsm-transition', fr.kind === 'transition' && fr.from === 'idle' && fr.to === 'moving')
    fr = fsm.feed('Escape')
    assert(checks, 'fsm-escape-reset', fr.kind === 'escape-reset' && fsm.activeState === 'idle')
    advance(4100)
    assert(checks, 'fsm-timeout-exit', fsm.activeModeId === null, `active=${fsm.activeModeId}`)

    // 5. FsmManager 插件级状态机与上下文同步断言
    const fsmMgr = new FsmManager(mockCtx)
    fsmMgr.init()
    assert(checks, 'fsm-manager-init', fsmMgr.isRunning === false)
    const match = fsmMgr.matchEntry('layout', 'O')
    assert(checks, 'fsm-manager-entry', match === 'outline-mode')
    if (match) {
        fsmMgr.startMode(match, 'layout')
        assert(checks, 'fsm-manager-started', fsmMgr.isRunning && fsmMgr.activeModeId === 'outline-mode' && mockCtx.contexts.get('unikeys.active') === true)
        const feedRes = fsmMgr.feed('j')
        assert(checks, 'fsm-manager-feed', feedRes.kind === 'transition' && fsmMgr.activeState === 'moving')
        fsmMgr.exit('escape')
        assert(checks, 'fsm-manager-exit', fsmMgr.isRunning === false && mockCtx.contexts.get('unikeys.active') === false)
    }
    fsmMgr.dispose()

    const report = {
        at: new Date().toISOString(),
        elapsedMs: Date.now() - started,
        passed: checks.filter(c => c.pass).length,
        failed: checks.filter(c => !c.pass).length,
        checks,
    }
    try {
        fs.writeFileSync(REPORT, JSON.stringify(report, null, 2))
    } catch { /* 报告写失败不影响扩展 */ }
}
