// This code runs inside a View SDK v1 sandbox. No network, storage, job IDs or commit commands.
function setup(renderView) {
  return (root, input, api) => {
    function element(tag, text) {
      const node = document.createElement(tag)
      if (text !== undefined) node.textContent = text
      return node
    }
    const style = element('style', `
      body{margin:0;font:14px/1.5 system-ui,sans-serif;color:#1a3536}
      main{padding:14px;display:grid;gap:8px}
      header{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600}
      div{display:flex;gap:8px;flex-wrap:wrap}
      button,input,textarea{font:inherit;color:inherit;box-sizing:border-box;border:1px solid #c5d6d5;border-radius:8px;background:white;padding:7px 12px}
      input,textarea{width:100%}button{text-align:left;cursor:pointer;overflow-wrap:anywhere}
      button:hover,button[aria-pressed=true]{background:#dcf4ec;color:#095945;border-color:#289978}
      output,small{font-size:12px;color:#33736b;font-weight:500}blockquote{margin:0;border-left:3px solid #b4ddd1;padding-left:10px;white-space:pre-wrap}
    `)
    const heading = element('header', input.title)
    root.append(style, heading)
    let stop
    function observe() {
      const state = element('output')
      heading.append(state)
      const labels = { queued:'等待提交', running:'进行中', completed:'已完成', cancelled:'已取消', failed:'未完成' }
      stop = api.observeTask(value => { state.textContent = labels[value] })
    }
    function choices(items = input.items, onPick) {
      const list = element('div')
      for (const item of items) {
        const button = element('button', item.label)
        button.dataset.id = item.id
        button.onclick = () => {
          for (const other of list.children) other.setAttribute('aria-pressed', String(other === button))
          api.select(item.id)
          onPick?.(item)
        }
        list.append(button)
      }
      if (!items.length) list.append(element('small', '当前选区没有可用条目'))
      root.append(list)
      return list
    }
    function draft(label, value, rows = 1) {
      const item = input.items[0]
      if (!item) return choices([])
      const field = element(rows > 1 ? 'textarea' : 'input')
      field.value = value
      field.maxLength = 2048
      field.rows = rows
      field.setAttribute('aria-label', label)
      const apply = element('button', '采用草稿')
      apply.onclick = () => { api.select(item.id); api.edit(item.id, field.value) }
      root.append(element('small', label), field, apply)
    }
    renderView({ root, element, items:input.items, choices, draft, observe })
    return () => { stop?.(); root.replaceChildren() }
  }
}
