import type { Table } from 'dexie'
import { ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'

// A document gets an immutable baseline when its editor loads. A transaction
// checks that exact snapshot in IndexedDB before replacing/deleting it. This
// works across independent tabs, including writes in the same millisecond.
type Item = { id: string }
type Recovery = { key: string; message: string; data: string }
const baseline = new Map<string, string>()
const pending = new Map<string, Promise<void>>()
const windowId = uuidv4()
let prefix = ''
export const workbenchDrafts = ref<Recovery[]>([])

export function loadWorkbenchDrafts(workspaceId: string) {
  prefix = `union:workbench:draft:v1:${encodeURIComponent(workspaceId)}:`
  workbenchDrafts.value = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const data = localStorage.getItem(key)
      if (data) workbenchDrafts.value.push({ key, data, message: '有未提交的本地草稿，请导出核对。' })
    }
  } catch { /* The transaction can still succeed without the recovery journal. */ }
}

export function dismissWorkbenchDraft(key: string) {
  localStorage.removeItem(key)
  workbenchDrafts.value = workbenchDrafts.value.filter(d => d.key !== key)
}

export function rememberWorkbenchItems<T extends Item>(table: Table<T, string>, items: T[]) {
  for (const item of items) {
    const key = JSON.stringify([table.name, item.id])
    if (!pending.has(key)) baseline.set(key, JSON.stringify(item))
  }
}

export function writeWorkbenchItem<T extends Item>(table: Table<T, string>, item: T, remove = false): Promise<void> {
  const id = item.id
  const key = JSON.stringify([table.name, id])
  const draftKey = prefix + windowId + ':' + key
  const data = JSON.stringify(item)
  let journaled = false
  if (!remove) {
    try {
      localStorage.setItem(draftKey, data)
      journaled = true
    } catch { /* A quota error is reported below if the primary write also fails. */ }
  }
  const previous = pending.get(key)
  const save = async () => {
    try {
      await table.db.transaction('rw', table, async () => {
        const stored = JSON.stringify(await table.get(id))
        if (stored !== baseline.get(key) && (remove || stored !== data)) {
          throw new Error('REVISION_CONFLICT · 修订冲突，其他窗口的修改未被覆盖。')
        }
        if (remove) await table.delete(id)
        else await table.put(JSON.parse(data))
      })
      if (remove) baseline.delete(key)
      else baseline.set(key, data)
      if (journaled && localStorage.getItem(draftKey) === data) dismissWorkbenchDraft(draftKey)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const message = detail + (remove ? ' 删除未完成。' : journaled ? ' 已保留本地草稿。' : ' 保存失败，请立即导出本窗口草稿。')
      const drafts = workbenchDrafts.value.filter(d => d.key !== draftKey)
      workbenchDrafts.value = [...drafts, { key: draftKey, data, message }]
      throw error
    }
  }
  const task = (previous ?? Promise.resolve()).then(save, save)
  pending.set(key, task)
  const done = () => { if (pending.get(key) === task) pending.delete(key) }
  task.then(done, done)
  return task
}

export async function waitForWorkbenchWrites() {
  while (pending.size) await Promise.allSettled([...pending.values()])
}
