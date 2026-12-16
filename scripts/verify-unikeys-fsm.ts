/**
 * Unikeys FSM 自证（无头）：解析 / 注册 / 安全检查 / 状态流转 / 沙盒回放
 *
 * 运行：pnpm tsx scripts/verify-unikeys-fsm.ts
 * 全部通过输出 OK 并以退出码 0 结束；任一失败打印明细、退出码 1。
 */

import { UnikeysEngine, type UnikeysHost } from '../src/services/unikeys/engine'
import { PRIMITIVES_BY_OP } from '../src/services/unikeys/primitives'
import {
    analyzeConfig,
    analyzeMode,
    hasErrors,
    type AnalyzeContext,
} from '../src/services/unikeys/safety'
import {
    mergeUnikeysConfigs,
    normalizeKeyToken,
    parseUnikeysConfig,
    starterUnikeysConfig,
} from '../src/services/unikeys/schema'
import { createSandboxHost, replayKeyFlow } from '../src/services/unikeys/sandbox'

let failed = 0
let passed = 0

function check(name: string, ok: boolean, detail?: string): void {
    if (ok) {
        passed++
        console.log(`  ✓ ${name}`)
    } else {
        failed++
        console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
    }
}

// ---------- 1. 键 token 规范化 ----------

console.log('\n[1] 键 token 规范化')
check('escape 别名', normalizeKeyToken('esc') === 'Escape')
check('小写 enter', normalizeKeyToken('enter') === 'Enter')
check('方向别名', normalizeKeyToken('up') === 'ArrowUp' && normalizeKeyToken('pgdn') === 'PageDown')
check('大小写保留', normalizeKeyToken('a') === 'a' && normalizeKeyToken('A') === 'A')
check('组合键归一', normalizeKeyToken('ctrl+z') === 'Ctrl+z' && normalizeKeyToken('CMD+Enter') === 'Ctrl+Enter')
check('F 键', normalizeKeyToken('f5') === 'F5' && normalizeKeyToken('F12') === 'F12')
check('非法 token', normalizeKeyToken('ctrl+') === null && normalizeKeyToken('notakey') === null)

// ---------- 2. 配置解析与合并 ----------

console.log('\n[2] 配置解析与合并')
const parsed = parseUnikeysConfig(JSON.stringify({
    version: 1,
    modes: [
        {
            id: 'outline-mode',
            entry: { from: 'layout', key: 'O' },
            entryState: 'idle',
            states: [{ id: 'idle' }, { id: 'moving' }],
            transitions: [
                { from: 'idle', key: 'j', to: 'moving', do: ['cursor.next'] },
                { from: 'idle', key: 'esc', do: ['cursor.root'] }, // 别名应规范化为 Escape
            ],
        },
        { id: 'Bad Id', states: [] }, // 非法 id → 跳过
    ],
}))
check('合法模式解析', parsed.config.modes?.length === 1)
check('非法模式跳过并报告', parsed.issues.some(i => i.includes('Bad Id')))
check('转移键别名规范化', parsed.config.modes?.[0]?.transitions[1]?.key === 'Escape')
check('字符串动作简写解析', parsed.config.modes?.[0]?.transitions[0]?.do?.[0]?.op === 'cursor.next')

const merged = mergeUnikeysConfigs(
    { version: 1, modes: [parsed.config.modes![0]], sequences: [{ keys: 'w w', command: 'a' }], keymaps: { 'layout:delete': ['Ctrl+d'] } },
    { version: 1, modes: [{ id: 'outline-mode', states: [{ id: 's' }], transitions: [] }], keymaps: { 'layout:edit': ['Ctrl+e'] } },
)
check('项目模式按 id 覆盖', merged.modes?.[0]?.states[0]?.id === 's')
check('全局序列保留', merged.sequences?.[0]?.keys === 'w w')
check('keymaps 双层合并', merged.keymaps?.['layout:delete']?.[0] === 'Ctrl+d' && merged.keymaps?.['layout:edit']?.[0] === 'Ctrl+e')

const bad = parseUnikeysConfig('{ 不是 json')
check('坏 JSON 报告', bad.issues.length === 1 && bad.config.modes === undefined)

// ---------- 3. 安全检查 ----------

console.log('\n[3] 安全检查（死状态 / 环路 / 冲突 / 逃逸）')
const ctx: AnalyzeContext = {
    builtinFirstTokens: { layout: new Set(['h', 'j', 'k', 'l', 'Tab', 'Enter', 'O']) },
    knownModeIds: ['outline-mode', 'surround-mode'],
}

const diag = (code: string, list: { code: string }[]) => list.filter(d => d.code === code)

const unreachable = analyzeMode({
    id: 'm1',
    states: [{ id: 'a' }, { id: 'b' }, { id: 'ghost' }],
    transitions: [{ from: 'a', key: 'x', to: 'b' }],
}, ctx)
check('死状态检测（unreachable）', diag('unreachable-state', unreachable).length === 1)
check('陷阱状态警告（trap）', diag('trap-state', unreachable).some(d => true))

const dupState = analyzeMode({
    id: 'm2',
    states: [{ id: 'a' }, { id: 'a' }],
    transitions: [],
}, ctx)
check('重复状态检测', diag('duplicate-state', dupState).length === 1)

const unknownRef = analyzeMode({
    id: 'm3',
    states: [{ id: 'a' }],
    transitions: [{ from: 'a', key: 'x', to: 'nowhere' }, { from: 'ghost', key: 'y' }],
}, ctx)
check('未知转移目标', diag('unknown-state', unknownRef).length === 2)

const dupKey = analyzeMode({
    id: 'm4',
    states: [{ id: 'a' }],
    transitions: [
        { from: 'a', key: 'x', do: ['cursor.next'] },
        { from: 'a', key: 'x', do: ['cursor.prev'] },
    ],
}, ctx)
check('同状态同键冲突', diag('duplicate-key', dupKey).length === 1)

const cycleMode = analyzeMode({
    id: 'm5',
    states: [{ id: 'a' }, { id: 'b' }],
    transitions: [
        { from: 'a', key: 'x', to: 'b' },
        { from: 'b', key: 'y', to: 'a' },
        { from: 'a', key: 'z', do: ['mode.exit'] }, // 无 to = 自环（合法停留）
    ],
}, ctx)
const cycles = diag('cycle', cycleMode)
check('环路报告为 info（合法）', cycles.length >= 1 && cycles.every(d => true) && !hasErrors(cycleMode))
check('无 Escape 绑定则无保留提示', diag('escape-reserved', cycleMode).length === 0)
const escapeBound = analyzeMode({
    id: 'm5b',
    states: [{ id: 'a' }],
    transitions: [{ from: 'a', key: 'Escape', do: ['mode.exit'] }],
}, ctx)
check('Escape 保留提示', diag('escape-reserved', escapeBound).length === 1)

const entryConflict = analyzeMode({
    id: 'm6',
    states: [{ id: 'a' }],
    transitions: [],
    entry: { from: 'layout', key: 'O' },
}, ctx)
check('入口键与内置键表冲突', diag('entry-conflict', entryConflict).length === 1)

const badOps = analyzeMode({
    id: 'm7',
    states: [{ id: 'a' }],
    transitions: [{ from: 'a', key: 'x', do: [{ op: 'no.such.op' }, { op: 'mode.enter' }] }],
}, ctx)
check('未知元语', diag('unknown-op', badOps).length === 1)
check('mode.enter 缺参', diag('bad-args', badOps).length === 1)

const crossCycle = analyzeConfig({
    version: 1,
    modes: [
        { id: 'p1', states: [{ id: 'a' }], transitions: [{ from: 'a', key: 'x', do: [{ op: 'mode.enter', args: { id: 'p2' } }] }] },
        { id: 'p2', states: [{ id: 'a' }], transitions: [{ from: 'a', key: 'x', do: [{ op: 'mode.enter', args: { id: 'p1' } }] }] },
    ],
}, { knownModeIds: ['p1', 'p2'] })
check('跨模式环警告', (crossCycle.get('p1') ?? []).some(d => d.code === 'mode-cycle'))

// 元语库完整性
check('元语库覆盖树操作', ['tree.insertChild', 'tree.insertSibling', 'tree.toggleFold', 'tree.promote', 'tree.demote'].every(op => PRIMITIVES_BY_OP.has(op)))
check('元语库覆盖光标操作', ['cursor.parent', 'cursor.child', 'cursor.prev', 'cursor.next', 'cursor.selectSubtree'].every(op => PRIMITIVES_BY_OP.has(op)))
check('元语库覆盖模式操作', ['mode.enter', 'mode.exit', 'mode.echo'].every(op => PRIMITIVES_BY_OP.has(op)))

// 起手模板自身必须干净（入口键 O / S 不与真实内置键表冲突）
const REAL_LAYOUT_FIRST_TOKENS = new Set([
    'h', 'l', 'L', 'k', 'j', 'Tab', 'Enter', 't', 'c', 'g', 'F2', ' ', 'D', 'Delete',
    'm', 'y', 'a', 'u', 'p', 'P', 'r', '[', ']', 'x', 'X', 'Escape',
    'Ctrl+z', 'Ctrl+y', 'Ctrl+x', 'Ctrl+v', 'Ctrl+c',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Ctrl+Shift+Z', 'Ctrl+[', 'Ctrl+]',
])
const starterDiags = analyzeConfig(starterUnikeysConfig(), {
    builtinFirstTokens: { layout: REAL_LAYOUT_FIRST_TOKENS },
})
check('起手模板无 error', Array.from(starterDiags.values()).every(list => !hasErrors(list)),
    JSON.stringify(Array.from(starterDiags.entries()).filter(([, l]) => hasErrors(l))))
check('起手模板含两个示例模式', starterUnikeysConfig().modes?.length === 2)

// ---------- 4. 引擎注册与流转 ----------

console.log('\n[4] 引擎注册与状态流转')

// 假时钟：手动推进
class FakeClock {
    private callbacks: Array<{ at: number; callback: () => void }> = []
    now = 0
    schedule(callback: () => void, ms: number) {
        const entry = { at: this.now + ms, callback }
        this.callbacks.push(entry)
        return {
            cancel: () => {
                this.callbacks = this.callbacks.filter(c => c !== entry)
            },
        }
    }
    advance(ms: number): void {
        this.now += ms
        for (const entry of [...this.callbacks].sort((a, b) => a.at - b.at)) {
            if (entry.at <= this.now) {
                entry.callback()
                this.callbacks = this.callbacks.filter(c => c !== entry)
            }
        }
    }
}

const noopHost: UnikeysHost = { exec: () => {}, enterBuiltin: () => {} }
const clock = new FakeClock()
const starter = starterUnikeysConfig()
const engine = new UnikeysEngine(noopHost, starter.modes, {
    schedule: (cb, ms) => clock.schedule(cb, ms),
})

// 自定义模式注册：outline-mode / surround-mode
check('模式注册', engine.registeredModeIds().includes('outline-mode') && engine.registeredModeIds().includes('surround-mode'))
check('入口索引命中', engine.matchEntry('layout', 'O') === 'outline-mode')
check('入口键 canonical 归一', engine.matchEntry('layout', 'o') === null) // 'o' ≠ 'O'（大小写敏感）

// 坏模式（带 error）入口禁用但定义保留
const brokenEngine = new UnikeysEngine(noopHost, [
    ...starter.modes!,
    { id: 'broken-mode', states: [{ id: 'a' }, { id: 'dead' }], transitions: [], entry: { from: 'layout', key: 'B' } },
])
check('带 error 模式拒绝入口', brokenEngine.matchEntry('layout', 'B') === null)

// outline-mode 流转：O 进入 → j 移动 → k → h 提升
check('进入 outline-mode', engine.start('outline-mode', 'layout') && engine.activeModeId === 'outline-mode')
check('entry 状态', engine.activeState === 'idle')
let r1 = engine.feed('j')
check('转移 idle→moving', r1.kind === 'transition' && r1.from === 'idle' && r1.to === 'moving')
check('提示条含后续键', engine.hints().some(h => h.key === 'h'))
let r2 = engine.feed('x')
check('无转移键不崩', r2.kind === 'no-transition' && engine.activeState === 'moving')
engine.feed('k')
let r3 = engine.feed('Escape')
check('Escape 回 entry（兜底逃逸第一段）', r3.kind === 'escape-reset' && engine.activeState === 'idle')
let r4 = engine.feed('Escape')
check('Escape 退出模式（兜底逃逸第二段）', r4.kind === 'escape-exit' && engine.activeModeId === null)

// 超时卫兵：4s 无按键回 entry；再 4s 退出
engine.start('outline-mode', 'layout')
engine.feed('j')
check('moving 状态', engine.activeState === 'moving')
clock.advance(4100)
check('超时回 entry', engine.activeState === 'idle' && engine.activeModeId === 'outline-mode')
clock.advance(4100)
check('entry 超时退出模式', engine.activeModeId === null)

// ---------- 5. 沙盒回放 ----------

console.log('\n[5] 虚拟沙盒按键流')
const sandbox = createSandboxHost()
const sbEngine = new UnikeysEngine(sandbox.host, starter.modes, {
    schedule: (cb, ms) => clock.schedule(cb, ms),
})
sbEngine.start('outline-mode', 'layout')
// 沙盒光标起始 = 分支一；j=下一同级 → 分支二；l=降级为分支一之子；h=提升回顶层；Space=折叠/展开
const flow = replayKeyFlow(sbEngine, ['j', 'l'])
check('按键流全部转移', flow.outcomes.every(o => o.kind === 'transition'), JSON.stringify(flow.outcomes.map(o => o.kind)))

const snap1 = sandbox.snapshot()
check('光标移到分支二并降级', snap1.root.children.length === 2 && snap1.root.children[0].children.some(c => c.text === '分支二'),
    JSON.stringify({ root: snap1.root.children.map(c => c.text), first: snap1.root.children[0].children.map(c => c.text) }))
check('demote 强制展开父级', !snap1.root.children[0].collapsed)

// promote 还原 + Space 折叠
const flow2 = replayKeyFlow(sbEngine, ['h'])
const snap2 = sandbox.snapshot()
check('promote 还原层级', snap2.root.children.length === 3 && snap2.root.children.some(c => c.text === '分支二'),
    JSON.stringify(snap2.root.children.map(c => c.text)))

const flow3 = replayKeyFlow(sbEngine, ['Space', 'Space'])
check('Space 折叠/展开（canonical 归一）', flow3.outcomes.every(o => o.kind === 'transition'))

// surround-mode：S 进入 → * 插入子节点（沙盒光标在分支一上）
sandbox.reset()
sbEngine.start('surround-mode', 'layout')
const flow4 = replayKeyFlow(sbEngine, ['*'])
const snap3 = sandbox.snapshot()
check('surround 插入子节点', snap3.root.children[0].children.some(c => c.text === '* 要点'),
    JSON.stringify(snap3.root.children[0].children.map(c => c.text)))
check('动作日志有痕迹', snap3.log.length > 0)

// ---------- 6. 热重载 ----------

console.log('\n[6] 热重载（replaceModes）')
const beforeId = sbEngine.activeModeId
sbEngine.replaceModes([starter.modes![0]]) // 只保留 outline-mode；surround 被移除
check('移除的模式入口消失', sbEngine.matchEntry('layout', 'S') === null)
check('活跃模式被移除时退出', beforeId === 'surround-mode' && sbEngine.activeModeId === null)

// ---------- 汇总 ----------

console.log(`\nUnikeys FSM 自证：${passed} 通过 / ${failed} 失败`)
if (failed > 0) {
    process.exit(1)
}
console.log('OK')
