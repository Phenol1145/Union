/**
 * 虚拟沙盒（跨端共享核心，纯 TS）
 *
 * FsmStudio / 自证脚本用：在内存里跑一棵小树 + 光标，实现全部 web 端
 * 元语（tree.* / cursor.* / edit.begin / mode.echo / cmd.app），
 * 与真实画布（appHost.ts）语义一致——按键流检验结果可迁移到真实文档。
 */

import type { FeedOutcome, UnikeysEngine, UnikeysHost } from './engine'
import type { UnikeysActionStep } from './schema'

export interface SandboxNode {
    id: number
    text: string
    children: SandboxNode[]
    collapsed: boolean
}

export interface SandboxSnapshot {
    root: SandboxNode
    /** 光标所在节点 id（0 = 根） */
    focusId: number
    /** 子树选中的根 id（null = 无） */
    selectedRootId: number | null
    log: string[]
}

export interface SandboxHandle {
    host: UnikeysHost
    snapshot(): SandboxSnapshot
    restore(snap: SandboxSnapshot): void
    reset(): void
}

let nextId = 1

function makeNode(text: string): SandboxNode {
    return { id: nextId++, text, children: [], collapsed: false }
}

export function defaultSandboxTree(): SandboxNode {
    const root = makeNode('中心主题')
    for (const text of ['分支一', '分支二', '分支三']) {
        const branch = makeNode(text)
        branch.children.push(makeNode(`${text}·要点`))
        root.children.push(branch)
    }
    return root
}

export function createSandboxHost(initial?: SandboxNode): SandboxHandle {
    let root: SandboxNode = initial ?? defaultSandboxTree()
    // 自定义模式从 layout 进入（画布上已有选中节点）：沙盒光标落在首个分支
    let focusId = root.children[0]?.id ?? root.id
    let selectedRootId: number | null = null
    const log: string[] = []

    function find(id: number, node: SandboxNode = root): SandboxNode | null {
        if (node.id === id) return node
        for (const child of node.children) {
            const hit = find(id, child)
            if (hit) return hit
        }
        return null
    }

    function findParent(id: number, node: SandboxNode = root): { parent: SandboxNode; index: number } | null {
        for (let i = 0; i < node.children.length; i++) {
            if (node.children[i].id === id) return { parent: node, index: i }
            const hit = findParent(id, node.children[i])
            if (hit) return hit
        }
        return null
    }

    function push(text: string): void {
        log.push(text)
        if (log.length > 200) log.splice(0, log.length - 200)
    }

    const host: UnikeysHost = {
        enterBuiltin() {
            // 沙盒不维护内置模式语义；由外层 engine 回调驱动
        },

        exec(step: UnikeysActionStep) {
            const node = find(focusId) ?? root
            switch (step.op) {
                case 'tree.insertChild': {
                    const text = typeof step.args?.text === 'string' ? step.args.text : '新节点'
                    const child = makeNode(text)
                    node.children.push(child)
                    node.collapsed = false
                    focusId = child.id
                    push(`插入子节点「${text}」`)
                    break
                }
                case 'tree.insertSibling': {
                    const text = typeof step.args?.text === 'string' ? step.args.text : '新节点'
                    const sibling = makeNode(text)
                    const at = findParent(focusId)
                    if (!at) {
                        push('根节点不能插入同级，改为插入子级')
                        node.children.push(sibling)
                        focusId = sibling.id
                        break
                    }
                    at.parent.children.splice(at.index + 1, 0, sibling)
                    focusId = sibling.id
                    push(`插入同级「${text}」`)
                    break
                }
                case 'tree.delete': {
                    const at = findParent(focusId)
                    if (!at) {
                        push('根节点不能删除')
                        break
                    }
                    at.parent.children.splice(at.index, 1)
                    const next = at.parent.children[at.index] ?? at.parent.children[at.index - 1]
                    focusId = next ? next.id : at.parent.id
                    push(`删除「${node.text}」`)
                    break
                }
                case 'tree.toggleFold': {
                    if (node.children.length > 0) node.collapsed = !node.collapsed
                    push(node.collapsed ? `折叠「${node.text}」` : node.children.length > 0 ? `展开「${node.text}」` : `「${node.text}」无子节点`)
                    break
                }
                case 'tree.expand': {
                    node.collapsed = false
                    push(`展开「${node.text}」`)
                    break
                }
                case 'tree.collapse': {
                    if (node.children.length > 0) node.collapsed = true
                    push(`折叠「${node.text}」`)
                    break
                }
                case 'tree.promote': {
                    const at = findParent(focusId)
                    if (!at || at.parent === root) {
                        push(`「${node.text}」已在顶层，不能提升`)
                        break
                    }
                    const grand = findParent(at.parent.id)
                    if (!grand) {
                        push(`「${node.text}」不能提升到根之上`)
                        break
                    }
                    at.parent.children.splice(at.index, 1)
                    grand.parent.children.splice(grand.index + 1, 0, node)
                    push(`提升「${node.text}」到 ${grand.parent.text} 之下`)
                    break
                }
                case 'tree.demote': {
                    const at = findParent(focusId)
                    if (!at || at.index === 0) {
                        push(`「${node.text}」没有前一同级，不能降低`)
                        break
                    }
                    const prev = at.parent.children[at.index - 1]
                    at.parent.children.splice(at.index, 1)
                    prev.children.push(node)
                    prev.collapsed = false
                    push(`降低「${node.text}」为「${prev.text}」之子`)
                    break
                }
                case 'cursor.parent': {
                    const at = findParent(focusId)
                    if (at) {
                        focusId = at.parent.id
                        push(`光标 → 父「${at.parent.text}」`)
                    } else {
                        push('已在根节点')
                    }
                    break
                }
                case 'cursor.child': {
                    if (node.children.length === 0) {
                        push(`「${node.text}」无子节点`)
                        break
                    }
                    if (node.collapsed) node.collapsed = false
                    focusId = node.children[0].id
                    push(`光标 → 子「${node.children[0].text}」`)
                    break
                }
                case 'cursor.prev': {
                    const at = findParent(focusId)
                    if (!at || at.index === 0) {
                        push('没有上一同级')
                        break
                    }
                    const prev = at.parent.children[at.index - 1]
                    focusId = prev.id
                    push(`光标 → ${prev.text}`)
                    break
                }
                case 'cursor.next': {
                    const at = findParent(focusId)
                    const next = at ? at.parent.children[at.index + 1] : undefined
                    if (!next) {
                        push('没有下一同级')
                        break
                    }
                    focusId = next.id
                    push(`光标 → ${next.text}`)
                    break
                }
                case 'cursor.root': {
                    focusId = root.id
                    push(`光标 → 根「${root.text}」`)
                    break
                }
                case 'cursor.selectSubtree': {
                    selectedRootId = focusId
                    push(`选中子树「${node.text}」（${countSubtree(node) - 1} 个后代）`)
                    break
                }
                case 'cursor.clear': {
                    selectedRootId = null
                    focusId = root.id
                    push('清除选中，回观察模式')
                    break
                }
                case 'edit.begin': {
                    push(`开始编辑「${node.text}」（沙盒内不打开编辑器）`)
                    break
                }
                case 'mode.echo': {
                    push(String(step.args?.text ?? ''))
                    break
                }
                case 'cmd.app': {
                    push(`应用命令 ${String(step.args?.action ?? '')}（沙盒内不执行）`)
                    break
                }
                default:
                    push(`（沙盒不支持元语 ${step.op}）`)
            }
        },
    }

    function countSubtree(node: SandboxNode): number {
        return 1 + node.children.reduce((sum, child) => sum + countSubtree(child), 0)
    }

    return {
        host,
        snapshot: (): SandboxSnapshot => ({
            root: JSON.parse(JSON.stringify(root)),
            focusId,
            selectedRootId,
            log: [...log],
        }),
        restore(snap: SandboxSnapshot) {
            root = JSON.parse(JSON.stringify(snap.root))
            focusId = snap.focusId
            selectedRootId = snap.selectedRootId
            log.length = 0
            log.push(...snap.log)
        },
        reset() {
            root = initial ?? defaultSandboxTree()
            focusId = root.children[0]?.id ?? root.id
            selectedRootId = null
            log.length = 0
        },
    }
}

/**
 * 无头按键流回放（FsmStudio 沙盒与 selftest 共用）：
 * 逐 token 喂引擎，返回每步结果 + 最终快照。
 */
export function replayKeyFlow(
    engine: UnikeysEngine,
    tokens: string[],
): { outcomes: FeedOutcome[]; activeMode: string | null } {
    const outcomes: FeedOutcome[] = []
    for (const token of tokens) {
        outcomes.push(engine.feed(token))
    }
    return { outcomes, activeMode: engine.activeModeId }
}
