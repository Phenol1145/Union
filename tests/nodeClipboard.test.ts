import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import type { MindMapNode } from '../src/types'
import {
  UNIMAP_CLIPBOARD_MIME,
  serializeNodesForClipboard,
  parseNodesFromClipboard,
  shouldBypassCanvasClipboard,
} from '../src/utils/nodeClipboard'

function makeDataTransfer(map: Record<string, string>) {
  return {
    getData: (type: string) => map[type] ?? '',
  }
}

describe('nodeClipboard utilities & MindMapCanvas clipboard regression', () => {
  describe('serializeNodesForClipboard', () => {
    it('deep-clones nodes and strips layout/runtime fields recursively without mutating source', () => {
      const child: MindMapNode = {
        id: 'child-1',
        parentId: 'node-1',
        text: 'Child Topic',
        children: [],
        isExpanded: true,
        position: { x: 200, y: 300 },
        _x: 200,
        _y: 300,
        _width: 120,
        _height: 36,
      }
      const root: MindMapNode = {
        id: 'node-1',
        parentId: 'root',
        text: 'Parent Topic',
        children: [child],
        isExpanded: true,
        position: { x: 100, y: 150 },
        _x: 100,
        _y: 150,
        _width: 140,
        _height: 40,
        data: { note: 'important' },
      }

      const { mimeJson, plainText } = serializeNodesForClipboard([root])
      const payload = JSON.parse(mimeJson)

      expect(payload.kind).toBe('unimap.nodes')
      expect(payload.version).toBe(1)
      expect(payload.nodes).toHaveLength(1)

      const serializedRoot = payload.nodes[0]
      expect(serializedRoot.text).toBe('Parent Topic')
      expect(serializedRoot.data).toEqual({ note: 'important' })
      expect(serializedRoot.position).toBeUndefined()
      expect(serializedRoot._x).toBeUndefined()
      expect(serializedRoot._y).toBeUndefined()
      expect(serializedRoot._width).toBeUndefined()
      expect(serializedRoot._height).toBeUndefined()

      const serializedChild = serializedRoot.children[0]
      expect(serializedChild.text).toBe('Child Topic')
      expect(serializedChild.position).toBeUndefined()
      expect(serializedChild._x).toBeUndefined()
      expect(serializedChild._y).toBeUndefined()
      expect(serializedChild._width).toBeUndefined()
      expect(serializedChild._height).toBeUndefined()

      // Original nodes must remain untouched
      expect(root.position).toEqual({ x: 100, y: 150 })
      expect(child._x).toBe(200)

      expect(plainText).toBe('Parent Topic\n  - Child Topic')
    })

    it('formats a single leaf node as plain text and nested subtrees as an indented outline', () => {
      const leaf: MindMapNode = {
        id: 'leaf',
        text: 'Standalone Leaf',
        children: [],
        isExpanded: true,
      }
      expect(serializeNodesForClipboard([leaf]).plainText).toBe('Standalone Leaf')

      const nested: MindMapNode = {
        id: 'n1',
        text: 'Root A',
        isExpanded: true,
        children: [
          {
            id: 'n2',
            text: 'Child 1',
            isExpanded: true,
            children: [
              { id: 'n3', text: 'Grandchild 1', isExpanded: true, children: [] },
            ],
          },
          { id: 'n4', text: 'Child 2', isExpanded: true, children: [] },
        ],
      }
      expect(serializeNodesForClipboard([nested]).plainText).toBe(
        ['Root A', '  - Child 1', '    - Grandchild 1', '  - Child 2'].join('\n'),
      )
    })
  })

  describe('parseNodesFromClipboard', () => {
    it('parses valid UniMap JSON MIME payload first', () => {
      const node: MindMapNode = {
        id: 'n1',
        text: 'Copied Node',
        children: [],
        isExpanded: true,
      }
      const { mimeJson, plainText } = serializeNodesForClipboard([node])
      const result = parseNodesFromClipboard(
        makeDataTransfer({
          [UNIMAP_CLIPBOARD_MIME]: mimeJson,
          'text/plain': plainText,
        }),
      )
      expect(result).not.toBeNull()
      expect(result?.kind).toBe('nodes')
      if (result?.kind === 'nodes') {
        expect(result.nodes).toHaveLength(1)
        expect(result.nodes[0].text).toBe('Copied Node')
      }
    })

    it('falls back to plain text when MIME payload is absent or invalid JSON', () => {
      const plainOnly = parseNodesFromClipboard(
        makeDataTransfer({ 'text/plain': '  External pasted text  ' }),
      )
      expect(plainOnly).toEqual({ kind: 'text', text: 'External pasted text' })

      const invalidJson = parseNodesFromClipboard(
        makeDataTransfer({
          [UNIMAP_CLIPBOARD_MIME]: '{not-valid-json',
          'text/plain': 'Fallback text',
        }),
      )
      expect(invalidJson).toEqual({ kind: 'text', text: 'Fallback text' })

      const wrongKind = parseNodesFromClipboard(
        makeDataTransfer({
          [UNIMAP_CLIPBOARD_MIME]: JSON.stringify({ kind: 'other', version: 1, nodes: [] }),
          'text/plain': 'Fallback after wrong kind',
        }),
      )
      expect(wrongKind).toEqual({ kind: 'text', text: 'Fallback after wrong kind' })
    })

    it('returns null when clipboard data is null, undefined, or whitespace-only', () => {
      expect(parseNodesFromClipboard(null)).toBeNull()
      expect(parseNodesFromClipboard(undefined)).toBeNull()
      expect(parseNodesFromClipboard(makeDataTransfer({ 'text/plain': '   \n\t  ' }))).toBeNull()
    })
  })

  describe('shouldBypassCanvasClipboard', () => {
    it('bypasses when editing a node or focused in a text input', () => {
      for (const op of ['copy', 'cut', 'paste'] as const) {
        expect(
          shouldBypassCanvasClipboard({
            isEditingNode: true,
            activeElementIsTextInput: false,
            hasDomTextSelection: false,
            op,
          }),
        ).toBe(true)

        expect(
          shouldBypassCanvasClipboard({
            isEditingNode: false,
            activeElementIsTextInput: true,
            hasDomTextSelection: false,
            op,
          }),
        ).toBe(true)
      }
    })

    it('bypasses copy/cut when DOM text is selected, but allows paste onto canvas', () => {
      expect(
        shouldBypassCanvasClipboard({
          isEditingNode: false,
          activeElementIsTextInput: false,
          hasDomTextSelection: true,
          op: 'copy',
        }),
      ).toBe(true)

      expect(
        shouldBypassCanvasClipboard({
          isEditingNode: false,
          activeElementIsTextInput: false,
          hasDomTextSelection: true,
          op: 'cut',
        }),
      ).toBe(true)

      expect(
        shouldBypassCanvasClipboard({
          isEditingNode: false,
          activeElementIsTextInput: false,
          hasDomTextSelection: true,
          op: 'paste',
        }),
      ).toBe(false)
    })

    it('does not bypass when canvas node is focused with no text edit or selection', () => {
      for (const op of ['copy', 'cut', 'paste'] as const) {
        expect(
          shouldBypassCanvasClipboard({
            isEditingNode: false,
            activeElementIsTextInput: false,
            hasDomTextSelection: false,
            op,
          }),
        ).toBe(false)
      }
    })
  })

  describe('MindMapCanvas static regression checks', () => {
    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue'),
      'utf8',
    )

    it('registers and cleans up document copy/cut/paste listeners', () => {
      expect(canvasSource).toContain("document.addEventListener('copy'")
      expect(canvasSource).toContain("document.addEventListener('cut'")
      expect(canvasSource).toContain("document.addEventListener('paste'")
      expect(canvasSource).toContain("document.removeEventListener('copy'")
      expect(canvasSource).toContain("document.removeEventListener('cut'")
      expect(canvasSource).toContain("document.removeEventListener('paste'")
    })

    it('uses nodeClipboard helpers and mapStore.pasteNodesData', () => {
      expect(canvasSource).toContain('UNIMAP_CLIPBOARD_MIME')
      expect(canvasSource).toContain('serializeNodesForClipboard')
      expect(canvasSource).toContain('parseNodesFromClipboard')
      expect(canvasSource).toContain('shouldBypassCanvasClipboard')
      expect(canvasSource).toContain('mapStore.pasteNodesData')
    })
  })
})
