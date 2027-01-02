import { createMindMapNode } from '@uni/unimap-engine'
import type { MindMapNode, NodeData } from '@/types'
import type { useMapStore } from '@/stores/mapStore'
import { dirtyTracker, editorSaves } from './db'
import { editorChange } from './vscodeVol'
// Pure projection shared with the VFS writer. No engine database or desktop APIs in the webview.
import { projectSharedPayload, sharedPayload } from '../../packages/uniengine/src/unidit/sharedPayload'

type MapStore = ReturnType<typeof useMapStore>
type Binding = NonNullable<NodeData['shared']>
export interface SharedItem {
    id: string
    revision: string
    shareStyle: boolean
    node: MindMapNode
}

export type SharedAction =
    | {kind:'publish'}
    | {kind:'pin' | 'rejoin'; item:SharedItem}
    | {kind:'detach'}
    | {kind:'insert'; mode:Binding['mode'] | 'copy'; item:SharedItem}

function binding(item: SharedItem, mode: Binding['mode']): Binding {
    return {
        id: item.id, mode,
        ...(mode === 'pinned' && {revision:item.revision}),
        ...(item.shareStyle && {shareStyle:true}),
    }
}

export function publishIssue(node: MindMapNode): string {
    if (node.data?.ref) return '旧版引用需先完成迁移，不能直接发布。'
    if (node.data?.shared) return '此节点已关联公共实例。'
    try {
        sharedPayload(node, 'preview', false)
        return ''
    } catch {
        return '请检查节点类型和内容。查询、指针、外部视图和边类型节点无法直接发布。'
    }
}

export function canRejoin(store: MapStore): boolean {
    return !editorChange.value && !editorSaves.has(store.document.id) && !dirtyTracker.isDirty(store.document)
}

function projectOccurrence(node: MindMapNode, content: ReturnType<typeof sharedPayload>, style: boolean) {
    const next = {...node, data:{...node.data}}
    projectSharedPayload(next, content, style)
    return () => {
        node.text = next.text
        node.data = next.data
        if (style) node.style = next.style
    }
}

/** Run once per canvas document change, before layout and the existing auto-save.
 * Only propagate edits from a previously consistent set of live occurrences.
 * A reload or undo replaces the root. Divergent edits stay intact for VFS conflict handling.
 */
export function createFollowSync() {
    type Baseline = {key:string; members:Set<MindMapNode>}
    let baseline = new Map<string, Baseline>()
    let lastRoot: MindMapNode | undefined
    return (root: MindMapNode) => {
        const groups = new Map<string, MindMapNode[]>()
        function visit(node: MindMapNode) {
            const link = node.data?.shared
            if (link?.mode === 'follow') {
                const group = groups.get(link.id)
                if (group) group.push(node)
                else groups.set(link.id, [node])
            }
            node.children.forEach(visit)
        }
        visit(root)
        const next = new Map<string, Baseline>()
        for (const [id, nodes] of groups) {
            if (nodes.length < 2) continue
            const style = !!nodes[0].data?.shared?.shareStyle
            if (nodes.some(node => !!node.data?.shared?.shareStyle !== style)) continue
            const before = root === lastRoot ? baseline.get(id) : undefined
            try {
                const payloads = nodes.map(node => sharedPayload(node, 'preview', style))
                const keys = payloads.map(content => JSON.stringify(content))
                const distinct = new Set(keys)
                if (distinct.size > 1) {
                    if (!before || !distinct.delete(before.key) || distinct.size !== 1 ||
                        !nodes.every(node => before.members.has(node))) continue
                    const changed = payloads[keys.findIndex(key => key !== before.key)]
                    const updates = nodes.filter((_,i) => keys[i] === before.key)
                        .map(node => projectOccurrence(node, changed, style))
                    updates.forEach(apply => apply())
                }
                next.set(id, {key:distinct.values().next().value!, members:new Set(nodes)})
            } catch {
                // Wait for valid typed input without losing the last common baseline.
                if (before && nodes.every(node => before.members.has(node))) next.set(id,before)
            }
        }
        lastRoot = root
        baseline = next
    }
}

/** All changes use a single undo step and the normal document save path. */
export function applySharedAction(store: MapStore, target: string, action: SharedAction) {
    const node = store.findNode(target)
    if (!node) throw new Error('节点已变更，请重新选择')
    const current = node.data?.shared
    let selected = target

    if (action.kind === 'publish') {
        const issue = publishIssue(node)
        if (issue) throw new Error(issue)
        const id = crypto.randomUUID()
        store.recordHistory()
        node.data = {...node.data, shared:{id, mode:'follow'}}
    } else if (action.kind === 'detach') {
        if (!current) throw new Error('此节点已解绑')
        store.recordHistory()
        delete node.data!.shared
    } else if (action.kind === 'insert') {
        const {item, mode} = action
        const typeId = item.node.data?.typeId
        const child = createMindMapNode({
            id:crypto.randomUUID(), parentId:target, data:typeId ? {nodeKind:'block',typeId} : undefined,
        })
        projectSharedPayload(child, sharedPayload(item.node, 'preview', item.shareStyle), item.shareStyle)
        if (mode !== 'copy') child.data = {...child.data, shared:binding(item, mode)}
        store.recordHistory()
        node.children.push(child)
        node.isExpanded = true
        selected = child.id
    } else {
        const {item} = action
        if (!current || current.id !== item.id || !!current.shareStyle !== item.shareStyle ||
            current.mode !== (action.kind === 'pin' ? 'follow' : 'pinned')) {
            throw new Error('绑定已变更，请重新打开共享实例')
        }
        const content = sharedPayload(item.node, 'preview', item.shareStyle)
        if (action.kind === 'pin') {
            if (JSON.stringify(sharedPayload(node,'preview',item.shareStyle)) !== JSON.stringify(content)) {
                throw new Error('当前内容与公共版本不一致，请先保存或刷新导图再固定')
            }
            store.recordHistory()
            node.data!.shared = binding(item, 'pinned')
        } else {
            if (!canRejoin(store)) throw new Error('请先保存当前导图并处理冲突，再跟随最新版本')
            // Project into a temporary occurrence so a rejected update never changes history.
            const apply = projectOccurrence(node, content, item.shareStyle)
            store.recordHistory()
            apply()
            node.data = {...node.data, shared:binding(item, 'follow')}
        }
    }
    store.document.updatedAt = Date.now()
    store.selectNode(selected)
}
