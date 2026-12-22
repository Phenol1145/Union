import { createHash } from 'node:crypto'
import { renderDoc, type TemplateNode } from '@uni/presentation'
import { readSnapshot } from '@uni/unidataset'
import { createMindMapDocument, createMindMapNode, isMindMapDocument, parseUmFile, serializeUmFile } from '@uni/unimap-engine'
import { bake, DocExportError, openDocx, openPdf, reopenOffline, type DocLoss } from '../../product/docExport.js'
import { fail, selectCells, type UniqueHost, type UniqueRequest, type UniqueTarget, type UniqueLossCode } from './selection.js'

export type { UniqueRequest, UniqueHost, UniqueTarget, UniqueLossCode, UniqueReceipt } from './selection.js'
export type UniqueLoss = Omit<DocLoss, 'code'> & { code: UniqueLossCode }
type Selection = ReturnType<typeof selectCells>
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const title = '单元格摘录'

export class UniqueLossError extends Error {
  readonly code = 'LOSS_NOT_CONFIRMED'
  constructor(readonly losses: UniqueLoss[]) { super('LOSS_NOT_CONFIRMED') }
}

// The view receives only positional keys and the approved raw values. Pins remain in the host's receipt.
function report({ selected }: Selection) {
  const schema = { workspace: 'unique', id: 'cells', revision: '1' }
  const fields = selected.map(({ input }, order) => ({
    roleId: 'cell', occurrenceId: 'c' + order, order, input,
  }))
  const body = fields.map<TemplateNode>(({ input, roleId, occurrenceId: key }) => {
    const binding = { path: [{ roleId, occurrenceId: key }] }
    return input.kind === 'block'
      ? { key, component: 'Code', props: { block: binding } }
      : { key, component: 'Text', props: { value: binding } }
  })
  const snapshot = readSnapshot({
    schema, dependencies: [], content: { v: 1, kind: 'record', schema, fields },
    origin: { artifactDigest: hash(JSON.stringify(fields)), selection: { kind: 'object' } },
  })
  return renderDoc({
    v: 1, id: 'unique', revision: '1', input: schema,
    root: { key: 'report', component: 'Report', slots: {
      title: [{ key: 'heading', component: 'Text', props: { value: title } }], body,
    } },
  }, snapshot)
}

function mapBytes({ selected, access }: Selection) {
  const children = selected.map(({ raw, data, receipt }, i) => {
    const { tensorId, elementId, revision } = receipt
    const note = access.includeSource ? {
      note: '来源 ' + hash(JSON.stringify([access.workspaceId, tensorId, elementId])) + ' · r' + revision,
    } : {}
    return createMindMapNode({ id: 'c' + i, parentId: 'root', text: raw, data: { ...data, ...note } })
  })
  const root = createMindMapNode({ id: 'root', text: title, children })
  const document = createMindMapDocument({
    id: 'unique-' + hash(JSON.stringify(root)), name: title, root, createdAt: 0, updatedAt: 0,
  })
  // The native JSON wrapper preserves CRLF and trailing newlines in code nodes.
  const content = Buffer.from(serializeUmFile(document, { format: 'json', modified: 0 }))
  const { values } = openUnique({ target: 'um', content })
  if (values.length !== children.length || children.some((node, i) => node.text !== values[i][1])) fail('READBACK_FAILED')
  return content
}

export function compileUnique(request: UniqueRequest, host: UniqueHost) {
  const { target, acceptedLosses = [] } = request
  if (!['um', 'html', 'svg', 'pdf', 'docx'].includes(target)) fail('UNSUPPORTED_TARGET')
  if (!Array.isArray(acceptedLosses)) fail('INVALID_SELECTION')
  const confirmed = [...acceptedLosses]
  const selection = selectCells(request, host)
  const doc = report(selection)
  const losses: UniqueLoss[] = []
  if (target !== 'um') selection.selected.forEach(({ data }, i) => {
    if ('math' in data) losses.push({ key: 'c' + i, code: 'formula.source',
      reason: '当前静态组件不能排版 KaTeX 公式', replacement: '保留 LaTeX 原文',
      confirmed: confirmed.includes('formula.source') })
  })

  // Reuse the document exporter's privacy checks for native maps as well.
  let content: Buffer
  try {
    const artifact = bake(doc, target === 'um' ? 'html' : target, {
      formulaKeys: selection.selected.flatMap(({ data }, i) => 'math' in data ? ['c' + i] : []),
      confirmLosses: confirmed.filter(code => code !== 'formula.source'), authorize: selection.recheck,
    })
    losses.push(...artifact.losses)
    if (losses.some(loss => !loss.confirmed)) throw new UniqueLossError(losses)
    content = target === 'um' ? mapBytes(selection) : Buffer.from(artifact.content)
  } catch (error) {
    if (error instanceof DocExportError && error.code === 'LOSS_NOT_CONFIRMED') {
      throw new UniqueLossError([...losses, ...(error.losses ?? [])])
    }
    throw error
  }
  if (!selection.recheck()) fail('EXPORT_DENIED')
  const receipts = selection.selected.map(({ receipt }) => ({ ...receipt }))
  return { target, content, digest: hash(content), losses, receipts }
}

/** Extract visible content from bytes alone, without accepting a host, resolver or workspace. */
export function openUnique({ target, content }: { target: UniqueTarget; content: Buffer }): { values: [string, string][] } {
  switch (target) {
    case 'html': case 'svg':
      return reopenOffline({ target, content: content.toString('utf8') })
    case 'docx':
      return { values: openDocx({ content }).paragraphs.map(text => ['paragraph', text]) }
    case 'pdf':
      return { values: openPdf({ content }).pages.map(page => ['page', page.text]) }
    case 'um':
      try {
        const { document } = parseUmFile(content.toString('utf8'))
        if (!isMindMapDocument(document) || document.id !== 'unique-' + hash(JSON.stringify(document.root))) {
          fail('READBACK_FAILED')
        }
        return { values: document.root.children.map(({ data, text }) =>
          [data?.code ? 'code' : data?.math ? 'formula' : data?.valueType ?? 'text', text]) }
      } catch { fail('READBACK_FAILED') }
    default: fail('UNSUPPORTED_TARGET')
  }
}
