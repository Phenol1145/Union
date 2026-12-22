import { inspectBlock } from '@uni/presentation'
import { parseBasic, readSnapshot } from '@uni/unidataset'
import { isMindMapDocument, isMindMapNode, parseUmFile, type MindMapNode } from '@uni/unimap-engine'
import { hash, valid, validText } from '../../storage/resourceContent.js'

function indexMap(raw: string) {
  try {
    validText(raw, 'raw')
    const { document, app } = parseUmFile(raw)
    valid((app === 'Unimap' || app === 'OneLook') && isMindMapDocument(document) &&
      (!document.type || document.type === 'mindmap'), 'raw')
    // Use the legacy pilot's stable anchor for DSL nodes that receive a fresh ID on every parse.
    const second = raw.trimStart().startsWith('{') ? document : parseUmFile(raw).document
    valid(isMindMapDocument(second), 'raw')
    const digest = hash(raw)
    const pending: [MindMapNode, MindMapNode][] = [[document.root, second.root]]
    const nodes = new Map<string, MindMapNode>()
    while (pending.length) {
      const [item, other] = pending.pop()!
      valid(isMindMapNode(item) && isMindMapNode(other), 'nodeId')
      const id = item.id === other.id ? item.id : 'node_' + digest + '_' + nodes.size
      validText(id, 'nodeId', 1024)
      valid(!nodes.has(id), 'nodeId')
      valid(item.data === undefined || (!!item.data && typeof item.data === 'object' && !Array.isArray(item.data)), 'data')
      nodes.set(id, item)
      for (let i = item.children.length - 1; i >= 0; i--) pending.push([item.children[i], other.children[i]])
    }
    return { nodes, digest }
  } catch { valid(false, 'raw') }
}

export function listTransferNodes(raw: string) {
  return Array.from(indexMap(raw).nodes, ([id, { text }]) => ({ id, text }))
}

/** A published map is an independent input. Never resolve its claimed origin or linked caches. */
export function incoming(raw: string, nodeId: string) {
  try {
    validText(nodeId, 'nodeId', 1024)
    const { nodes, digest } = indexMap(raw)
    const node = nodes.get(nodeId)
    valid(node, 'nodeId')
    const data = node.data ?? {}
    valid(!data.pointerRef && !data.ref && !data.tableView && !data.table && !data.codeView &&
      !data.excerptView && !data.graphView && !data.excerpt && !data.image, 'nodeId')
    let body = node.text
    const type = data.valueType ?? 'text'
    if (data.code || data.codeBlock || data.codeFence !== undefined) {
      valid(!data.math && type === 'text' && (!data.codeBlock || data.codeBlock.path === '<inline>'), 'nodeId')
      const { block, diagnostics } = inspectBlock({ kind: 'unimap', node })
      valid(block.kind === 'code' && !diagnostics.some(code => code !== 'LEGACY_LINES'), 'nodeId')
      body = block.source
    }
    validText(body, 'nodeId')
    const origin = { artifactDigest: digest, selection: { kind: 'object' } }
    const snapshot = readSnapshot({
      content: { v: 1, kind: 'value', ...parseBasic(type, body) }, dependencies: [], origin,
      schema: { workspace: 'unique', id: type, revision: '1' },
    })
    valid(snapshot.content.kind === 'value', 'nodeId')
    return { body, nodeId, type, digest: origin.artifactDigest }
  } catch { valid(false, 'nodeId') }
}
