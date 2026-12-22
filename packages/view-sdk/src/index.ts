import { authorizeView, validateBlockManifest, record, validateInput, type Approval, type Edit, type Selection,
  type TaskState, type ViewInput } from './contracts.js'
import { isolatedFrame } from './frame.js'

import type { BlockMountOptions, prepareBlock } from './blocks.js'
export type { BlockMountOptions, BlockScope, BlockPayload, BlockApi } from './blocks.js'
export * from './contracts.js'
export * from './dynamicPackage.js'

export interface MountOptions {
  manifest: unknown
  source: string
  approval: Approval
  input: ViewInput
  /** A selection is an intent, never a write authorization. */
  onSelection?: (selection: Selection) => void
  /** Untrusted draft only. Invalidate any prior preview and require fresh confirmation. */
  onEdit?: (edit: Edit) => void
  /** Scoped by the host to one task. The returned function detaches the listener only. */
  observeTask?: (listener: (state: TaskState) => void) => () => void
  onError?: (error: Error) => void
}
export interface MountedView {
  readonly id: string
  dispose(): Promise<void>
}

type Transport = {
  id: string
  source: string
  onError?: (error: Error) => void
} & (
  | { version: 1; input: ViewInput; grants: Set<string>; onSelection?: MountOptions['onSelection'];
      onEdit?: MountOptions['onEdit']; observeTask?: MountOptions['observeTask'] }
  | { version: 2; session: Awaited<ReturnType<typeof prepareBlock>>; signal: AbortSignal }
)

/** One registry per workbench. Identify callers by their channel, never by message fields. */
export class ViewHost {
  readonly #active = new Map<string, MountedView>()

  readonly #pending = new Map<string, symbol>()

  async mountBlock(target: HTMLElement, options: BlockMountOptions): Promise<MountedView> {
    const manifest = validateBlockManifest(options.manifest)
    const { id } = manifest
    if (this.#active.has(id) || this.#pending.has(id)) throw new Error('DUPLICATE_ID')
    const token = Symbol()
    this.#pending.set(id, token)
    try {
      const { source, onError, signal } = options
      // Capture data and approval before loading the renderer or checking its digest.
      const captured = {
        ...options, source, signal, manifest, scope: { ...options.scope },
        approval: structuredClone(options.approval), snapshot: structuredClone(options.snapshot),
        choice: options.choice && { ...options.choice },
      }
      // Keep the original catalog entry loadable as browser-native modules without a bundler.
      const { prepareBlock } = await import('./blocks.js')
      const session = await prepareBlock(captured)
      if (this.#pending.get(id) !== token) throw new Error('MOUNT_CANCELLED')
      session.assertLive()
      return this.#open(target, { id, source, onError, version: 2, session, signal })
    } finally {
      if (this.#pending.get(id) === token) this.#pending.delete(id)
    }
  }

  async mount(target: HTMLElement, options: MountOptions): Promise<MountedView> {
    const { source, approval, onSelection, onEdit, observeTask, onError } = options
    const input = validateInput(options.input)
    const manifest = await authorizeView(options.manifest, source, approval)
    if (this.#active.has(manifest.id) || this.#pending.has(manifest.id)) throw new Error('DUPLICATE_ID')
    const grants = new Set(manifest.capabilities)
    if ((grants.has('selection.emit') && !onSelection) || (grants.has('edit.emit') && !onEdit) ||
        (grants.has('task.observe') && !observeTask)) {
      throw new Error('MISSING_CAPABILITY_HANDLER')
    }
    return this.#open(target, { id: manifest.id, version: 1, source, input, grants, onSelection, onEdit, observeTask, onError })
  }

  #open(target: HTMLElement, config: Transport): Promise<MountedView> {
    const { id, source, onError } = config
    if (!target.isConnected) throw new Error('DETACHED_TARGET')
    return new Promise<MountedView>((resolve, reject) => {
      const frame = isolatedFrame()
      frame.title = id
      const { port1: port, port2: guest } = new MessageChannel()
      const handle: MountedView = { id, dispose }
      let loaded = false
      let ready = false
      let closed = false
      let selected: string | undefined
      let unwatch: (() => void) | undefined
      let timer = window.setTimeout(() => fail('MOUNT_TIMEOUT'), 5000)
      let complete!: () => void
      const done = new Promise<void>(resolve => { complete = resolve })

      const finish = () => {
        if (this.#active.get(id) !== handle) return
        clearTimeout(timer)
        port.close()
        if (!loaded) guest.close()
        frame.remove()
        this.#active.delete(id)
        complete()
      }
      const detach = () => {
        const release = unwatch
        unwatch = undefined
        try { release?.() } catch { onError?.(new Error('RELEASE_FAILED')) }
      }
      const revoke = () => { void dispose() }
      function dispose(): Promise<void> {
        if (closed) return done
        closed = true
        if (config.version === 2) config.signal.removeEventListener('abort', revoke)
        clearTimeout(timer)
        if (!ready) reject(new Error('MOUNT_CANCELLED'))
        frame.hidden = true
        // Authority ends immediately, even when guest cleanup never returns.
        try { detach() } finally {
          if (ready) {
            timer = window.setTimeout(finish, 150)
            port.postMessage({ kind: 'dispose' })
          } else finish()
        }
        return done
      }
      function fail(code: string) {
        if (closed) return
        const error = new Error(code)
        if (!ready) reject(error)
        void dispose()
        onError?.(error)
      }

      port.onmessageerror = () => fail('INVALID_MESSAGE')
      port.onmessage = ({ data, ports }) => {
        if (closed) {
          if (data?.kind === 'disposed') finish()
          return
        }
        if (ports.length) return fail('INVALID_MESSAGE')
        try {
          if (!target.isConnected || frame.parentElement !== target) return fail('DETACHED_TARGET')
          if (config.version === 2) {
            try { config.session.assertLive() } catch { return fail('STALE_SESSION') }
          }
          if (record(data, ['kind']) && data.kind === 'ready') {
            if (ready) return fail('INVALID_MESSAGE')
            clearTimeout(timer)
            ready = true
            resolve(handle)
            return
          }
          if (record(data, ['kind']) && data.kind === 'failed') return fail('MOUNT_FAILED')
          if (config.version === 2) {
            if (!ready) return fail('VIEW_NOT_READY')
            try { config.session.receive(data) } catch (error) {
              const code = error instanceof Error ? error.message : ''
              fail(['STALE_SESSION', 'CAPABILITY_DENIED', 'INVALID_MESSAGE', 'INVALID_SELECTION'].includes(code)
                ? code : 'HOST_HANDLER_FAILED')
            }
            return
          }
          const { input, grants, onSelection, onEdit, observeTask } = config
          if (record(data, ['kind', 'id']) && data.kind === 'select') {
            if (!grants.has('selection.emit')) return fail('CAPABILITY_DENIED')
            const item = input.items.find(item => item.id === data.id)
            if (!item) return fail('INVALID_SELECTION')
            if (!ready) return fail('VIEW_NOT_READY')
            selected = item.id
            onSelection!({ id: item.id })
            return
          }
          if (record(data, ['kind', 'id', 'text']) && data.kind === 'edit') {
            if (!grants.has('edit.emit')) return fail('CAPABILITY_DENIED')
            if (!ready) return fail('VIEW_NOT_READY')
            if (!selected || selected !== data.id || typeof data.text !== 'string' || data.text.length > 2048) {
              return fail('INVALID_EDIT')
            }
            onEdit!({ id: selected, text: data.text })
            return
          }
          if (!record(data, ['kind'])) return fail('INVALID_MESSAGE')
          switch (data.kind) {
            case 'watch':
              if (!grants.has('task.observe')) return fail('CAPABILITY_DENIED')
              unwatch ??= observeTask!(state => {
                if (!closed && ['queued', 'running', 'completed', 'failed', 'cancelled'].includes(state)) {
                  port.postMessage({ kind: 'task', state })
                }
              })
              // The host may revoke the view synchronously during subscription.
              if (closed) detach()
              return
            case 'unwatch':
              if (!grants.has('task.observe')) return fail('CAPABILITY_DENIED')
              detach()
              return
            default:
              fail('INVALID_MESSAGE')
          }
        } catch { fail('HOST_HANDLER_FAILED') }
      }
      frame.onload = () => {
        if (closed) return
        if (loaded || !frame.contentWindow) return fail('UNEXPECTED_NAVIGATION')
        // The sandbox has an opaque origin. Only this window receives the private channel.
        if (!target.isConnected || frame.parentElement !== target) return fail('DETACHED_TARGET')
        if (config.version === 2) {
          try { config.session.assertLive() } catch { return fail('STALE_SESSION') }
          const { input, manifest } = config.session
          frame.contentWindow.postMessage({ source, input, capabilities: manifest.capabilities }, '*', [guest])
        } else {
          frame.contentWindow.postMessage({ source, input: config.input }, '*', [guest])
        }
        loaded = true
      }
      this.#active.set(id, handle)
      if (config.version === 2) config.signal.addEventListener('abort', revoke, { once: true })
      try { target.append(frame) } catch { fail('MOUNT_FAILED') }
    })
  }

  async unmount(id: string): Promise<void> {
    this.#pending.delete(id)
    await this.#active.get(id)?.dispose()
  }
}
