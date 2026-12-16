import { authorizeView, record, validateInput, type Approval, type Selection,
  type TaskState, type ViewInput } from './contracts.js'
import { isolatedFrame } from './frame.js'

export * from './contracts.js'

export interface MountOptions {
  manifest: unknown
  source: string
  approval: Approval
  input: ViewInput
  /** A selection is an intent, never a write authorization. */
  onSelection?: (selection: Selection) => void
  /** Scoped by the host to one task. The returned function detaches the listener only. */
  observeTask?: (listener: (state: TaskState) => void) => () => void
  onError?: (error: Error) => void
}
export interface MountedView {
  readonly id: string
  dispose(): Promise<void>
}

/** One registry per workbench. Identify callers by their channel, never by message fields. */
export class ViewHost {
  readonly #active = new Map<string, MountedView>()

  async mount(target: HTMLElement, options: MountOptions): Promise<MountedView> {
    const { source, approval, onSelection, observeTask, onError } = options
    const input = validateInput(options.input)
    const manifest = await authorizeView(options.manifest, source, approval)
    if (this.#active.has(manifest.id)) throw new Error('DUPLICATE_ID')
    const grants = new Set(manifest.capabilities)
    if ((grants.has('selection.emit') && !onSelection) || (grants.has('task.observe') && !observeTask)) {
      throw new Error('MISSING_CAPABILITY_HANDLER')
    }
    if (!target.isConnected) throw new Error('DETACHED_TARGET')
    return new Promise<MountedView>((resolve, reject) => {
      const frame = isolatedFrame()
      frame.title = manifest.id
      const { port1: port, port2: guest } = new MessageChannel()
      const handle: MountedView = { id: manifest.id, dispose }
      let loaded = false
      let ready = false
      let closed = false
      let unwatch: (() => void) | undefined
      let timer = window.setTimeout(() => fail('MOUNT_TIMEOUT'), 5000)
      let complete!: () => void
      const done = new Promise<void>(resolve => { complete = resolve })

      const finish = () => {
        if (this.#active.get(manifest.id) !== handle) return
        clearTimeout(timer)
        port.close()
        if (!loaded) guest.close()
        frame.remove()
        this.#active.delete(manifest.id)
        complete()
      }
      const detach = () => {
        const release = unwatch
        unwatch = undefined
        try { release?.() } catch { onError?.(new Error('RELEASE_FAILED')) }
      }
      function dispose(): Promise<void> {
        if (closed) return done
        closed = true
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
          if (record(data, ['kind', 'id']) && data.kind === 'select') {
            if (!grants.has('selection.emit')) return fail('CAPABILITY_DENIED')
            const item = input.items.find(item => item.id === data.id)
            if (!item) return fail('INVALID_SELECTION')
            if (!ready) return fail('VIEW_NOT_READY')
            onSelection!({ id: item.id })
            return
          }
          if (!record(data, ['kind'])) return fail('INVALID_MESSAGE')
          switch (data.kind) {
            case 'ready':
              if (ready) return fail('INVALID_MESSAGE')
              clearTimeout(timer)
              ready = true
              resolve(handle)
              return
            case 'failed':
              return fail('MOUNT_FAILED')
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
        frame.contentWindow.postMessage({ source, input }, '*', [guest])
        loaded = true
      }
      this.#active.set(manifest.id, handle)
      try { target.append(frame) } catch { fail('MOUNT_FAILED') }
    })
  }

  async unmount(id: string): Promise<void> {
    await this.#active.get(id)?.dispose()
  }
}
