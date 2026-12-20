function render({ root, element, choices }) {
  const query = element('input')
  query.type = 'search'
  query.placeholder = '在这组标题中筛选'
  root.append(query)
  const list = choices()
  query.oninput = () => {
    for (const button of list.children) button.hidden = !button.textContent.includes(query.value)
  }
}
