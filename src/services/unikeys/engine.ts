/**
 * Unikeys 自定义模式引擎（跨端共享核心，纯 TS）
 *
 * 职责：
 * - 注册/热替换用户声明模式（analyzeConfig 结果随附，坏模式拒绝注册）
 * - 入口索引：内置模式（observe/layout）下按入口键进入自定义模式
 * - 单活跃模式按键流转：转移、动作派发、状态迁移
 * - 兜底逃逸（Escape hatch）：Escape 在非 entry 状态 → 回 entry 状态；
 *   在 entry 状态 → 退出模式。该行为先于用户转移，永不失效。
 * - 超时卫兵（timeout guard）：timeoutMs 内无按键 → 回 entry 状态；
 *   已在 entry 状态 → 退出模式。缺省 2000ms。
 *
 * 宿主通过 UnikeysHost 适配：tree/cursor/edit/cmd 元语走 host.exec，
 * 模式回落（mode.exit）通过 host.enterBuiltin 通知。
 */

import { ENGINE_HANDLED_OPS } from './primitives'
import { analyzeConfig, hasErrors, type FsmDiagnostic } from './safety'
import type { UnikeysActionStep, UnikeysModeDef, BuiltinMode } from './schema'
import { normalizeKeyToken, normalizeModeDef } from './schema'

export interface UnikeysHost {
    /** 执行非模式类元语（tree.* / cursor.* / edit.* / cmd.* / mode.echo） */
    exec(step: UnikeysActionStep): void
    /** mode.exit / 引擎退出后的回落（宿主恢复内置模式语义） */
    enterBuiltin(mode: BuiltinMode): void
}

export type FeedOutcome =
    | { kind: 'inactive' }
    | { kind: 'no-transition'; state: string; token: string }
    | { kind: 'escape-reset'; from: string; to: string }
    | { kind: 'escape-exit' }
    | { kind: 'timeout-reset'; from: string; to: string }
    | { kind: 'timeout-exit' }
    | { kind: 'transition'; from: string; to: string; actions: UnikeysActionStep[] }

export interface ModeEvent {
    type: 'entered' | 'exited' | 'state-changed'
    mode: string
    state: string
    reason?: string
}

export interface EngineTimer {
    cancel(): void
}

export interface EngineOptions {
    /** 定时器工厂（缺省 setTimeout；沙盒/测试可注入假时钟） */
    schedule?(callback: () => void, ms: number): EngineTimer
    /** 模式生命周期事件订阅（UI 状态栏 / 沙盒回显） */
    onEvent?(event: ModeEvent): void
    /** 入口冲突检测用的内置键表首键集合 */
    builtinFirstTokens?: Partial<Record<BuiltinMode, Set<string>>>
}

const DEFAULT_TIMEOUT_MS = 2000

interface RegisteredMode {
    def: UnikeysModeDef
    entryState: string
    timeoutMs: number
    /** 转移索引：from state → key → transition */
    table: Map<string, Map<string, UnikeysModeDef['transitions'][number]>>
}

export class UnikeysEngine {
    private readonly host: UnikeysHost
    private readonly options: EngineOptions
    private modes = new Map<string, RegisteredMode>()
    /** 入口索引：builtin mode → key → 模式 id（entry-conflict 的入口被剔除） */
    private entries = new Map<BuiltinMode, Map<string, string>>()
    private activeId: string | null = null
    private currentState = ''
    /** 进入当前模式前所在的内置模式（mode.exit 的回落目标） */
    private fallback: BuiltinMode = 'layout'
    private timer: EngineTimer | null = null
    /** analyzeConfig 输出（供 UI / selftest 读取） */
    diagnostics = new Map<string, FsmDiagnostic[]>()
    /** 出现 error 的模式 id 集合（这些模式的入口被禁用） */
    private broken = new Set<string>()

    constructor(host: UnikeysHost, modes: UnikeysModeDef[] = [], options: EngineOptions = {}) {
        this.host = host
        this.options = options
        this.replaceModes(modes)
    }

    private scheduleTimer(callback: () => void, ms: number): EngineTimer {
        if (this.options.schedule) return this.options.schedule(callback, ms)
        const handle = setTimeout(callback, ms)
        return { cancel: () => clearTimeout(handle) }
    }

    private cancelTimer(): void {
        if (this.timer) {
            this.timer.cancel()
            this.timer = null
        }
    }

    // ---------- 注册与热重载 ----------

    /** 全量替换模式表（配置热重载）；活跃模式若仍存在则原位保留，否则退出 */
    replaceModes(rawModes: UnikeysModeDef[]): void {
        const modes = rawModes.map(normalizeModeDef)
        const next = new Map<string, RegisteredMode>()
        for (const def of modes) {
            const entryState = def.entryState && def.states.some(s => s.id === def.entryState)
                ? def.entryState
                : def.states[0].id
            const table = new Map<string, Map<string, UnikeysModeDef['transitions'][number]>>()
            for (const transition of def.transitions) {
                if (!table.has(transition.from)) table.set(transition.from, new Map())
                const perKey = table.get(transition.from)!
                if (!perKey.has(transition.key)) perKey.set(transition.key, transition) // duplicate-key 取首条
            }
            next.set(def.id, {
                def,
                entryState,
                timeoutMs: def.timeoutMs ?? DEFAULT_TIMEOUT_MS,
                table,
            })
        }

        this.diagnostics = analyzeConfig({ version: 1, modes }, { builtinFirstTokens: this.options.builtinFirstTokens })
        this.broken = new Set(
            Array.from(this.diagnostics.entries())
                .filter(([, diags]) => hasErrors(diags))
                .map(([id]) => id),
        )

        // 入口索引：同名模式被覆盖时以最新为准；带 error 的模式入口禁用
        this.entries = new Map()
        for (const def of modes) {
            if (!def.entry || this.broken.has(def.id)) continue
            if (!this.entries.has(def.entry.from)) this.entries.set(def.entry.from, new Map())
            this.entries.get(def.entry.from)!.set(def.entry.key, def.id)
        }

        this.modes = next
        if (this.activeId && !next.has(this.activeId)) {
            this.exit('replaced')
        }
        // 活跃模式的转移表已换代：若当前状态消失则回到 entry 状态
        if (this.activeId) {
            const mode = next.get(this.activeId)!
            if (!mode.def.states.some(s => s.id === this.currentState)) {
                this.currentState = mode.entryState
                this.options.onEvent?.({ type: 'state-changed', mode: this.activeId, state: this.currentState })
            }
        }
    }

    // ---------- 查询 ----------

    get activeModeId(): string | null {
        return this.activeId
    }

    get activeState(): string | null {
        return this.activeId ? this.currentState : null
    }

    getState(): { activeId: string | null; currentState: string; fallback: BuiltinMode } {
        return { activeId: this.activeId, currentState: this.currentState, fallback: this.fallback }
    }

    setState(state: { activeId: string | null; currentState: string; fallback: BuiltinMode }): void {
        this.cancelTimer()
        this.activeId = state.activeId
        this.currentState = state.currentState
        this.fallback = state.fallback
        if (this.activeId) this.armTimer()
    }

    registeredModeIds(): string[] {
        return Array.from(this.modes.keys())
    }

    /** 内置模式下按入口键命中自定义模式（含 canonical 归一） */
    matchEntry(builtin: BuiltinMode, token: string): string | null {
        const normalized = normalizeKeyToken(token)
        if (!normalized) return null
        return this.entries.get(builtin)?.get(normalized) ?? null
    }

    /** 活跃模式当前状态下可用的按键提示 */
    hints(): Array<{ key: string; label: string }> {
        if (!this.activeId) return []
        const mode = this.modes.get(this.activeId)!
        const perKey = mode.table.get(this.currentState)
        const out: Array<{ key: string; label: string }> = []
        for (const [key, transition] of perKey ?? []) {
            const label = transition.do && transition.do.length > 0
                ? transition.do.map(step => step.op).join(' + ')
                : (transition.to && transition.to !== transition.from ? `→ ${transition.to}` : mode.def.label ?? mode.def.id)
            out.push({ key, label })
        }
        return out
    }

    /** 模式进入前的内置模式（UI 回落显示） */
    get fallbackMode(): BuiltinMode {
        return this.fallback
    }

    // ---------- 模式生命周期 ----------

    start(modeId: string, from: BuiltinMode = 'layout'): boolean {
        const mode = this.modes.get(modeId)
        if (!mode || this.broken.has(modeId)) return false
        if (this.activeId) this.exitInternal('replaced')
        this.activeId = modeId
        this.currentState = mode.entryState
        this.fallback = from
        this.execSteps(mode.def.onEnter ?? [])
        this.emit({ type: 'entered', mode: modeId, state: this.currentState })
        this.armTimer()
        return true
    }

    /** 退出活跃模式（宿主触发：焦点丢失 / 配置重载 / 显式调用） */
    exit(reason = 'action'): void {
        this.exitInternal(reason)
    }

    private exitInternal(reason: string): void {
        if (!this.activeId) return
        const mode = this.modes.get(this.activeId)
        this.cancelTimer()
        if (mode) this.execSteps(mode.def.onExit ?? [])
        const exitedMode = this.activeId
        this.activeId = null
        this.currentState = ''
        this.host.enterBuiltin(this.fallback)
        this.emit({ type: 'exited', mode: exitedMode, state: '', reason })
    }

    private emit(event: ModeEvent): void {
        this.options.onEvent?.(event)
    }

    private armTimer(): void {
        this.cancelTimer()
        if (!this.activeId) return
        const mode = this.modes.get(this.activeId)!
        if (mode.timeoutMs <= 0) return
        this.timer = this.scheduleTimer(() => {
            if (!this.activeId) return
            const current = this.modes.get(this.activeId)!
            if (this.currentState !== current.entryState) {
                this.currentState = current.entryState
                this.emit({ type: 'state-changed', mode: this.activeId, state: this.currentState, reason: 'timeout-reset' })
                this.armTimer()
            } else {
                this.exitInternal('timeout')
            }
        }, mode.timeoutMs)
    }

    // ---------- 按键流转 ----------

    /** 喂入一个键 token；无活跃模式或键不属任何转移时按结果种类返回 */
    feed(rawToken: string): FeedOutcome {
        if (!this.activeId) return { kind: 'inactive' }
        const token = normalizeKeyToken(rawToken)
        if (!token) return { kind: 'no-transition', state: this.currentState, token: rawToken }

        // 兜底逃逸：先于用户转移（见 safety.ts escape-reserved）
        if (token === 'Escape') {
            const mode = this.modes.get(this.activeId)!
            if (this.currentState !== mode.entryState) {
                const from = this.currentState
                this.currentState = mode.entryState
                this.emit({ type: 'state-changed', mode: this.activeId, state: this.currentState, reason: 'escape-reset' })
                this.armTimer()
                return { kind: 'escape-reset', from, to: this.currentState }
            }
            this.exitInternal('escape')
            return { kind: 'escape-exit' }
        }

        const mode = this.modes.get(this.activeId)!
        const transition = mode.table.get(this.currentState)?.get(token)
        if (!transition) {
            return { kind: 'no-transition', state: this.currentState, token }
        }

        const from = this.currentState
        const actions = [...(transition.do ?? [])]
        const beforeExec = this.activeId
        this.execSteps(actions)

        // mode.exit / mode.enter 已在 execSteps 内生效；仅当仍是同一模式才迁移状态
        const target = transition.to ?? from
        if (this.activeId && this.activeId === beforeExec) {
            const stillIn = this.modes.get(this.activeId)!
            this.currentState = stillIn.def.states.some(s => s.id === target) ? target : stillIn.entryState
            this.emit({ type: 'state-changed', mode: this.activeId, state: this.currentState })
            this.armTimer()
        }
        return { kind: 'transition', from, to: target, actions }
    }

    /** 执行动作列表：模式元语（mode.enter/exit/echo）引擎处理，其余派发宿主 */
    private execSteps(steps: UnikeysActionStep[]): void {
        for (const step of steps) {
            if (step.op === 'mode.enter') {
                const target = String(step.args?.id ?? '')
                if (this.modes.has(target)) {
                    this.start(target, this.activeId ? this.fallback : 'layout')
                }
                continue
            }
            if (step.op === 'mode.exit') {
                this.exitInternal('action')
                continue
            }
            if (step.op === 'mode.echo') {
                this.host.exec(step)
                continue
            }
            if (ENGINE_HANDLED_OPS.has(step.op)) continue
            this.host.exec(step)
        }
    }
}
