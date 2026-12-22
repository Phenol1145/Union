// External dynamic subplugin view built outside the Union host.
// Uses only standard DOM Web APIs and host-granted restricted operations.
window.mountUnionView = (root, input, api) => {
  const style = document.createElement('style')
  style.textContent = `
    * { box-sizing: border-box }
    body { margin: 12px; color: #172b46; font: 13px/1.5 system-ui, sans-serif }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px }
    h2 { margin: 0; font-size: 14px }
    .controls { display: grid; gap: 6px; margin-bottom: 8px }
    input, textarea, button { border: 1px solid #cad6e3; border-radius: 6px; font: inherit; padding: 5px 8px }
    section { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 }
    button { background: #eff6ff; color: #16499c; cursor: pointer }
    button[aria-pressed=true] { background: #16499c; color: #fff; border-color: #16499c }
    output { display: block; margin-top: 6px; font-size: 12px; color: #465872 }
  `
  const header = document.createElement('header')
  const heading = document.createElement('h2')
  heading.textContent = `${input.title} (${input.items.length})`
  const notifyBtn = document.createElement('button')
  notifyBtn.type = 'button'
  notifyBtn.textContent = 'Notify Host'
  header.append(heading, notifyBtn)

  const controls = document.createElement('div')
  controls.className = 'controls'
  const filterInput = document.createElement('input')
  filterInput.type = 'search'
  filterInput.placeholder = 'Filter visible selection'
  filterInput.setAttribute('aria-label', 'Filter visible selection')

  const draftInput = document.createElement('input')
  draftInput.type = 'text'
  draftInput.placeholder = 'Propose label edit for selected item'
  draftInput.setAttribute('aria-label', 'Propose label edit')
  const proposeBtn = document.createElement('button')
  proposeBtn.type = 'button'
  proposeBtn.textContent = 'Propose Edit'
  controls.append(filterInput, draftInput, proposeBtn)

  const list = document.createElement('section')
  list.setAttribute('aria-label', 'Visible selection items')
  const status = document.createElement('output')

  let selectedId = null

  function renderList() {
    const q = filterInput.value.trim().toLowerCase()
    list.replaceChildren()
    for (const item of input.items) {
      const label = String(item.label ?? '')
      if (q && !label.toLowerCase().includes(q) && !String(item.id).toLowerCase().includes(q)) continue
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      btn.setAttribute('aria-pressed', String(item.id === selectedId))
      btn.onclick = () => {
        selectedId = item.id
        renderList()
        api.select?.(item.id)
      }
      list.append(btn)
    }
    if (!list.childElementCount) {
      list.textContent = 'No matching items'
    }
  }

  function onPropose() {
    if (!selectedId) {
      api.notify?.('warning', 'Select an item before proposing an edit')
      return
    }
    if (typeof api.proposeEdit === 'function') {
      api.proposeEdit(selectedId, draftInput.value)
    } else if (typeof api.edit === 'function') {
      api.edit(selectedId, draftInput.value)
    }
  }

  function onNotify() {
    api.notify?.('info', selectedId ? `Active item: ${selectedId}` : 'Dynamic view active')
  }

  filterInput.addEventListener('input', renderList)
  proposeBtn.addEventListener('click', onPropose)
  notifyBtn.addEventListener('click', onNotify)
  root.setAttribute('aria-label', input.title)
  root.append(style, header, controls, list, status)
  renderList()

  api.render?.('ready', input.title)

  const unsubscribe = typeof api.observeTask === 'function'
    ? api.observeTask(taskState => { status.textContent = `Task: ${taskState}` })
    : () => {}

  return () => {
    unsubscribe()
    filterInput.removeEventListener('input', renderList)
    proposeBtn.removeEventListener('click', onPropose)
    notifyBtn.removeEventListener('click', onNotify)
    root.replaceChildren()
  }
}
