// Propose edits to one host-supplied node. Only the host can preview and confirm a write.
window.mountUnionView = (root, input, api) => {
  const style = document.createElement('style')
  style.textContent = `
    * { box-sizing: border-box }
    body { margin: 0; background: white; color: #172b46; font: 13px/1.45 system-ui, sans-serif }
    main { height: 100vh; display: grid; grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(54px, 1fr) auto minmax(66px, 1.1fr) auto; gap: 5px; padding: 10px }
    header, label { display: flex; justify-content: space-between; gap: 8px; font-weight: 600 }
    section { overflow: auto }
    button, textarea { width: 100%; font: inherit; color: inherit; border: 1px solid #cad6e3; border-radius: 6px }
    button { display: flex; text-align: left; gap: 8px; padding: 4px 8px; background: white;
      border-color: transparent; cursor: pointer }
    button:hover { background: #f1f6fc }
    button[aria-pressed=true] { color: #123d94; border-color: #93b4ee; background: #e9f2ff }
    span, code { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
    code { max-width: 35%; flex-shrink: 0; margin-left: auto; font-size: 11px }
    textarea { min-height: 0; resize: none; padding: 6px 8px }
    label span, small { color: #435a75; font-weight: 400; font-size: 12px }
    :focus-visible { outline: 2px solid #2454bc; outline-offset: -2px }
  `
  root.setAttribute('aria-label', input.title)
  const heading = document.createElement('header')
  heading.textContent = input.items.length ? '选择节点（' + input.items.length + '）' : '没有可编辑的节点'
  const list = document.createElement('section')
  list.setAttribute('aria-label', '候选节点')
  const label = document.createElement('label')
  label.htmlFor = 'draft'
  label.textContent = '节点正文'
  const counter = document.createElement('span')
  counter.setAttribute('aria-hidden', 'true')
  label.append(counter)
  const draft = document.createElement('textarea')
  draft.id = 'draft'
  draft.setAttribute('aria-label', '节点正文')
  draft.maxLength = 2048
  draft.disabled = true
  draft.placeholder = '选中节点后可修改正文'
  const note = document.createElement('small')
  note.textContent = '切换节点会丢弃未保存的修改。'
  let selected
  let lastValue
  function count() {
    counter.textContent = draft.value.length + ' / ' + draft.maxLength
  }
  function edit() {
    // Chromium can emit several input events for one multiline insertion.
    if (!selected || draft.value === lastValue) return
    lastValue = draft.value
    count()
    api.edit(selected.dataset.id, draft.value)
  }
  function choose(event) {
    const button = event.target.closest('button')
    if (!button || selected === button) return
    selected?.setAttribute('aria-pressed', 'false')
    selected = button
    button.setAttribute('aria-pressed', 'true')
    const item = input.items.find(item => item.id === button.dataset.id)
    draft.disabled = false
    draft.value = item.label
    lastValue = draft.value
    count()
    api.select(item.id)
  }
  for (const { id, label } of input.items) {
    const button = document.createElement('button')
    button.dataset.id = id
    button.setAttribute('aria-pressed', 'false')
    const text = document.createElement('span')
    text.textContent = label || '（空节点）'
    const key = document.createElement('code')
    key.textContent = id
    button.title = text.textContent + ' · ' + id
    button.append(text, key)
    list.append(button)
  }
  root.append(style, heading, list, label, draft, note)
  list.addEventListener('click', choose)
  draft.addEventListener('input', edit)
  return () => {
    list.removeEventListener('click', choose)
    draft.removeEventListener('input', edit)
    root.replaceChildren()
  }
}
