import { reactive } from 'vue'

/**
 * 可变快捷键映射表
 *
 * 状态机（三态）：
 * - observe 观察模式：未选中节点——新建页面/设置（经命令面板）、
 *   平移缩放画布、f 聚焦根节点进入布局模式
 * - layout 布局模式：已选中节点——hjkl/方向键导航、t/c/f 序列插块、
 *   y 浅绑定、Y 深度绑定类型化节点、d 剪切、p 绑定、r 替换、u 解绑、space 编辑
 * - editing 编辑模式：节点编辑器内部按键（v1 固定，不参与重绑定）
 *
 * 绑定持久化在 localStorage（onelook:keymaps），覆盖默认值；
 * 键 token 规范：单字符小写、Enter/Tab/Escape/Backspace/Delete/
 * F1-F12/Arrow*、组合键 Ctrl+<token>。
 */

export type KeymapMode = 'observe' | 'layout'

export interface KeymapActionDef {
    id: string
    mode: KeymapMode
    label: string
    defaultSequence: string[]
    /** 等效别名（不可重绑定；如 Backspace 等效 Delete） */
    aliases?: string[][]
}

export const KEYMAP_ACTIONS: KeymapActionDef[] = [
    // ---------- 观察模式（未选中节点）----------
    { id: 'observe:focus-root', mode: 'observe', label: '聚焦根节点（进入布局模式）', defaultSequence: ['f'] },
    { id: 'observe:pan-left', mode: 'observe', label: '画布左移', defaultSequence: ['ArrowLeft'] },
    { id: 'observe:pan-right', mode: 'observe', label: '画布右移', defaultSequence: ['ArrowRight'] },
    { id: 'observe:pan-up', mode: 'observe', label: '画布上移', defaultSequence: ['ArrowUp'] },
    { id: 'observe:pan-down', mode: 'observe', label: '画布下移', defaultSequence: ['ArrowDown'] },
    { id: 'observe:zoom-in', mode: 'observe', label: '放大', defaultSequence: ['='] },
    { id: 'observe:zoom-out', mode: 'observe', label: '缩小', defaultSequence: ['-'] },
    { id: 'observe:zoom-reset', mode: 'observe', label: '重置缩放', defaultSequence: ['0'] },
    { id: 'observe:command-palette', mode: 'observe', label: '命令面板（新建/设置等）', defaultSequence: [':'] },
    { id: 'observe:toggle-empty-edge-types', mode: 'observe', label: '切换隐藏/显示空类型化边节点', defaultSequence: ['s'] },

    // ---------- 布局模式（已选中节点）----------
    { id: 'layout:nav-parent', mode: 'layout', label: '选中父节点', defaultSequence: ['h'], aliases: [['ArrowLeft']] },
    { id: 'layout:nav-child', mode: 'layout', label: '选中子节点', defaultSequence: ['l'], aliases: [['ArrowRight']] },
    // 代码节点上按 L（Shift+L）进入语言调整；与 hjkl 移动隔离
    { id: 'layout:set-code-lang', mode: 'layout', label: '调整代码块语言', defaultSequence: ['L'] },
    { id: 'layout:nav-prev', mode: 'layout', label: '选中上一同级', defaultSequence: ['k'], aliases: [['ArrowUp']] },
    { id: 'layout:nav-next', mode: 'layout', label: '选中下一同级', defaultSequence: ['j'], aliases: [['ArrowDown']] },
    { id: 'layout:add-child', mode: 'layout', label: '添加子节点', defaultSequence: ['Tab'] },
    { id: 'layout:add-sibling', mode: 'layout', label: '添加同级节点', defaultSequence: ['Enter'] },
    // 视图创建统一逻辑（方案 B）：t=表格视图（表格数据集）、c=自由代码块、f=公式节点、g=图数据视图（图数据集）、
    // v=代码仓视图（代码切片数据集）、e=文摘视图（文献仓数据集）
    // 不允许空引用视图：⏎/⇥ 均打开对应数据源的选取器，必须选源才能插入
    { id: 'layout:table-view-sibling', mode: 'layout', label: '插入表格视图（同级之旁）', defaultSequence: ['t', 'Enter'] },
    { id: 'layout:table-view-child', mode: 'layout', label: '插入表格视图（子级）', defaultSequence: ['t', 'Tab'] },
    { id: 'layout:code-sibling', mode: 'layout', label: '插入代码块（同级之旁）', defaultSequence: ['c', 'Enter'] },
    { id: 'layout:code-child', mode: 'layout', label: '插入代码块（子级）', defaultSequence: ['c', 'Tab'] },
    { id: 'layout:math-sibling', mode: 'layout', label: '插入公式节点（同级之旁）', defaultSequence: ['f', 'Enter'] },
    { id: 'layout:math-child', mode: 'layout', label: '插入公式节点（子级）', defaultSequence: ['f', 'Tab'] },
    { id: 'layout:graph-view-sibling', mode: 'layout', label: '插入图视图（同级之旁）', defaultSequence: ['g', 'Enter'] },
    { id: 'layout:graph-view-child', mode: 'layout', label: '插入图视图（子级）', defaultSequence: ['g', 'Tab'] },
    { id: 'layout:code-view-sibling', mode: 'layout', label: '插入代码仓视图（同级之旁）', defaultSequence: ['v', 'Enter'] },
    { id: 'layout:code-view-child', mode: 'layout', label: '插入代码仓视图（子级）', defaultSequence: ['v', 'Tab'] },
    { id: 'layout:excerpt-view-sibling', mode: 'layout', label: '插入文摘视图（同级之旁）', defaultSequence: ['e', 'Enter'] },
    { id: 'layout:excerpt-view-child', mode: 'layout', label: '插入文摘视图（子级）', defaultSequence: ['e', 'Tab'] },
    { id: 'layout:edit', mode: 'layout', label: '编辑节点（进入编辑模式）', defaultSequence: ['F2'], aliases: [[' ']] },
    { id: 'layout:toggle-node-type', mode: 'layout', label: '类型化 / 去类型化当前节点', defaultSequence: ['T'] },
    { id: 'layout:toggle-empty-edge-types', mode: 'layout', label: '切换隐藏/显示空类型化边节点', defaultSequence: ['s'] },
    { id: 'layout:edit-graph-definition', mode: 'layout', label: '编辑图视图定义（YAML；仅图视图节点）', defaultSequence: ['D'] },
    { id: 'layout:delete', mode: 'layout', label: '删除节点', defaultSequence: ['Delete'], aliases: [['Backspace']] },
    { id: 'layout:context-menu', mode: 'layout', label: '节点菜单', defaultSequence: ['m'] },
    { id: 'layout:split-node-to-folder', mode: 'layout', label: '以该节点拆分为文件夹与子导图', defaultSequence: ['b'] },
    { id: 'layout:yank-shelf', mode: 'layout', label: '浅绑定节点（放入缓存栏）', defaultSequence: ['y'], aliases: [['Ctrl+c']] },
    { id: 'layout:yank-deep-typed', mode: 'layout', label: '深度绑定类型化节点（含全部后续依赖）', defaultSequence: ['Y'] },
    { id: 'layout:unbind', mode: 'layout', label: '解除选中节点的绑定', defaultSequence: ['u'] },
    { id: 'layout:paste-ref-child', mode: 'layout', label: '缓存栏活跃项→绑定（子级）', defaultSequence: ['p'] },
    { id: 'layout:paste-ref-sibling', mode: 'layout', label: '缓存栏活跃项→绑定（同级）', defaultSequence: ['P'] },
    { id: 'layout:replace-ref', mode: 'layout', label: '用缓存栏活跃项替换选中节点', defaultSequence: ['r'] },
    { id: 'layout:shelf-prev', mode: 'layout', label: '缓存栏上一槽位（切换绑定源）', defaultSequence: ['['], aliases: [['Ctrl+[']] },
    { id: 'layout:shelf-next', mode: 'layout', label: '缓存栏下一槽位（切换绑定源）', defaultSequence: [']'], aliases: [['Ctrl+]']] },
    { id: 'layout:shelf-release', mode: 'layout', label: '释放当前缓存槽位', defaultSequence: ['x'] },
    { id: 'layout:shelf-clear', mode: 'layout', label: '清空缓存栏', defaultSequence: ['X'] },
    { id: 'layout:clear-focus', mode: 'layout', label: '取消选中（回观察模式）', defaultSequence: ['Escape'] },
    { id: 'layout:undo', mode: 'layout', label: '撤销', defaultSequence: ['Ctrl+z'] },
    { id: 'layout:redo', mode: 'layout', label: '重做', defaultSequence: ['Ctrl+y'], aliases: [['Ctrl+Shift+Z']] },
    { id: 'layout:cut', mode: 'layout', label: '剪切节点（放入缓存栏后删除）', defaultSequence: ['d'], aliases: [['Ctrl+x']] },
    { id: 'layout:paste', mode: 'layout', label: '粘贴节点', defaultSequence: ['Ctrl+v'] },
]

const STORAGE_KEY = 'onelook:keymaps'

// ---------- 键盘状态（vim 式状态栏数据源；画布写、状态栏读） ----------

export interface KeyboardStatus {
    /** 内置三态，或自定义 unikeys 模式 id（见 services/unikeys） */
    mode: 'observe' | 'layout' | 'editing' | (string & {})
    pendingKeys: string[]
    hints: Array<{ key: string; label: string }>
    message: string
    /** 预留字段（已取消 a 键子树选择，保持 null 兼容状态栏快照契约） */
    treeSelection: { rootText: string; count: number } | null
}

export const keyboardStatus = reactive<KeyboardStatus>({
    mode: 'layout',
    pendingKeys: [],
    hints: [],
    message: '',
    treeSelection: null,
})

let messageTimer: number | null = null

/** 状态栏回显一条消息（如 vim 的 echo line），5 秒后淡出 */
export function setKeymapMessage(text: string) {
    keyboardStatus.message = text
    if (messageTimer) clearTimeout(messageTimer)
    messageTimer = window.setTimeout(() => {
        keyboardStatus.message = ''
    }, 5000)
}

function loadOverrides(): Record<string, string[]> {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null ? parsed : {}
    } catch {
        return {}
    }
}

const overrides = loadOverrides()

function saveOverrides() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
}

export function resolvedKeymaps(): Record<string, string[]> {
    const result: Record<string, string[]> = {}
    for (const action of KEYMAP_ACTIONS) {
        result[action.id] = overrides[action.id] ?? action.defaultSequence
    }
    return result
}

export function keymapOf(actionId: string): string[] {
    const def = KEYMAP_ACTIONS.find(a => a.id === actionId)
    if (!def) return []
    return overrides[actionId] ?? def.defaultSequence
}

/** 设置绑定；与同模式其它动作冲突时返回冲突方 label，不写入 */
export function setKeymap(actionId: string, sequence: string[]): string | null {
    const def = KEYMAP_ACTIONS.find(a => a.id === actionId)
    if (!def) return '未知动作'
    const token = sequence.join(' ')
    for (const other of KEYMAP_ACTIONS) {
        if (other.mode !== def.mode || other.id === actionId) continue
        const otherSeq = overrides[other.id] ?? other.defaultSequence
        if (otherSeq.join(' ') === token) {
            return `与「${other.label}」冲突`
        }
    }
    overrides[actionId] = [...sequence]
    saveOverrides()
    return null
}

export function resetKeymap(actionId: string) {
    delete overrides[actionId]
    saveOverrides()
}

export function resetAllKeymaps() {
    for (const key of Object.keys(overrides)) delete overrides[key]
    saveOverrides()
}

export function hasOverrides(): boolean {
    return Object.keys(overrides).length > 0
}

/**
 * 某内置模式下全部已解析序列（含别名）的首键集合。
 * unikeys 自定义模式入口键以此做冲突检测（entry-conflict）。
 */
export function builtinFirstTokens(mode: KeymapMode): Set<string> {
    const tokens = new Set<string>()
    for (const action of KEYMAP_ACTIONS) {
        if (action.mode !== mode) continue
        for (const seq of [keymapOf(action.id), ...(action.aliases ?? [])]) {
            if (seq.length > 0) tokens.add(seq[0])
        }
    }
    return tokens
}

/**
 * 应用来自 unikeys.json（跨端同步文件）的内置动作重绑定。
 * 文件是权威源：不做冲突检查（假定文件侧已校验），直接覆盖并落 localStorage 缓存。
 */
export function applyExternalKeymaps(map: Record<string, string[]>): void {
    let changed = false
    for (const action of KEYMAP_ACTIONS) {
        const seq = map[action.id]
        if (!Array.isArray(seq) || seq.length === 0) continue
        const token = seq.join(' ')
        const current = (overrides[action.id] ?? action.defaultSequence).join(' ')
        if (current !== token) {
            overrides[action.id] = [...seq]
            changed = true
        }
    }
    if (changed) saveOverrides()
}

// ---------- 键 token 规范化 ----------

const CJK_BRACKET_LEFT = new Set(['【', '〔', '〖', '「', '『', '［'])
const CJK_BRACKET_RIGHT = new Set(['】', '〕', '〗', '」', '』', '］'])

/** 中文输入法在全角标点模式下产生的方括号/全角 ASCII → 对应的半角 token */
function cjkBracketToken(key: string): string | null {
    if (CJK_BRACKET_LEFT.has(key)) return '['
    if (CJK_BRACKET_RIGHT.has(key)) return ']'
    return null
}

/** 全角 ASCII（U+FF01–U+FF5E）→ 半角 */
function normalizeFullWidthKey(key: string): string {
    if (key.length !== 1) return key
    const code = key.charCodeAt(0)
    if (code >= 0xFF01 && code <= 0xFF5E) {
        return String.fromCharCode(code - 0xFEE0)
    }
    return key
}

/**
 * IME 兜底：macOS 中文输入法激活时，按键可能报成 key="Process"
 * （甚至 isComposing=true），也可能直接输出全角字符（【】、［］、： 等）。
 * 非输入态下按物理键位/全角字符还原成快捷键 token。
 */
export function imeFallbackToken(event: KeyboardEvent): string | null {
    const ctrlCombo = event.ctrlKey || event.metaKey
    if (ctrlCombo) {
        const bracket = cjkBracketToken(event.key)
        if (bracket) return `Ctrl+${bracket}`
        const normalized = normalizeFullWidthKey(event.key)
        if (normalized === '[' || normalized === ']') return `Ctrl+${normalized}`
        if (event.code === 'BracketLeft' || event.keyCode === 219) return 'Ctrl+['
        if (event.code === 'BracketRight' || event.keyCode === 221) return 'Ctrl+]'
        return null
    }
    if (event.altKey) return null

    const fromChar = cjkBracketToken(event.key)
    if (fromChar) return fromChar
    const normalized = normalizeFullWidthKey(event.key)
    if (normalized === '[' || normalized === ']') return normalized
    if (normalized !== event.key && normalized.length === 1) {
        return event.shiftKey ? normalized.toUpperCase() : normalized.toLowerCase()
    }

    if (event.code === 'BracketLeft' || event.keyCode === 219) return '['
    if (event.code === 'BracketRight' || event.keyCode === 221) return ']'
    const letter = /^Key([A-Z])$/.exec(event.code)
    if (letter) return event.shiftKey ? letter[1] : letter[1].toLowerCase()
    const digit = /^Digit([0-9])$/.exec(event.code)
    if (digit) return event.shiftKey ? null : digit[1]
    return null
}

export function keyToken(event: KeyboardEvent): string | null {
    if (event.key === 'Control' || event.key === 'Meta' || event.key === 'Shift' || event.key === 'Alt') {
        return null // 修饰键单独按下不产生 token
    }
    let key = event.key
    if (key === 'Process' || key === 'Unidentified' || key === 'Dead') {
        return imeFallbackToken(event)
    }
    const bracket = cjkBracketToken(key)
    if (bracket) return bracket
    key = normalizeFullWidthKey(key)
    if (key.length === 1) key = event.shiftKey ? key.toUpperCase() : key.toLowerCase()
    if (event.ctrlKey || event.metaKey) return `Ctrl+${key}`
    return key
}

export function formatSequence(sequence: string[]): string {
    return sequence.map(t => t.replace('Ctrl+', '⌃').replace('ArrowLeft', '←').replace('ArrowRight', '→').replace('ArrowUp', '↑').replace('ArrowDown', '↓')).join(' ')
}

/**
 * 序列匹配器：逐 key 消费前缀，返回匹配到的 actionId（完成）、
 * 'pending'（是某序列前缀）或 null（无匹配）。
 */
export interface SequenceMatcher {
    /** mode 内全部（含别名）展开后的序列表 */
    entries: Array<{ actionId: string; sequence: string[] }>
}

export function buildMatcher(mode: KeymapMode): SequenceMatcher {
    const entries: Array<{ actionId: string; sequence: string[] }> = []
    for (const action of KEYMAP_ACTIONS) {
        if (action.mode !== mode) continue
        entries.push({ actionId: action.id, sequence: keymapOf(action.id) })
        for (const alias of action.aliases ?? []) {
            entries.push({ actionId: action.id, sequence: alias })
        }
    }
    return { entries }
}

export function matchSequence(
    matcher: SequenceMatcher,
    pressed: string[],
): { actionId: string } | { pending: true } | null {
    let pending = false
    for (const entry of matcher.entries) {
        if (entry.sequence.length < pressed.length) continue
        const prefix = entry.sequence.slice(0, pressed.length)
        if (prefix.join(' ') !== pressed.join(' ')) continue
        if (entry.sequence.length === pressed.length) return { actionId: entry.actionId }
        pending = true
    }
    return pending ? { pending: true } : null
}

/** 某前缀下可用的后续提示：[{ key, label }] */
export function sequenceHints(matcher: SequenceMatcher, pressed: string[]): Array<{ key: string; label: string }> {
    const labelOf = (actionId: string) => KEYMAP_ACTIONS.find(a => a.id === actionId)?.label ?? actionId
    const out: Array<{ key: string; label: string }> = []
    for (const entry of matcher.entries) {
        if (entry.sequence.length !== pressed.length + 1) continue
        if (entry.sequence.slice(0, pressed.length).join(' ') !== pressed.join(' ')) continue
        const key = entry.sequence[pressed.length]
        if (!out.some(o => o.key === key)) out.push({ key, label: labelOf(entry.actionId) })
    }
    return out
}
