/**
 * Unikeys FSM 静态安全分析（跨端共享核心，纯 TS）
 *
 * 内置检查（analyzeMode / analyzeConfig）：
 * - 结构：bad-id / duplicate-state / no-states / unknown-entry-state /
 *   unknown-state / bad-token / duplicate-key
 * - 死状态：unreachable-state（从 entry 状态不可达）+ trap-state（无出边警示）
 * - 环路：状态转移环（SCC，报告为 info——导航环是合法的）；
 *   跨模式 mode.enter 环（SCC>1 警告——Escape 可逃逸，但值得提醒）
 * - 动作：unknown-op / bad-args / unknown-mode（mode.enter 目标不存在）
 * - 入口：entry-conflict（入口键与内置键表首键冲突）/ escape-reserved（Escape
 *   被用户绑定——引擎的兜底逃逸优先，用户绑定不生效）
 *
 * 兜底逃逸（Escape hatch）由引擎保证，不在 schema 层：任何状态下按 Escape
 * → 非 entry 状态回 entry 状态；已在 entry 状态则退出整个模式。
 */

import { PRIMITIVES_BY_OP, validateActionArgs } from './primitives'
import { normalizeModeDef } from './schema'
import type { UnikeysConfig, UnikeysModeDef, BuiltinMode, UnikeysActionStep } from './schema'

export type DiagnosticSeverity = 'error' | 'warning' | 'info'

export interface FsmDiagnostic {
    severity: DiagnosticSeverity
    code: string
    message: string
    /** 相关元素定位（编辑器跳转用） */
    at?: { mode?: string; state?: string; transition?: number; op?: string }
}

export interface AnalyzeContext {
    /** 内置键表各模式的首键集合（入口冲突检测；web 端由 keymap.ts 提供） */
    builtinFirstTokens?: Partial<Record<BuiltinMode, Set<string>>>
    /** 全部已知模式 id（跨模式环检测；缺省取 config 全部） */
    knownModeIds?: string[]
}

// ---------- Tarjan 强连通分量（环路检测） ----------

interface SccGraph {
    nodes: string[]
    edges: Map<string, Set<string>>
}

function tarjanSccs(graph: SccGraph): string[][] {
    const index = new Map<string, number>()
    const low = new Map<string, number>()
    const onStack = new Set<string>()
    const stack: string[] = []
    const sccs: string[][] = []
    let counter = 0

    function strongConnect(v: string): void {
        index.set(v, counter)
        low.set(v, counter)
        counter++
        stack.push(v)
        onStack.add(v)
        for (const w of graph.edges.get(v) ?? []) {
            if (!index.has(w)) {
                strongConnect(w)
                low.set(v, Math.min(low.get(v)!, low.get(w)!))
            } else if (onStack.has(w)) {
                low.set(v, Math.min(low.get(v)!, index.get(w)!))
            }
        }
        if (low.get(v) === index.get(v)) {
            const scc: string[] = []
            let w: string
            do {
                w = stack.pop()!
                onStack.delete(w)
                scc.push(w)
            } while (w !== v)
            sccs.push(scc)
        }
    }

    for (const v of graph.nodes) {
        if (!index.has(v)) strongConnect(v)
    }
    return sccs
}

// ---------- 动作列表检查 ----------

function checkActions(
    steps: UnikeysActionStep[],
    knownModes: Set<string>,
    where: { mode: string; state?: string; transition?: number },
    diagnostics: FsmDiagnostic[],
): void {
    for (const step of steps) {
        const def = PRIMITIVES_BY_OP.get(step.op)
        if (!def) {
            diagnostics.push({
                severity: 'error',
                code: 'unknown-op',
                message: `未知元语 "${step.op}"`,
                at: { ...where, op: step.op },
            })
            continue
        }
        const argError = validateActionArgs(step)
        if (argError) {
            diagnostics.push({
                severity: 'error',
                code: 'bad-args',
                message: argError,
                at: { ...where, op: step.op },
            })
        }
        if (step.op === 'mode.enter') {
            const target = String(step.args?.id ?? '')
            if (!knownModes.has(target)) {
                diagnostics.push({
                    severity: 'error',
                    code: 'unknown-mode',
                    message: `mode.enter 目标模式 "${target}" 不存在`,
                    at: { ...where, op: step.op },
                })
            }
        }
    }
}

// ---------- 单模式分析 ----------

export function analyzeMode(rawMode: UnikeysModeDef, ctx: AnalyzeContext = {}): FsmDiagnostic[] {
    const diagnostics: FsmDiagnostic[] = []
    const mode = normalizeModeDef(rawMode)
    const where = { mode: mode.id }

    // 1) 状态表
    const stateIds = new Set<string>()
    for (const state of mode.states) {
        if (stateIds.has(state.id)) {
            diagnostics.push({ severity: 'error', code: 'duplicate-state', message: `状态 "${state.id}" 重复定义`, at: { ...where, state: state.id } })
        }
        stateIds.add(state.id)
    }

    // 2) entry 状态
    let entryState = mode.entryState ?? mode.states[0]?.id ?? ''
    if (!stateIds.has(entryState)) {
        diagnostics.push({
            severity: 'error',
            code: 'unknown-entry-state',
            message: `entry 状态 "${entryState}" 不在状态表里${mode.entryState ? '' : '（也未声明 entryState）'}`,
            at: where,
        })
        entryState = mode.states[0]?.id ?? ''
    }

    // 3) 转移表
    const seenFromKey = new Map<string, number>()
    const validTransitions: Array<{ from: string; to: string; index: number }> = []
    mode.transitions.forEach((transition, index) => {
        const at = { ...where, state: transition.from, transition: index }
        if (!stateIds.has(transition.from)) {
            diagnostics.push({ severity: 'error', code: 'unknown-state', message: `转移 #${index + 1} 的 from 状态 "${transition.from}" 不存在`, at })
        }
        const target = transition.to ?? transition.from
        if (transition.to !== undefined && !stateIds.has(transition.to)) {
            diagnostics.push({ severity: 'error', code: 'unknown-state', message: `转移 #${index + 1} 的 to 状态 "${transition.to}" 不存在`, at })
        }
        const fromKey = `${transition.from}￠${transition.key}`
        if (seenFromKey.has(fromKey)) {
            diagnostics.push({
                severity: 'error',
                code: 'duplicate-key',
                message: `状态 "${transition.from}" 上键 ${transition.key} 有多条转移（#${seenFromKey.get(fromKey)! + 1} 与 #${index + 1}），运行时取首条`,
                at,
            })
        } else {
            seenFromKey.set(fromKey, index)
        }
        if (transition.key === 'Escape') {
            diagnostics.push({
                severity: 'info',
                code: 'escape-reserved',
                message: `状态 "${transition.from}" 绑定了 Escape：引擎兜底逃逸优先（非 entry 状态先回 entry 状态），该绑定不会生效`,
                at,
            })
        }
        if (stateIds.has(transition.from) && (transition.to === undefined || stateIds.has(transition.to))) {
            validTransitions.push({ from: transition.from, to: target, index })
        }
    })

    // 4) 动作（onEnter/onExit/transitions.do）
    const knownModes = new Set(ctx.knownModeIds ?? [mode.id])
    knownModes.add(mode.id)
    checkActions(mode.onEnter ?? [], knownModes, where, diagnostics)
    checkActions(mode.onExit ?? [], knownModes, where, diagnostics)
    mode.transitions.forEach((transition, index) => {
        if (transition.do) checkActions(transition.do, knownModes, { ...where, state: transition.from, transition: index }, diagnostics)
    })

    // 5) 死状态：从 entry 不可达
    const reachable = new Set<string>()
    const queue = stateIds.has(entryState) ? [entryState] : []
    const adjacency = new Map<string, Set<string>>()
    for (const { from, to } of validTransitions) {
        if (!adjacency.has(from)) adjacency.set(from, new Set())
        adjacency.get(from)!.add(to)
    }
    while (queue.length > 0) {
        const current = queue.pop()!
        if (reachable.has(current)) continue
        reachable.add(current)
        for (const next of adjacency.get(current) ?? []) {
            if (!reachable.has(next)) queue.push(next)
        }
    }
    for (const id of stateIds) {
        if (!reachable.has(id)) {
            diagnostics.push({ severity: 'error', code: 'unreachable-state', message: `死状态 "${id}"：从 entry 状态 "${entryState}" 不可达`, at: { ...where, state: id } })
        }
    }

    // 6) 陷阱状态：无任何出边（只能靠兜底 Escape / 超时离开）
    for (const id of stateIds) {
        if (!adjacency.has(id) || adjacency.get(id)!.size === 0) {
            if (id !== entryState) {
                diagnostics.push({ severity: 'warning', code: 'trap-state', message: `状态 "${id}" 没有任何出边：只能靠 Escape / 超时离开`, at: { ...where, state: id } })
            }
        }
    }

    // 7) 环路：转移图 SCC（size>1 或自环）→ info 报告
    const graph: SccGraph = { nodes: Array.from(stateIds), edges: adjacency }
    for (const scc of tarjanSccs(graph)) {
        const isSelfLoop = scc.length === 1 && (adjacency.get(scc[0])?.has(scc[0]) ?? false)
        if (scc.length > 1 || isSelfLoop) {
            diagnostics.push({
                severity: 'info',
                code: 'cycle',
                message: `检测到状态环：${scc.join(' → ')} → ${scc[0]}（导航环合法；Escape 兜底可逃逸）`,
                at: { ...where, state: scc[0] },
            })
        }
    }

    // 8) 入口绑定
    if (mode.entry) {
        const builtinTokens = ctx.builtinFirstTokens?.[mode.entry.from]
        if (builtinTokens?.has(mode.entry.key)) {
            diagnostics.push({
                severity: 'error',
                code: 'entry-conflict',
                message: `入口键 ${mode.entry.key} 与内置 ${mode.entry.from} 模式键表冲突，入口不生效（请换键）`,
                at: where,
            })
        }
    }

    return diagnostics
}

// ---------- 整份配置分析（含跨模式环） ----------

export function analyzeConfig(rawConfig: UnikeysConfig, ctx: AnalyzeContext = {}): Map<string, FsmDiagnostic[]> {
    const result = new Map<string, FsmDiagnostic[]>()
    const modes = (rawConfig.modes ?? []).map(normalizeModeDef)
    const knownModeIds = ctx.knownModeIds ?? modes.map(m => m.id)

    for (const mode of modes) {
        result.set(mode.id, analyzeMode(mode, { ...ctx, knownModeIds }))
    }

    // 跨模式环：mode.enter 引用建图 → SCC>1 警告
    if (modes.length > 0) {
        const modeById = new Map(modes.map(m => [m.id, m]))
        const edges = new Map<string, Set<string>>()
        const collect = (steps: UnikeysActionStep[] | undefined, from: string): void => {
            for (const step of steps ?? []) {
                if (step.op === 'mode.enter' && typeof step.args?.id === 'string') {
                    if (!edges.has(from)) edges.set(from, new Set())
                    edges.get(from)!.add(step.args.id)
                }
            }
        }
        for (const mode of modes) {
            collect(mode.onEnter, mode.id)
            collect(mode.onExit, mode.id)
            for (const transition of mode.transitions) collect(transition.do, mode.id)
        }
        const sccs = tarjanSccs({ nodes: Array.from(modeById.keys()), edges })
        for (const scc of sccs) {
            if (scc.length > 1) {
                for (const modeId of scc) {
                    result.get(modeId)?.push({
                        severity: 'warning',
                        code: 'mode-cycle',
                        message: `跨模式环：${scc.join(' → ')} → ${scc[0]}（Escape 可逃逸，但请确认这是有意的）`,
                        at: { mode: modeId },
                    })
                }
            }
        }
    }

    return result
}

export function hasErrors(diagnostics: FsmDiagnostic[]): boolean {
    return diagnostics.some(d => d.severity === 'error')
}
