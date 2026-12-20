function render({ root, items, choices, element }) {
  root.append(element('small', '文献表 · ' + items.length + ' 条摘录'))
  const detail = element('output')
  choices(items, item => { detail.textContent = '已选行 ' + item.id })
  root.append(detail)
}
