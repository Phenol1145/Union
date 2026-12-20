// The workbench supplies a limited catalog. Send back an ID, never a database command.
window.mountUnionView = (root, input, api) => {
  const style = document.createElement('style')
  style.textContent = `
    body { margin: 12px; color: #1a283d; font: 13px/1.5 system-ui, sans-serif }
    h2 { margin: 0 0 8px; font-size: 14px }
    section { display: flex; gap: 6px; margin: 8px 0; flex-wrap: wrap }
    input, button { border: 1px solid #ced9e7; border-radius: 6px; font: inherit; padding: 5px 8px }
    input { width: 100% }
    button { background: #eff6ff; color: #16499c; cursor: pointer }
    button:hover { background: #dbeafe }
    output { font-size: 11px; color: #465872 }
  `
  const title = document.createElement('h2')
  title.textContent = '筛选条目（' + input.items.length + '）'
  root.setAttribute('aria-label', input.title)
  const state = document.createElement('output')
  const filters = document.createElement('input')
  filters.type = 'search'
  filters.placeholder = '筛选标题'
  filters.setAttribute('aria-label', filters.placeholder)
  const list = document.createElement('section')
  root.append(style, title, filters, list, state)
  function render() {
    list.replaceChildren()
    for (const item of input.items) {
      if (!item.label.includes(filters.value)) continue
      const button = document.createElement('button')
      button.textContent = item.label
      button.onclick = () => api.select(item.id)
      list.append(button)
    }
    if (!list.childElementCount) list.textContent = '没有匹配项'
  }
  filters.addEventListener('input', render)
  render()
  const labels = {
    queued: '等待后台任务', running: '后台任务进行中', completed: '后台任务已完成',
    failed: '后台任务失败', cancelled: '后台任务已取消',
  }
  const unsubscribe = api.observeTask(status => { state.textContent = labels[status] })
  return () => {
    unsubscribe()
    filters.removeEventListener('input', render)
    root.replaceChildren()
  }
}
