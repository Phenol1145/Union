// Static bootstrap only. Plugin code and catalog values never enter an HTML template.
export function isolatedFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.allow = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
  // srcdoc inherits the enclosing Webview's CSP, including its per-document nonce.
  const inherited = document.querySelector('meta[name="union-view-nonce"]')?.getAttribute('content')
  const nonce = inherited && /^[A-Za-z0-9+/_-]{22,128}={0,2}$/.test(inherited)
    ? inherited : crypto.randomUUID().replace(/-/g, '')
  frame.srcdoc = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<body><main></main>
<script nonce="${nonce}">
(() => {
  const nonce = document.currentScript.nonce
  window.addEventListener('message', function init(event) {
    if (event.source !== parent || event.ports.length !== 1) return
    window.removeEventListener('message', init)
    const port = event.ports[0]
    const { source, input, capabilities } = event.data
    const listeners = new Set()
    let release
    // Version two exposes only the methods explicitly granted to this bundle.
    const methods = {}
    if (capabilities) {
      for (const [cap, kind] of [
        ['selection.emit', 'select'], ['edit.propose', 'proposeEdit'], ['action.request', 'requestAction']
      ]) {
        if (capabilities.includes(cap)) methods[kind] = key => port.postMessage({ kind, key })
      }
      function freeze(value) {
        if (value && typeof value === 'object') {
          Object.values(value).forEach(freeze)
          Object.freeze(value)
        }
      }
      freeze(input)
    }
    const api = Object.freeze(capabilities ? methods : {
      select(id) { port.postMessage({ kind: 'select', id }) },
      edit(id, text) { port.postMessage({ kind: 'edit', id, text }) },
      observeTask(listener) {
        if (!listeners.size) port.postMessage({ kind: 'watch' })
        listeners.add(listener)
        return () => {
          if (listeners.delete(listener) && !listeners.size) port.postMessage({ kind: 'unwatch' })
        }
      }
    })
    port.onmessage = ({ data }) => {
      if (data.kind === 'task') {
        for (const listener of listeners) listener(data.state)
      } else if (data.kind === 'dispose') {
        try { release?.() } finally {
          listeners.clear()
          port.postMessage({ kind: 'disposed' })
          port.close()
        }
      }
    }
    try {
      const script = document.createElement('script')
      script.nonce = nonce
      script.textContent = source
      document.body.append(script)
      release = window.mountUnionView(document.querySelector('main'), input, api)
      if (typeof release !== 'function') throw new Error()
      port.postMessage({ kind: 'ready' })
    } catch {
      port.postMessage({ kind: 'failed' })
    }
  })
})()
</script>`
  return frame
}
