function render({ root, choices, element }) {
  root.append(element('small', '选择一个角色，在宿主查看已校验的值与数量约束。'))
  choices()
}
