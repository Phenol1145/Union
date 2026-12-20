function render({ root, element, items, draft }) {
  if (items.length) root.append(element('blockquote', items[0].label))
  draft('摘录旁注', '', 2)
}
