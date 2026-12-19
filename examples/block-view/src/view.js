// Independent browser bundle. Treat code as text even when the selected language is HTML.
window.mountUnionView = (root, input, api) => {
  const button = document.createElement('button')
  button.textContent = '选择代码块'
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.textContent = input.source
  pre.append(code)
  const select = () => api.select('block')
  button.addEventListener('click', select)
  root.replaceChildren(button, pre)
  return () => {
    button.removeEventListener('click', select)
    root.replaceChildren()
  }
}
