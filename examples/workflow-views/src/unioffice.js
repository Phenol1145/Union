function render({ root, element, choices }) {
  root.append(element('small', '选择一项，回到宿主核对省略内容后下载 CSV。'))
  choices()
}
