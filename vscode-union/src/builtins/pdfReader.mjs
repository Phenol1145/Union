// Served only from the extension's PDF asset directory. User data never
// becomes JavaScript, command IDs or URLs.
const host = acquireVsCodeApi()
const page = Number(document.body.dataset.page)
const source = document.getElementById('page-text')
const message = document.getElementById('message')
const note = document.getElementById('note')
const quote = document.getElementById('quote')
let range = quote.dataset.start === undefined ? undefined : {
  startOffset: Number(quote.dataset.start), endOffset: Number(quote.dataset.end), selectedText: quote.textContent,
}
function rememberDraft() {
  host.postMessage({ type: 'draft', page, note: note.value, startOffset: range?.startOffset, endOffset: range?.endOffset })
}
note.addEventListener('input', rememberDraft)
for (const button of document.querySelectorAll('[data-go]')) {
  button.onclick = () => host.postMessage({ type: 'page', page: Number(button.dataset.go) })
}
document.addEventListener('selectionchange', () => {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const selected = selection.getRangeAt(0)
  if (selected.startContainer !== source.firstChild || selected.endContainer !== source.firstChild) return
  range = { startOffset: selected.startOffset, endOffset: selected.endOffset, selectedText: selected.toString() }
  quote.textContent = range.selectedText
  rememberDraft()
})
document.getElementById('annotate').onclick = () => {
  if (!range || !note.value.trim()) {
    message.textContent = '请在本页文本中选取原文并填写批注。'
    return
  }
  host.postMessage({ type: 'annotate', page, ...range, note: note.value })
}
window.addEventListener('message', async ({ data }) => {
  if (data.type === 'error') message.textContent = data.message
  if (data.type !== 'pdf') return
  try {
    const pdf = await import('./pdf.mjs')
    pdf.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.mjs', import.meta.url).href
    const doc = await pdf.getDocument({
      data: Uint8Array.from(atob(data.bytes), c => c.charCodeAt(0)),
      isEvalSupported: false,
      cMapUrl: new URL('./cmaps/', import.meta.url).href, cMapPacked: true,
      standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href,
    }).promise
    try {
      const pg = await doc.getPage(page)
      const canvas = document.getElementById('pdf')
      const viewport = pg.getViewport({ scale: 1.5 })
      const safe = pg.getViewport({ scale: 1.5 * Math.min(1, 4096 / Math.max(viewport.width, viewport.height)) })
      canvas.width = Math.ceil(safe.width)
      canvas.height = Math.ceil(safe.height)
      await pg.render({ canvasContext: canvas.getContext('2d'), viewport: safe }).promise
      canvas.hidden = false
    } finally {
      await doc.destroy()
    }
  } catch {
    message.textContent = '页面图像加载失败，仍可阅读下方文本。'
  }
})
host.postMessage({ type: 'ready' })
