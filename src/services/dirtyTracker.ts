import { shallowReactive } from 'vue'
import type { AnyDocument } from '@/types'
import { isMindMapDocument } from '@/types'

/**
 * 脏检查：同一文档内容与上次保存时一致则跳过写入。
 *
 * - key 计算在 normalize 之后、updatedAt 赋值之前语义下进行（updatedAt 归零），
 *   因此“只是重新保存一遍”不会产生写盘 / git 噪音
 * - get/getAll 读到即 markSaved（磁盘状态 = 刚读到的内容）；
 *   打开未编辑的文档不会再触发无意义写入
 * - delete 后 forget，防止 id 复用时误判干净
 */

export interface DirtyTracker {
    isDirty(doc: AnyDocument): boolean
    markSaved(doc: AnyDocument): void
    forget(id: string): void
    renameDoc(doc: AnyDocument, newName: string): void
    renamePath(oldPath: string, newPath: string): void
}

export function documentKey(doc: AnyDocument): string {
    return JSON.stringify({ ...doc, updatedAt: 0 })
}

export function createDirtyTracker(): DirtyTracker {
    const lastSaved = shallowReactive(new Map<string, string>())
    const pathMap = new Map<string, string>()

    return {
        isDirty(doc) {
            return lastSaved.get(doc.id) !== documentKey(doc)
        },
        markSaved(doc) {
            lastSaved.set(doc.id, documentKey(doc))
        },
        forget(id) {
            lastSaved.delete(id)
        },
        renameDoc(doc, newName) {
            doc.name = newName
            if (isMindMapDocument(doc) && doc.root) {
                doc.root.text = newName
            }
            lastSaved.set(doc.id, documentKey(doc))
        },
        renamePath(oldPath: string, newPath: string) {
            const val = pathMap.get(oldPath)
            if (val !== undefined) {
                pathMap.delete(oldPath)
                pathMap.set(newPath, val)
            }
        },
    }
}
