import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
  computeSelectionBox,
  isNodeIntersectingBox,
  resolveCanvasDragAction,
} from '../src/utils/canvasSelection'

describe('canvasSelection utils & MindMapCanvas box-select regression', () => {
  describe('resolveCanvasDragAction', () => {
    it('routes left button without Alt (including Shift/Cmd/Ctrl clicks) to box-select', () => {
      expect(resolveCanvasDragAction({ button: 0, altKey: false })).toBe('box-select')
      const withModifiers = { button: 0, altKey: false, shiftKey: true, metaKey: true, ctrlKey: true }
      expect(resolveCanvasDragAction(withModifiers)).toBe('box-select')
    })

    it('routes Alt+left, middle, and right buttons to pan', () => {
      expect(resolveCanvasDragAction({ button: 0, altKey: true })).toBe('pan')
      expect(resolveCanvasDragAction({ button: 1, altKey: false })).toBe('pan')
      expect(resolveCanvasDragAction({ button: 2, altKey: false })).toBe('pan')
    })

    it('ignores unsupported mouse buttons', () => {
      expect(resolveCanvasDragAction({ button: 3, altKey: false })).toBe('ignore')
      expect(resolveCanvasDragAction({ button: 4, altKey: true })).toBe('ignore')
    })
  })

  describe('computeSelectionBox', () => {
    it('normalizes coordinates across all 4 drag quadrants', () => {
      // top-left -> bottom-right
      expect(computeSelectionBox({ x: 10, y: 20 }, { x: 110, y: 80 })).toEqual({
        minX: 10,
        minY: 20,
        maxX: 110,
        maxY: 80,
        width: 100,
        height: 60,
        hasDragArea: true,
      })
      // bottom-right -> top-left
      expect(computeSelectionBox({ x: 110, y: 80 }, { x: 10, y: 20 })).toEqual({
        minX: 10,
        minY: 20,
        maxX: 110,
        maxY: 80,
        width: 100,
        height: 60,
        hasDragArea: true,
      })
      // top-right -> bottom-left
      expect(computeSelectionBox({ x: 110, y: 20 }, { x: 10, y: 80 })).toEqual({
        minX: 10,
        minY: 20,
        maxX: 110,
        maxY: 80,
        width: 100,
        height: 60,
        hasDragArea: true,
      })
      // bottom-left -> top-right
      expect(computeSelectionBox({ x: 10, y: 80 }, { x: 110, y: 20 })).toEqual({
        minX: 10,
        minY: 20,
        maxX: 110,
        maxY: 80,
        width: 100,
        height: 60,
        hasDragArea: true,
      })
    })

    it('treats thin horizontal or vertical drags (> 4px on one axis) as valid drag area', () => {
      expect(computeSelectionBox({ x: 0, y: 0 }, { x: 25, y: 2 }).hasDragArea).toBe(true)
      expect(computeSelectionBox({ x: 0, y: 0 }, { x: 2, y: 25 }).hasDragArea).toBe(true)
    })

    it('treats clicks / tiny jitter <= 4px on both axes as non-drag', () => {
      expect(computeSelectionBox({ x: 50, y: 50 }, { x: 50, y: 50 }).hasDragArea).toBe(false)
      expect(computeSelectionBox({ x: 50, y: 50 }, { x: 54, y: 54 }).hasDragArea).toBe(false)
      expect(computeSelectionBox({ x: 50, y: 50 }, { x: 54.1, y: 50 }).hasDragArea).toBe(true)
    })
  })

  describe('isNodeIntersectingBox', () => {
    // Node centered at (100, 100) with size 120x40 => [40, 160] x [80, 120]
    const node = { x: 100, y: 100, width: 120, height: 40 }

    it('detects partial intersection even when node center is outside the box', () => {
      expect(isNodeIntersectingBox(node, { minX: 0, minY: 0, maxX: 60, maxY: 90 })).toBe(true)
    })

    it('detects full containment in either direction', () => {
      expect(isNodeIntersectingBox(node, { minX: 0, minY: 0, maxX: 300, maxY: 300 })).toBe(true)
      expect(isNodeIntersectingBox(node, { minX: 90, minY: 95, maxX: 110, maxY: 105 })).toBe(true)
    })

    it('detects boundary touch as intersecting', () => {
      expect(isNodeIntersectingBox(node, { minX: 160, minY: 120, maxX: 200, maxY: 200 })).toBe(true)
      expect(isNodeIntersectingBox(node, { minX: 0, minY: 0, maxX: 40, maxY: 80 })).toBe(true)
    })

    it('returns false when disjoint', () => {
      expect(isNodeIntersectingBox(node, { minX: 161, minY: 80, maxX: 220, maxY: 120 })).toBe(false)
      expect(isNodeIntersectingBox(node, { minX: 40, minY: 121, maxX: 160, maxY: 200 })).toBe(false)
    })
  })

  describe('MindMapCanvas.vue static regression', () => {
    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue'),
      'utf8',
    )

    it('wires resolveCanvasDragAction, computeSelectionBox, and isNodeIntersectingBox instead of shift-only box select', () => {
      expect(canvasSource).toContain('resolveCanvasDragAction')
      expect(canvasSource).toContain('computeSelectionBox')
      expect(canvasSource).toContain('isNodeIntersectingBox')
      expect(canvasSource).not.toMatch(/if\s*\(\s*event\.shiftKey\s*\)\s*\{[^}]*isBoxSelecting\.value\s*=\s*true/)
    })

    it('renders crisp non-scaling selection rect and cursor state classes without default grab cursor', () => {
      expect(canvasSource).toContain('vector-effect="non-scaling-stroke"')
      expect(canvasSource).toContain('pointer-events="none"')
      expect(canvasSource).toContain("'is-box-selecting': isBoxSelecting")
      expect(canvasSource).toContain("'is-panning': isDragging")
      expect(canvasSource).toContain('@contextmenu.prevent.stop="handleNodeContextMenu(node, $event)"')
      expect(canvasSource).toContain('@contextmenu.prevent')
      expect(canvasSource).toContain('cursor: default;')
      expect(canvasSource).toContain('.mindmap-canvas.is-box-selecting')
      expect(canvasSource).toContain('.mindmap-canvas.is-panning')
      expect(canvasSource).not.toContain('.mindmap-canvas:active')
      expect(canvasSource).not.toMatch(/\.mindmap-canvas\s*\{[^}]*cursor:\s*grab\b/)
    })

    it('binds global window mousemove/mouseup/blur cleanup and suppresses focus-pan during box-select', () => {
      expect(canvasSource).toContain("window.addEventListener('mousemove', handleMouseMove)")
      expect(canvasSource).toContain("window.addEventListener('mouseup', handleMouseUp)")
      expect(canvasSource).toContain("window.addEventListener('blur', handleWindowBlur)")
      expect(canvasSource).toContain("window.removeEventListener('mousemove', handleMouseMove)")
      expect(canvasSource).toContain("window.removeEventListener('mouseup', handleMouseUp)")
      expect(canvasSource).toContain('suppressFocusPan')
    })
  })
})
