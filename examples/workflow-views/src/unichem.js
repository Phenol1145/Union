function render({ root, element, observe, choices }) {
  observe()
  root.append(element('small', '选择晶体样本。原子编号和测距由宿主确认。'))
  choices()
}
