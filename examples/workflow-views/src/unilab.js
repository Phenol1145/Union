function render({ observe, items, draft }) {
  observe()
  draft('待计算的数列，用逗号分隔', items[0]?.label, 2)
}
