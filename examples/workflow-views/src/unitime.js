function render({ observe, items, draft }) {
  observe()
  draft('本次计时的活动名称', items[0]?.label)
}
