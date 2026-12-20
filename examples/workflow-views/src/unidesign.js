function render({ observe, items, draft }) {
  observe()
  draft('画板标题', items[0]?.label)
}
