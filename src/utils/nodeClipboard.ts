import type { MindMapNode } from '@/types'

export const UNIMAP_CLIPBOARD_MIME = 'application/x-unimap-node'

export interface UnimapClipboardPayload {
  kind: 'unimap.nodes'
  version: 1
  nodes: MindMapNode[]
}

export type ParsedClipboardResult =
  | { kind: 'nodes'; nodes: MindMapNode[] }
  | { kind: 'text'; text: string }
  | null

function stripRuntimeNodeFields(node: MindMapNode): MindMapNode {
  const cloned: MindMapNode = JSON.parse(JSON.stringify(node))
  const cleanTree = (current: MindMapNode) => {
    delete current.position
    delete current._x
    delete current._y
    delete current._width
    delete current._height
    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        cleanTree(child)
      }
    } else {
      current.children = []
    }
  }
  cleanTree(cloned)
  return cloned
}

function formatNodeOutline(node: MindMapNode, depth = 0): string {
  const indent = '  '.repeat(depth)
  const line = depth === 0 ? node.text : `${indent}- ${node.text}`
  if (!Array.isArray(node.children) || node.children.length === 0) {
    return line
  }
  const childLines = node.children.map(child => formatNodeOutline(child, depth + 1))
  return [line, ...childLines].join('\n')
}

export function serializeNodesForClipboard(nodes: MindMapNode[]): {
  mimeJson: string
  plainText: string
} {
  const cleanedNodes = nodes.map(stripRuntimeNodeFields)
  const payload: UnimapClipboardPayload = {
    kind: 'unimap.nodes',
    version: 1,
    nodes: cleanedNodes,
  }
  const plainText = cleanedNodes.map(node => formatNodeOutline(node, 0)).join('\n')
  return {
    mimeJson: JSON.stringify(payload),
    plainText,
  }
}

export function parseNodesFromClipboard(
  data: { getData: (type: string) => string } | null | undefined,
): ParsedClipboardResult {
  if (!data) return null

  const mimeRaw = data.getData(UNIMAP_CLIPBOARD_MIME)
  if (mimeRaw) {
    try {
      const parsed = JSON.parse(mimeRaw) as Partial<UnimapClipboardPayload> | null
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.kind === 'unimap.nodes' &&
        Array.isArray(parsed.nodes) &&
        parsed.nodes.length > 0 &&
        parsed.nodes.every(
          (item): item is MindMapNode =>
            Boolean(item) && typeof item === 'object' && typeof (item as MindMapNode).text === 'string',
        )
      ) {
        return { kind: 'nodes', nodes: parsed.nodes }
      }
    } catch {
      // Invalid JSON in custom MIME falls through to text/plain
    }
  }

  const plainRaw = data.getData('text/plain')
  const trimmed = typeof plainRaw === 'string' ? plainRaw.trim() : ''
  if (trimmed.length > 0) {
    return { kind: 'text', text: trimmed }
  }

  return null
}

export function shouldBypassCanvasClipboard(opts: {
  isEditingNode: boolean
  activeElementIsTextInput: boolean
  hasDomTextSelection: boolean
  op: 'copy' | 'cut' | 'paste'
}): boolean {
  if (opts.isEditingNode || opts.activeElementIsTextInput) {
    return true
  }
  if ((opts.op === 'copy' || opts.op === 'cut') && opts.hasDomTextSelection) {
    return true
  }
  return false
}
