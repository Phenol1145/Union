/**
 * 画布宿主适配器：把原子元语映射到 mapStore / 画布能力。
 *
 * MindMapCanvas 挂载时调用 registerUnikeysAdapters 注入画布本地
 * 能力（进入编辑 / 子树选择 / 状态栏提示）；本模块只依赖 mapStore。
 */

import type { UnikeysHost } from './engine'
import type { UnikeysActionStep } from './schema'
import { useMapStore } from '@/stores/mapStore'
import { setKeymapMessage } from '@/services/keymap'

export interface UnikeysCanvasAdapters {
    /** edit.begin：进入当前节点编辑 */
    beginEdit(nodeId: string): void
    /** cursor.selectSubtree：画布树选择（a 键语义） */
    selectSubtree(nodeId: string): void
    /** cursor.clear：退出到观察模式 */
    clearFocus(): void
}

let adapters: UnikeysCanvasAdapters | null = null

export function registerUnikeysAdapters(canvasAdapters: UnikeysCanvasAdapters): void {
    adapters = canvasAdapters
}

export function createMapStoreHost(): UnikeysHost {
    return {
        enterBuiltin(mode) {
            // 引擎退出模式后的回落：observe 清选中；layout 保持
            if (mode === 'observe') adapters?.clearFocus()
        },

        exec(step: UnikeysActionStep) {
            const store = useMapStore()
            const focusedId = store.focusedId
            const node = focusedId ? store.findNode(focusedId) : null

            switch (step.op) {
                case 'tree.insertChild':
                    if (focusedId) store.addChild(focusedId, typeof step.args?.text === 'string' ? step.args.text : '新节点')
                    break
                case 'tree.insertSibling':
                    if (focusedId && node?.parentId) store.addSibling(focusedId, typeof step.args?.text === 'string' ? step.args.text : '新节点')
                    else if (focusedId) store.addChild(focusedId, typeof step.args?.text === 'string' ? step.args.text : '新节点')
                    break
                case 'tree.delete':
                    if (focusedId && node?.parentId) store.deleteNode(focusedId)
                    else setKeymapMessage('根节点不能删除')
                    break
                case 'tree.toggleFold':
                    if (focusedId) store.toggleExpand(focusedId)
                    break
                case 'tree.expand':
                case 'tree.collapse': {
                    if (!focusedId) break
                    const current = store.findNode(focusedId)
                    if (current && current.children.length > 0) {
                        const expand = step.op === 'tree.expand'
                        if (current.isExpanded !== expand) store.toggleExpand(focusedId)
                    }
                    break
                }
                case 'tree.promote': {
                    if (!focusedId || !node?.parentId) {
                        setKeymapMessage(node ? '根节点不能提升' : '没有选中节点')
                        break
                    }
                    const parent = store.findNode(node.parentId)
                    if (!parent?.parentId) {
                        setKeymapMessage('已在顶层，不能提升')
                        break
                    }
                    const grand = store.findNode(parent.parentId)
                    if (!grand) break
                    const parentIndex = grand.children.findIndex(c => c.id === parent.id)
                    store.moveNode(focusedId, grand.id, parentIndex + 1)
                    break
                }
                case 'tree.demote': {
                    if (!focusedId || !node?.parentId) break
                    const parent = store.findNode(node.parentId)
                    if (!parent) break
                    const index = parent.children.findIndex(c => c.id === focusedId)
                    if (index <= 0) {
                        setKeymapMessage('没有前一同级，不能降低')
                        break
                    }
                    const prev = parent.children[index - 1]
                    store.moveNode(focusedId, prev.id)
                    break
                }
                case 'cursor.parent':
                    store.navigateToParent()
                    break
                case 'cursor.child':
                    store.navigateToChild()
                    break
                case 'cursor.prev':
                    store.navigateToPrevSibling()
                    break
                case 'cursor.next':
                    store.navigateToNextSibling()
                    break
                case 'cursor.root':
                    store.selectNode(store.document.root.id)
                    break
                case 'cursor.selectSubtree':
                    if (focusedId) adapters?.selectSubtree(focusedId)
                    break
                case 'cursor.clear':
                    adapters?.clearFocus()
                    break
                case 'edit.begin':
                    if (focusedId) adapters?.beginEdit(focusedId)
                    break
                case 'mode.echo':
                    setKeymapMessage(String(step.args?.text ?? ''))
                    break
                case 'cmd.app':
                    window.dispatchEvent(new CustomEvent('onelook:command', {
                        detail: { action: String(step.args?.action ?? ''), payload: step.args?.payload },
                    }))
                    break
                default:
                    setKeymapMessage(`画布不支持元语 ${step.op}`)
            }
        },
    }
}
