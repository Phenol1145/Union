window.mountUnionView = (root, catalog, api) => {
  const title = document.createElement('h3')
  title.textContent = catalog.title
  root.append(title)
  for (const item of catalog.items) {
    const button = document.createElement('button')
    button.textContent = item.label
    button.onclick = () => api.select(item.id)
    root.append(button)
  }
  return () => root.replaceChildren()
}
