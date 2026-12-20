import { ref, watch } from 'vue'
import { validateInput, validateManifest, verifySource, ViewHost, type TaskState, type ViewInput, type ViewManifest } from '../../packages/view-sdk/src/index'

export const viewHost = new ViewHost()

export async function inspectViewFiles(files: File[]) {
  const metadata = files.find(file => file.name === 'manifest.json')
  if (files.length !== 2 || !metadata || metadata.size > 16384) throw new Error('INVALID_FILES')
  const decode = async (file: File) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  const manifest = validateManifest(JSON.parse(await decode(metadata)))
  const entry = files.find(file => file.name === manifest.entry)
  if (!entry || entry.size > 2_000_000) throw new Error('INVALID_FILES')
  const source = await decode(entry)
  await verifySource(source, manifest.sha256)
  return { manifest, source }
}

// The guest receives IDs and labels only. Preview content stays in the host.
export const samples = [
  { id: 'map', label: '一目导图', text: '将一个主题拆成分支，在独立导图中整理思路。' },
  { id: 'notes', label: '研究笔记', text: '摘录文献中的一段文字，记录出处和待验证的问题。' },
]
export const sampleStatus = ref<TaskState>('queued')
export const sampleHashes = ref<Record<string, string>>({})
export const observers = ref(0)

// Owned by the shell. Releasing the view only detaches its subscription.
export async function buildSampleIndex() {
  if (sampleStatus.value === 'running') return
  sampleStatus.value = 'running'
  try {
    const hashes = await Promise.all(samples.map(async ({ id, text }) => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
      return [id, Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')]
    }))
    sampleHashes.value = Object.fromEntries(hashes)
    sampleStatus.value = 'completed'
  } catch {
    sampleStatus.value = 'failed'
  }
}

export function observeIndex(listener: (status: TaskState) => void) {
  const stop = watch(sampleStatus, listener, { immediate: true, flush: 'sync' })
  observers.value++
  let detached = false
  return () => {
    if (detached) return
    detached = true
    stop()
    observers.value--
  }
}

export type ViewContext = 'sample' | 'cell' | 'node'

export function prepareViewInput(context: ViewContext, items: ViewInput['items']) {
  const title = { sample: '示例目录', cell: 'UniStorage · 术语', node: 'UniMap · 节点' }[context]
  try {
    return validateInput({ title, items: items.map(({ id, label }) => ({ id, label })) })
  } catch {
    // Oversized catalogs and text remain fully usable in the trusted built-in view.
    return null
  }
}

export function viewSupports(context: ViewContext, manifest: ViewManifest) {
  const { capabilities, output } = manifest
  return capabilities.includes('selection.emit')
    && (context === 'sample' || !capabilities.includes('task.observe'))
    && output === (context === 'node' ? 'edit.v1' : 'selection.v1')
}
