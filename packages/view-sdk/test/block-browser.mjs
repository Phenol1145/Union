// Browser-only test entry. The standalone plugin uses none of these imports.
import { BlockRegistry } from '@uni/presentation'
import { ViewHost } from '../dist/index.js'

export function scenario(manifest, source) {
  const host = new ViewHost()
  const target = document.querySelector('main')
  const { id, version, sha256 } = manifest
  const registry = new BlockRegistry([{ id, version, kind: 'code', targets: ['preview'] }])
  const scope = { documentId: 'first', revision: '1', generation: 2 }
  const schema = { workspace: 'HOST_ONLY', id: 'Code', revision: '1' }
  const snapshot = {
    schema, dependencies: [], origin: { target: { ...schema, id: 'file' }, selection: { kind: 'object' } },
    content: { v: 1, kind: 'block', block: {
      kind: 'code', language: 'html', source: '  <script>throw Error("unsafe")</script>\r\n\r\n',
    } },
  }
  const events = []
  const errors = []
  let ctrl = new AbortController()
  const options = {
    registry, source, manifest, snapshot, scope, current: () => scope,
    approval: { id, version, sha256, apiVersion: 2, input: 'code.v2', allow: ['selection.emit'] },
    onProposal: value => events.push(value),
    onError: error => errors.push(error.message),
  }

  async function mount(instrumented = false) {
    ctrl = new AbortController()
    const config = { ...options, signal: ctrl.signal }
    if (instrumented) {
      // A separate trusted test bundle attempts a late event from its release handler.
      config.source = source + `
        const mount = window.mountUnionView
        window.mountUnionView = (root, input, api) => {
          if (Object.keys(api).join() !== 'select' || !Object.isFrozen(input) ||
              JSON.stringify(input).includes('HOST_ONLY')) throw Error('unexpected guest access')
          const stop = mount(root, input, api)
          return () => { api.select('block'); stop() }
        }`
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(config.source))
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
      config.manifest = { ...manifest, sha256: hash }
      config.approval = { ...options.approval, sha256: hash }
    }
    const pending = host.mountBlock(target, config)
    // Mutation in the host during lazy loading must not change what was approved.
    const original = snapshot.content.block.source
    snapshot.content.block.source = 'UNSELECTED'
    try { await pending } finally { snapshot.content.block.source = original }
  }
  return {
    scope, events, errors, mount,
    abort() { ctrl.abort() },
    unmount() { return host.unmount(id) },
    async cancelPending() {
      const pending = mount()
      await host.unmount(id)
      return pending.then(() => 'unexpected success', e => e.message)
    },
  }
}
