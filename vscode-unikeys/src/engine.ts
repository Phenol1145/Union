/**
 * Unikeys 序列键状态机（纯逻辑，无 vscode 依赖）
 *
 * 模型：Idle →（leader）→ Capturing →（逐键 feed）→
 *   - pending：当前输入是某序列的前缀，继续等待
 *   - match：某序列完整命中，返回命令
 *   - miss：无任何匹配，复位
 * 超时/Esc 在 Capturing 态复位。
 *
 * token 规范：
 * - 单字符：a-z 0-9 等（编辑器内经 type 拦截获得原字符，区分大小写）
 * - 特殊键：enter tab space escape backspace delete
 *   up down left right home end pageup pagedown
 * 序列写法：空格分隔，如 "g d"、"t enter"、"w w"。
 */

export interface UnikeyBinding {
    /** 空格分隔的按键序列，如 "g d" */
    keys: string
    /** 命中后执行的 VSCode 命令 id */
    command: string
    /** 命令参数（可选） */
    args?: unknown
    /** 说明（状态栏提示用，可选） */
    label?: string
}

/**
 * 树形状态机配置节点（unikeys.keymap）：
 * `{ [key]: { command?, args?, label?, children? } }`
 * 每个 key 是一次状态转移；带 command 的节点是可执行终态（同时可继续转移）。
 */
export interface UnikeyTreeNode {
    command?: string
    args?: unknown
    label?: string
    children?: Record<string, UnikeyTreeNode>
}

/** 保存回设置.json 时的树形结构：根节点无 command */
export type UnikeyTree = Record<string, UnikeyTreeNode>

export type FeedResult =
    | { kind: 'pending'; prefix: string[]; nextKeys: string[] }
    | { kind: 'match'; command: string; args?: unknown; label?: string }
    | { kind: 'miss' }

const SPECIAL_ALIASES: Record<string, string> = {
    enter: 'enter', return: 'enter', cr: 'enter',
    tab: 'tab',
    space: 'space', spc: 'space',
    escape: 'escape', esc: 'escape',
    backspace: 'backspace', bs: 'backspace',
    delete: 'delete', del: 'delete',
    up: 'up', down: 'down', left: 'left', right: 'right',
    home: 'home', end: 'end',
    pageup: 'pageup', pagedown: 'pagedown',
}

/** 解析序列字符串为 token 数组；非法 token 抛错（配置错误应尽早暴露） */
export function parseSequence(keys: string): string[] {
    return keys.trim().split(/\s+/).map(raw => {
        const token = raw.toLowerCase()
        if (token.length === 1) return token
        if (SPECIAL_ALIASES[token]) return SPECIAL_ALIASES[token]
        throw new Error(`无法识别的按键 "${raw}"（支持单字符或 enter/tab/space/escape/backspace/delete/up/down/left/right/home/end/pageup/pagedown）`)
    })
}

interface TrieNode {
    children: Map<string, TrieNode>
    binding?: { command: string; args?: unknown; label?: string }
}

export class SequenceEngine {
    private root: TrieNode = { children: new Map() }
    private node: TrieNode = this.root
    private prefix: string[] = []
    /** 同一序列被多个绑定占用时的冲突报告 */
    readonly conflicts: string[] = []

    constructor(bindings: UnikeyBinding[], tree?: UnikeyTree) {
        for (const binding of bindings) {
            let tokens: string[]
            try {
                tokens = parseSequence(binding.keys)
            } catch (err) {
                this.conflicts.push(err instanceof Error ? err.message : String(err))
                continue
            }
            if (tokens.length === 0) continue
            this.insert(tokens, binding.command, binding.args, binding.label, binding.keys)
        }
        if (tree) this.insertTree(tree, [])
    }

    /** 树形状态机配置递归插入（显式状态机：节点=状态，键=转移） */
    private insertTree(nodes: UnikeyTree, path: string[]): void {
        for (const [rawKey, node] of Object.entries(nodes)) {
            let token: string
            try {
                token = parseSequence(rawKey)[0]
            } catch (err) {
                this.conflicts.push(err instanceof Error ? err.message : String(err))
                continue
            }
            if (!token) continue
            const nextPath = [...path, token]
            if (node.command) {
                this.insert(nextPath, node.command, node.args, node.label, nextPath.join(' '))
            }
            if (node.children && Object.keys(node.children).length > 0) {
                this.insertTree(node.children, nextPath)
            }
        }
    }

    private insert(tokens: string[], command: string, args: unknown, label: string | undefined, display: string): void {
        let node = this.root
        for (const token of tokens) {
            let child = node.children.get(token)
            if (!child) {
                child = { children: new Map() }
                node.children.set(token, child)
            }
            node = child
        }
        if (node.binding) {
            this.conflicts.push(`序列 "${display}" 与 "${node.binding.command}" 冲突，后者生效`)
        }
        node.binding = { command, args, label }
    }

    get capturing(): boolean {
        return this.node !== this.root
    }

    get currentPrefix(): string[] {
        return [...this.prefix]
    }

    /** 当前前缀下可用的后续键（状态栏提示） */
    nextKeys(): string[] {
        return Array.from(this.node.children.keys())
    }

    reset(): void {
        this.node = this.root
        this.prefix = []
    }

    /** 喂入一个 token（大小写不敏感，自动归一小写）；按 trie 前进 */
    feed(token: string): FeedResult {
        const normalized = token.length === 1 ? token.toLowerCase() : token
        const child = this.node.children.get(normalized)
        if (!child) {
            const result: FeedResult = { kind: 'miss' }
            this.reset()
            return result
        }
        this.node = child
        this.prefix.push(normalized)
        if (child.binding) {
            const { command, args, label } = child.binding
            this.reset()
            return { kind: 'match', command, args, label }
        }
        return { kind: 'pending', prefix: this.currentPrefix, nextKeys: this.nextKeys() }
    }
}
