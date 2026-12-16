/**
 * Unikeys 统一配置 Schema（跨端共享核心，纯 TS 无宿主依赖）
 *
 * 配置文件规范（v1）：
 * - 项目级：`<vault>/.unimap/unikeys.json`（Vault 作用域，随项目走）
 * - 全局级：`~/.config/unimap/unikeys.json`（XDG_CONFIG_HOME 优先）
 * - 独立 UI 与 VSCode 插件读写同一组文件；合并语义：全局为底、项目覆盖。
 *
 * 配置内容三类：
 * - modes：用户自定义模式（声明式 FSM：状态 + 按键转移 + 原子元语动作）
 * - sequences：VSCode leader 序列（unikeys 扩展消费）
 * - keymaps：内置动作重绑定（web 端消费）
 *
 * 本模块同时提供键 token 的规范化（两端 token 风格统一为 web 规范：
 * 单字符区分大小写、Enter/Tab/Escape/…、Ctrl+<token>）。
 */

// ---------- 动作 ----------

/**
 * 动作一步：原子元语 + 参数。
 * 文件里的字符串简写（'cursor.parent'）在解析/规范化（normalizeActions）
 * 后都展开为此形状；内存中的定义一律是 canonical 形式。
 */
export interface UnikeysActionStep {
    op: string
    args?: Record<string, unknown>
}

/** 文件格式允许的字符串简写（仅解析入口出现） */
export type UnikeysAction = string | UnikeysActionStep

export function normalizeAction(action: UnikeysAction): UnikeysActionStep {
    if (typeof action === 'string') return { op: action.trim() }
    return { op: String(action.op ?? '').trim(), args: action.args }
}

export function normalizeActions(actions: UnikeysAction[] | undefined): UnikeysActionStep[] {
    if (!Array.isArray(actions)) return []
    return actions.map(normalizeAction).filter(step => step.op.length > 0)
}

// ---------- 模式 ----------

/** 内置模式 id（自定义模式只能从这两种模式进入） */
export type BuiltinMode = 'observe' | 'layout'

/** 模式入口绑定：在哪个内置模式下按什么键进入该模式 */
export interface UnikeysEntryBinding {
    from: BuiltinMode
    key: string
}

export interface UnikeysStateDef {
    id: string
    label?: string
    /** 可视化编辑器布局元数据（仅 FsmStudio 使用，跨端原样保留） */
    x?: number
    y?: number
}

export interface UnikeysTransitionDef {
    /** 源状态 id */
    from: string
    /** 触发键（canonical token） */
    key: string
    /** 目标状态；缺省 = 停留原状态 */
    to?: string
    /** 命中时依次执行的原子元语 */
    do?: UnikeysActionStep[]
}

export interface UnikeysModeDef {
    /** kebab-case，如 'outline-mode' */
    id: string
    label?: string
    entry?: UnikeysEntryBinding
    /** 进入模式后的初始状态；缺省取 states[0] */
    entryState?: string
    /** 超时卫兵：无按键超过该毫秒数 → 回到 entry 状态；已在 entry 状态则退出模式 */
    timeoutMs?: number
    onEnter?: UnikeysActionStep[]
    onExit?: UnikeysActionStep[]
    states: UnikeysStateDef[]
    transitions: UnikeysTransitionDef[]
}

// ---------- 序列（VSCode unikeys 扩展 leader 序列） ----------

export interface UnikeysSequenceBinding {
    keys: string
    command: string
    args?: unknown
    label?: string
}

// ---------- 顶层配置 ----------

export interface UnikeysConfig {
    version: 1
    modes?: UnikeysModeDef[]
    sequences?: UnikeysSequenceBinding[]
    keymaps?: Record<string, string[]>
}

// ---------- 键 token 规范化 ----------

const NAMED_ALIASES: Record<string, string> = {
    escape: 'Escape', esc: 'Escape',
    enter: 'Enter', return: 'Enter', cr: 'Enter',
    tab: 'Tab',
    space: ' ', spacebar: ' ', spc: ' ',
    backspace: 'Backspace', bs: 'Backspace',
    delete: 'Delete', del: 'Delete',
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    home: 'Home', end: 'End',
    pageup: 'PageUp', pgup: 'PageUp', pagedown: 'PageDown', pgdn: 'PageDown',
}

const FUNCTION_KEY = /^f([1-9]|1[0-2])$/i

/**
 * 键 token 规范化：接受 web 风格（Escape / ArrowUp / Ctrl+z）与
 * 小写别名（esc / up / ctrl+z），统一输出 web canonical 形式。
 * 无法识别返回 null。单字符保留大小写（'a' 与 'A' 是不同键）。
 */
export function normalizeKeyToken(raw: string): string | null {
    if (typeof raw !== 'string') return null
    let token = raw.trim()
    if (!token) return null

    let ctrl = false
    const plus = token.indexOf('+')
    if (plus > 0) {
        const modifier = token.slice(0, plus).toLowerCase()
        if (modifier === 'ctrl' || modifier === 'cmd' || modifier === 'meta' || modifier === 'control') {
            ctrl = true
            token = token.slice(plus + 1).trim()
            if (!token) return null
        }
    }

    let base: string | null = null
    if (token.length === 1) {
        base = token
    } else {
        const lower = token.toLowerCase()
        if (NAMED_ALIASES[lower]) {
            base = NAMED_ALIASES[lower]
        } else if (FUNCTION_KEY.test(lower)) {
            base = 'F' + lower.slice(1)
        } else if (/^Arrow(Up|Down|Left|Right)$/.test(token) || /^(Escape|Enter|Tab|Backspace|Delete|Home|End|PageUp|PageDown)$/.test(token)) {
            base = token
        } else if (/^F([1-9]|1[0-2])$/.test(token)) {
            base = token
        }
    }
    if (!base) return null
    return ctrl ? `Ctrl+${base}` : base
}

/** 展示格式化（⌃ 前缀 + 箭头符号） */
export function formatKeyToken(token: string): string {
    return token
        .replace('Ctrl+', '⌃')
        .replace('ArrowLeft', '←')
        .replace('ArrowRight', '→')
        .replace('ArrowUp', '↑')
        .replace('ArrowDown', '↓')
        .replace(' ', 'Space')
}

// ---------- 配置解析（宽松：坏条目跳过并记录 issue） ----------

export interface ParseUnikeysResult {
    config: UnikeysConfig
    issues: string[]
}

function parseMode(raw: unknown, issues: string[]): UnikeysModeDef | null {
    if (typeof raw !== 'object' || raw === null) {
        issues.push('modes[]：条目不是对象，已跳过')
        return null
    }
    const obj = raw as Record<string, unknown>
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    if (!/^[a-z][a-z0-9-]*$/.test(id)) {
        issues.push(`modes[]：id "${String(obj.id ?? '')}" 不合法（需 kebab-case，如 outline-mode），已跳过`)
        return null
    }
    if (id === 'observe' || id === 'layout' || id === 'editing') {
        issues.push(`modes[]：id "${id}" 与内置模式冲突，已跳过`)
        return null
    }

    const states: UnikeysStateDef[] = []
    if (Array.isArray(obj.states)) {
        for (const s of obj.states) {
            if (typeof s !== 'object' || s === null) continue
            const so = s as Record<string, unknown>
            const sid = typeof so.id === 'string' ? so.id.trim() : ''
            if (!sid) continue
            states.push({
                id: sid,
                label: typeof so.label === 'string' ? so.label : undefined,
                x: typeof so.x === 'number' ? so.x : undefined,
                y: typeof so.y === 'number' ? so.y : undefined,
            })
        }
    }
    if (states.length === 0) {
        issues.push(`模式 "${id}"：没有任何有效状态，已跳过`)
        return null
    }

    const transitions: UnikeysTransitionDef[] = []
    if (Array.isArray(obj.transitions)) {
        for (const t of obj.transitions) {
            if (typeof t !== 'object' || t === null) continue
            const to = t as Record<string, unknown>
            const from = typeof to.from === 'string' ? to.from.trim() : ''
            const key = normalizeKeyToken(typeof to.key === 'string' ? to.key : '')
            if (!from || !key) continue
            transitions.push({
                from,
                key,
                to: typeof to.to === 'string' && to.to.trim() ? to.to.trim() : undefined,
                do: Array.isArray(to.do) ? normalizeActions(to.do as UnikeysAction[]) : undefined,
            })
        }
    }

    let entry: UnikeysEntryBinding | undefined
    if (typeof obj.entry === 'object' && obj.entry !== null) {
        const eo = obj.entry as Record<string, unknown>
        const from = eo.from === 'observe' || eo.from === 'layout' ? eo.from : null
        const key = normalizeKeyToken(typeof eo.key === 'string' ? eo.key : '')
        if (from && key) entry = { from, key }
        else if (eo.from !== undefined || eo.key !== undefined) {
            issues.push(`模式 "${id}"：entry 绑定不完整（需 from: observe|layout 与合法 key），已忽略`)
        }
    }

    return {
        id,
        label: typeof obj.label === 'string' ? obj.label : undefined,
        entry,
        entryState: typeof obj.entryState === 'string' && obj.entryState.trim() ? obj.entryState.trim() : undefined,
        timeoutMs: typeof obj.timeoutMs === 'number' && obj.timeoutMs >= 0 ? obj.timeoutMs : undefined,
        onEnter: normalizeActions(Array.isArray(obj.onEnter) ? (obj.onEnter as UnikeysAction[]) : undefined),
        onExit: normalizeActions(Array.isArray(obj.onExit) ? (obj.onExit as UnikeysAction[]) : undefined),
        states,
        transitions,
    }
}

/** 解析未知来源的 JSON（文件内容 / RPC 结果）；宽松容错，坏条目进 issues */
export function parseUnikeysConfig(raw: unknown): ParseUnikeysResult {
    const issues: string[] = []
    const empty: UnikeysConfig = { version: 1 }
    if (typeof raw === 'string') {
        try {
            raw = JSON.parse(raw)
        } catch (err) {
            return { config: empty, issues: [`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`] }
        }
    }
    if (typeof raw !== 'object' || raw === null) {
        return { config: empty, issues: ['配置不是 JSON 对象'] }
    }
    const obj = raw as Record<string, unknown>
    if (obj.version !== 1) {
        issues.push(`version 应为 1（收到 ${JSON.stringify(obj.version)}），按 v1 尝试解析`)
    }

    const modes: UnikeysModeDef[] = []
    if (Array.isArray(obj.modes)) {
        for (const m of obj.modes) {
            const mode = parseMode(m, issues)
            if (mode) modes.push(mode)
        }
    }

    const sequences: UnikeysSequenceBinding[] = []
    if (Array.isArray(obj.sequences)) {
        for (const s of obj.sequences) {
            if (typeof s !== 'object' || s === null) continue
            const so = s as Record<string, unknown>
            if (typeof so.keys !== 'string' || !so.keys.trim() || typeof so.command !== 'string' || !so.command.trim()) continue
            sequences.push({
                keys: so.keys.trim(),
                command: so.command.trim(),
                args: so.args,
                label: typeof so.label === 'string' ? so.label : undefined,
            })
        }
    }

    const keymaps: Record<string, string[]> = {}
    if (typeof obj.keymaps === 'object' && obj.keymaps !== null) {
        for (const [actionId, seq] of Object.entries(obj.keymaps as Record<string, unknown>)) {
            if (!Array.isArray(seq)) continue
            const tokens = seq.map(t => normalizeKeyToken(String(t))).filter((t): t is string => t !== null)
            if (tokens.length > 0) keymaps[actionId] = tokens
        }
    }

    const config: UnikeysConfig = { version: 1 }
    if (modes.length > 0) config.modes = modes
    if (sequences.length > 0) config.sequences = sequences
    if (Object.keys(keymaps).length > 0) config.keymaps = keymaps
    return { config, issues }
}

// ---------- 合并语义（两端一致：全局为底，项目按 id/键覆盖） ----------

export function mergeUnikeysConfigs(global: UnikeysConfig, project: UnikeysConfig): UnikeysConfig {
    const modes = new Map<string, UnikeysModeDef>()
    for (const mode of global.modes ?? []) modes.set(mode.id, mode)
    for (const mode of project.modes ?? []) modes.set(mode.id, mode)

    const sequences = new Map<string, UnikeysSequenceBinding>()
    for (const seq of global.sequences ?? []) sequences.set(seq.keys, seq)
    for (const seq of project.sequences ?? []) sequences.set(seq.keys, seq)

    const keymaps: Record<string, string[]> = { ...(global.keymaps ?? {}) }
    for (const [actionId, seq] of Object.entries(project.keymaps ?? {})) keymaps[actionId] = seq

    const merged: UnikeysConfig = { version: 1 }
    if (modes.size > 0) merged.modes = Array.from(modes.values())
    if (sequences.size > 0) merged.sequences = Array.from(sequences.values())
    if (Object.keys(keymaps).length > 0) merged.keymaps = keymaps
    return merged
}

// ---------- 序列化 ----------

/** 写入文件 / 传输前的序列化（稳定键序，便于 diff 与人读） */
export function serializeUnikeysConfig(config: UnikeysConfig): string {
    const ordered: Record<string, unknown> = { version: config.version }
    if (config.modes && config.modes.length > 0) {
        ordered.modes = config.modes.map(m => {
            const mode: Record<string, unknown> = { id: m.id }
            if (m.label !== undefined) mode.label = m.label
            if (m.entry !== undefined) mode.entry = { ...m.entry }
            if (m.entryState !== undefined) mode.entryState = m.entryState
            if (m.timeoutMs !== undefined) mode.timeoutMs = m.timeoutMs
            if (m.onEnter !== undefined && m.onEnter.length > 0) mode.onEnter = m.onEnter
            if (m.onExit !== undefined && m.onExit.length > 0) mode.onExit = m.onExit
            mode.states = m.states.map(s => {
                const state: Record<string, unknown> = { id: s.id }
                if (s.label !== undefined) state.label = s.label
                if (s.x !== undefined) state.x = s.x
                if (s.y !== undefined) state.y = s.y
                return state
            })
            mode.transitions = m.transitions.map(t => {
                const trans: Record<string, unknown> = { from: t.from, key: t.key }
                if (t.to !== undefined && t.to !== t.from) trans.to = t.to
                if (t.do !== undefined && t.do.length > 0) trans.do = t.do
                return trans
            })
            return mode
        })
    }
    if (config.sequences && config.sequences.length > 0) ordered.sequences = config.sequences
    if (config.keymaps && Object.keys(config.keymaps).length > 0) ordered.keymaps = config.keymaps
    return JSON.stringify(ordered, null, 2) + '\n'
}

// ---------- 模式定义规范化（引擎/分析器入口统一调用） ----------

/**
 * 把任意来源（文件解析、内存编辑、测试构造）的模式定义整理为 canonical 形式：
 * - 转移键与入口键经 normalizeKeyToken 归一（无法识别的转移丢弃）
 * - onEnter/onExit/do 动作经 normalizeActions 展开（字符串简写 → {op}）
 * 不改变语义，仅消除表示差异。
 */
export function normalizeModeDef(def: UnikeysModeDef): UnikeysModeDef {
    const transitions: UnikeysTransitionDef[] = []
    for (const transition of def.transitions ?? []) {
        const key = normalizeKeyToken(transition.key)
        if (!key) continue
        transitions.push({
            from: transition.from,
            key,
            to: transition.to,
            do: transition.do ? normalizeActions(transition.do) : undefined,
        })
    }
    let entry = def.entry
    if (entry) {
        const key = normalizeKeyToken(entry.key)
        entry = key ? { from: entry.from, key } : undefined
    }
    return {
        id: def.id,
        label: def.label,
        entry,
        entryState: def.entryState,
        timeoutMs: def.timeoutMs,
        onEnter: normalizeActions(def.onEnter),
        onExit: normalizeActions(def.onExit),
        states: def.states ?? [],
        transitions,
    }
}

// ---------- 起手模板（新建配置文件 / FsmStudio 示例） ----------

export function starterUnikeysConfig(): UnikeysConfig {
    return {
        version: 1,
        modes: [
            {
                id: 'outline-mode',
                label: '大纲模式',
                entry: { from: 'layout', key: 'O' },
                entryState: 'idle',
                timeoutMs: 4000,
                onEnter: [{ op: 'mode.echo', args: { text: '大纲模式：j/k 移动，h/l 升降层级，Space 折叠，Esc 退出' } }],
                states: [
                    { id: 'idle', label: '待命' },
                    { id: 'moving', label: '移动中' },
                ],
                transitions: [
                    { from: 'idle', key: 'j', to: 'moving', do: [{ op: 'cursor.next' }] },
                    { from: 'idle', key: 'k', to: 'moving', do: [{ op: 'cursor.prev' }] },
                    { from: 'moving', key: 'j', do: [{ op: 'cursor.next' }] },
                    { from: 'moving', key: 'k', do: [{ op: 'cursor.prev' }] },
                    { from: 'moving', key: 'h', do: [{ op: 'tree.promote' }] },
                    { from: 'moving', key: 'l', do: [{ op: 'tree.demote' }] },
                    { from: 'moving', key: 'Space', do: [{ op: 'tree.toggleFold' }] },
                    { from: 'idle', key: 'Space', do: [{ op: 'tree.toggleFold' }] },
                ],
            },
            {
                id: 'surround-mode',
                label: '环绕模式',
                entry: { from: 'layout', key: 'S' },
                entryState: 'pick',
                timeoutMs: 3000,
                states: [
                    { id: 'pick', label: '选择环绕键' },
                ],
                transitions: [
                    { from: 'pick', key: '*', do: [{ op: 'tree.insertChild', args: { text: '* 要点' } }] },
                    { from: 'pick', key: '#', do: [{ op: 'tree.insertChild', args: { text: '# 标题' } }] },
                    { from: 'pick', key: '?', do: [{ op: 'tree.insertChild', args: { text: '? 问题' } }] },
                ],
            },
        ],
    }
}
