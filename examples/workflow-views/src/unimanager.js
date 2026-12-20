function render({ observe, items, draft }) {
  observe()
  draft('新建任务标题', items[0]?.label)
}
