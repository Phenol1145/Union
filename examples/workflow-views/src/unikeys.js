function render({ root, element, choices }) {
  root.append(element('small', '选择结果列表的导航方式。主机确认后才生效。'))
  choices()
}
