// The host retrieves the catalog. Filtering it never selects a cell.
window.mountUnionView = (root, input, api) => {
  const style = document.createElement('style')
  style.textContent = `
    * { box-sizing: border-box }
    body { margin: 0; background: white; color: #172b46; font: 13px/1.45 system-ui, sans-serif }
    main { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(64px, 1fr) auto;
      gap: 6px; height: 100vh; padding: 10px }
    input, button { font: inherit; color: inherit; border: 1px solid #cad6e3; border-radius: 6px }
    input { min-width: 0; padding: 5px 9px }
    section { overflow: auto }
    button { display: flex; width: 100%; text-align: left; gap: 8px; padding: 5px 8px; background: white;
      border-color: transparent; cursor: pointer }
    button:hover { background: #f1f6fc }
    button[aria-pressed=true] { color: #123d94; border-color: #93b4ee; background: #e9f2ff }
    span, code, output { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
    code { max-width: 35%; flex-shrink: 0; margin-left: auto; font-size: 11px }
    output { color: #435a75; font-size: 12px }
    :focus-visible { outline: 2px solid #2454bc; outline-offset: -2px }
  `
  root.setAttribute('aria-label', input.title)
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = '在候选单元格中搜索文字或编号'
  search.setAttribute('aria-label', '筛选单元格')
  const list = document.createElement('section')
  list.setAttribute('aria-label', '候选单元格')
  const status = document.createElement('output')
  let selected
  function report() {
    const count = list.childElementCount
    status.textContent = (count ? count + ' 个匹配项' : '没有匹配项') +
      (selected ? ' · 已选择 ' + selected : ' · 请选择一个单元格')
  }
  function filter() {
    const query = search.value.trim().toLowerCase()
    list.replaceChildren()
    for (const { id, label } of input.items) {
      if (!label.toLowerCase().includes(query) && !id.toLowerCase().includes(query)) continue
      const button = document.createElement('button')
      button.dataset.id = id
      button.setAttribute('aria-pressed', String(id === selected))
      const text = document.createElement('span')
      text.textContent = label || '（空单元格）'
      const key = document.createElement('code')
      key.textContent = id
      button.title = text.textContent + ' · ' + id
      button.append(text, key)
      list.append(button)
    }
    report()
  }
  function choose(event) {
    const button = event.target.closest('button')
    if (!button || selected === button.dataset.id) return
    selected = button.dataset.id
    list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false')
    button.setAttribute('aria-pressed', 'true')
    report()
    api.select(selected)
  }
  root.append(style, search, list, status)
  search.addEventListener('input', filter)
  list.addEventListener('click', choose)
  filter()
  return () => {
    search.removeEventListener('input', filter)
    list.removeEventListener('click', choose)
    root.replaceChildren()
  }
}
