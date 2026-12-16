// The workbench supplies a limited catalog. Send back an ID, never a database command.
window.mountUnionView = (root, input, api) => {
  const title = document.createElement('h2')
  title.textContent = input.title
  const state = document.createElement('output')
  const filters = document.createElement('input')
  filters.type = 'search'
  filters.placeholder = '筛选标题'
  filters.setAttribute('aria-label', filters.placeholder)
  const list = document.createElement('section')
  root.append(title, filters, list, state)
  function render() {
    list.replaceChildren()
    for (const item of input.items) {
      if (!item.label.includes(filters.value)) continue
      const button = document.createElement('button')
      button.textContent = item.label
      button.onclick = () => api.select(item.id)
      list.append(button)
    }
  }
  filters.addEventListener('input', render)
  render()
  const unsubscribe = api.observeTask(status => { state.textContent = status })
  return () => {
    unsubscribe()
    filters.removeEventListener('input', render)
    root.replaceChildren()
  }
}
