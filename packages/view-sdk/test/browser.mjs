async ([json, source]) => {
  const { ViewHost } = await import('/index.js')
  const checks = []
  const check = (condition, name) => {
    if (!condition) throw new Error(name)
    checks.push(name)
  }
  const rejects = async (promise, code) => {
    const result = await promise.then(() => 'unexpected success', error => error.message)
    check(result === code, code + ' (got ' + result + ')')
  }
  const waitFor = async predicate => {
    const start = Date.now()
    while (!predicate()) {
      if (Date.now() - start > 2000) throw new Error('Timed out: ' + predicate)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const root = document.querySelector('main')
  const host = new ViewHost()
  const manifest = JSON.parse(json)
  const observers = new Set()
  const selections = []
  const failures = []
  const options = {
    manifest, source,
    // Synthetic install policy. Real deployments pin a digest after independent approval.
    approval: { id: 'org.union.hello-view', version: '1.0.0', sha256: manifest.sha256,
      allow: ['task.observe', 'selection.emit'] },
    input: { title: 'Example', items: [{ id: 'x', label: 'One' }, { id: 'y', label: 'Two' }] },
    onSelection: output => selections.push(output),
    observeTask: listener => {
      observers.add(listener)
      return () => observers.delete(listener)
    },
    onError: error => failures.push(error.message),
  }
  const first = await host.mount(root, options)
  check(root.children.length === 1 && observers.size === 1, 'mounted once')
  const frame = root.firstElementChild
  check(frame.sandbox.value === 'allow-scripts' && frame.contentDocument === null, 'opaque sandbox')
  await rejects(host.mount(root, options), 'DUPLICATE_ID')
  window.postMessage({ kind: 'select', id: 'x' }, '*')
  await new Promise(resolve => setTimeout(resolve, 30))
  check(!selections.length, 'ambient messages rejected')
  for (const listener of observers) listener('running')
  await Promise.all([first.dispose(), first.dispose()])
  check(!observers.size && !root.children.length, 'idempotent teardown')
  let complete
  let completed = false
  const job = new Promise(resolve => { complete = resolve }).then(() => {
    completed = true
    for (const listener of observers) listener('completed')
  })
  const second = await host.mount(root, options)
  check(observers.size === 1, 'remount once')
  await host.unmount(second.id)
  check(!completed && !observers.size, 'detach while task is running')
  complete()
  await job
  check(completed && !observers.size && !root.children.length, 'no task cancellation')
  check(!failures.length, 'normal lifecycle clean')

  async function custom(body, capabilities) {
    const source = 'window.mountUnionView = (root, input, api) => {' + body + '}'
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
    const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
    const manifest = { ...options.manifest, sha256, capabilities }
    const approval = { ...options.approval, sha256 }
    return host.mount(root, { ...options, source, manifest, approval })
  }
  await rejects(custom('api.select("x"); return () => {}', []), 'CAPABILITY_DENIED')
  await rejects(custom('api.observeTask(() => {}); return () => {}', []), 'CAPABILITY_DENIED')
  await rejects(custom('api.select("out-of-scope"); return () => {}', ['selection.emit']), 'INVALID_SELECTION')
  await rejects(custom('api.observeTask(() => {}); throw Error()', ['task.observe']), 'MOUNT_FAILED')
  await rejects(custom('api.select("x"); throw Error()', ['selection.emit']), 'VIEW_NOT_READY')
  check(!selections.length && !root.children.length && !observers.size, 'denied calls have no effect')
  await rejects(host.mount(root, { ...options, observeTask(listener) {
    observers.add(listener)
    void host.unmount(manifest.id)
    return () => observers.delete(listener)
  } }), 'MOUNT_CANCELLED')
  check(!observers.size && !root.children.length, 'revoke during subscription')
  const third = await custom(`
    let blocked = false
    try { void parent.document.body } catch { blocked = true }
    const stop = api.observeTask(status => {
      if (blocked && status === 'running') api.select(input.items[0].id)
    })
    return () => { api.select('y'); stop() }
  `, ['task.observe', 'selection.emit'])
  for (const listener of observers) listener('running')
  await waitFor(() => selections.length)
  await third.dispose()
  check(JSON.stringify(selections) === '[{"id":"x"}]', 'bounded output and revocation')
  check(!observers.size && !root.children.length, 'final cleanup')
  return checks
}
