import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
  adjustSameParentInsertIndex,
  distanceToNodeRect,
  resolveDragDropTarget,
  shouldAllowFreePositionDrop,
  type DragCandidateNode,
} from '../src/utils/dragReparent'

describe('dragReparent geometry & MindMapCanvas drag-reparent regression', () => {
  describe('distanceToNodeRect', () => {
    const rect = { x: 100, y: 100, width: 200, height: 60 } // [0, 200] x [70, 130]

    it('returns 0 when point is inside or on the boundary', () => {
      expect(distanceToNodeRect(100, 100, rect)).toBe(0)
      expect(distanceToNodeRect(0, 70, rect)).toBe(0)
      expect(distanceToNodeRect(200, 130, rect)).toBe(0)
      expect(distanceToNodeRect(195, 100, rect)).toBe(0)
    })

    it('returns orthogonal edge distance outside horizontal or vertical sides', () => {
      expect(distanceToNodeRect(230, 100, rect)).toBe(30)
      expect(distanceToNodeRect(-25, 100, rect)).toBe(25)
      expect(distanceToNodeRect(100, 150, rect)).toBe(20)
      expect(distanceToNodeRect(100, 55, rect)).toBe(15)
    })

    it('returns Euclidean distance to nearest corner', () => {
      expect(distanceToNodeRect(203, 134, rect)).toBeCloseTo(5, 6)
    })
  })

  describe('resolveDragDropTarget', () => {
    const noDescendants = () => false

    it('matches wide nodes (360x40) even near their far horizontal edges where center distance > 120', () => {
      const wideNode: DragCandidateNode = {
        id: 'wide',
        parentId: 'root',
        x: 300,
        y: 100,
        width: 360,
        height: 40,
      }
      // Near right edge inside: x = 470 (170px from center, 10px inside right edge)
      const inside = resolveDragDropTarget({
        mouseX: 470,
        mouseY: 100,
        draggingNodeId: 'drag',
        candidates: [wideNode],
        isDescendant: noDescendants,
      })
      expect(inside).toEqual({
        targetId: 'wide',
        mode: 'child',
        edgeDistance: 0,
        isInside: true,
      })

      // Outside right edge within snapMargin (30px from edge, 210px from center)
      const outside = resolveDragDropTarget({
        mouseX: 510,
        mouseY: 100,
        draggingNodeId: 'drag',
        candidates: [wideNode],
        isDescendant: noDescendants,
        snapMargin: 48,
      })
      expect(outside).toEqual({
        targetId: 'wide',
        mode: 'child',
        edgeDistance: 30,
        isInside: false,
      })
    })

    it('matches tall nodes (180x280) near top/bottom/middle without failing center distance threshold', () => {
      const tallNode: DragCandidateNode = {
        id: 'tall',
        parentId: 'root',
        x: 200,
        y: 300,
        width: 180,
        height: 280,
      }
      // top = 160, bottom = 440, edgeBand = min(10, 61.6) = 10
      // Inside upper-middle (y = 180, 120px above center, well inside child zone)
      const upperMiddle = resolveDragDropTarget({
        mouseX: 200,
        mouseY: 180,
        draggingNodeId: 'drag',
        candidates: [tallNode],
        isDescendant: noDescendants,
      })
      expect(upperMiddle?.targetId).toBe('tall')
      expect(upperMiddle?.mode).toBe('child')
      expect(upperMiddle?.isInside).toBe(true)

      // Near top edge band (y = 164 < 170) => before
      const topBand = resolveDragDropTarget({
        mouseX: 200,
        mouseY: 164,
        draggingNodeId: 'drag',
        candidates: [tallNode],
        isDescendant: noDescendants,
      })
      expect(topBand?.mode).toBe('before')

      // Near bottom edge band (y = 436 > 430) => after
      const bottomBand = resolveDragDropTarget({
        mouseX: 200,
        mouseY: 436,
        draggingNodeId: 'drag',
        candidates: [tallNode],
        isDescendant: noDescendants,
      })
      expect(bottomBand?.mode).toBe('after')
    })

    it('prioritizes inside-rect hit over nearby outside node, breaking inside ties by smaller area then center distance', () => {
      const large: DragCandidateNode = {
        id: 'large',
        parentId: 'root',
        x: 200,
        y: 200,
        width: 300,
        height: 200,
      }
      const small: DragCandidateNode = {
        id: 'small',
        parentId: 'root',
        x: 230,
        y: 200,
        width: 80,
        height: 40,
      }
      const nearOutside: DragCandidateNode = {
        id: 'near',
        parentId: 'root',
        x: 230,
        y: 165,
        width: 40,
        height: 20,
      }

      const result = resolveDragDropTarget({
        mouseX: 230,
        mouseY: 200,
        draggingNodeId: 'drag',
        candidates: [large, small, nearOutside],
        isDescendant: noDescendants,
      })
      expect(result?.targetId).toBe('small')
      expect(result?.isInside).toBe(true)
    })

    it('always classifies root node (parentId === null) as child even near top or bottom edges', () => {
      const root: DragCandidateNode = {
        id: 'root',
        parentId: null,
        x: 0,
        y: 0,
        width: 140,
        height: 44,
      }
      const topHit = resolveDragDropTarget({
        mouseX: 0,
        mouseY: -20,
        draggingNodeId: 'drag',
        candidates: [root],
        isDescendant: noDescendants,
      })
      const bottomHit = resolveDragDropTarget({
        mouseX: 0,
        mouseY: 20,
        draggingNodeId: 'drag',
        candidates: [root],
        isDescendant: noDescendants,
      })
      expect(topHit?.mode).toBe('child')
      expect(bottomHit?.mode).toBe('child')
    })

    it('classifies side wings (left/right outside +/-24px horizontal band) as child even if vertically near top/bottom', () => {
      const node: DragCandidateNode = {
        id: 'n1',
        parentId: 'root',
        x: 100,
        y: 100,
        width: 100,
        height: 40,
      }
      // right = 150, right + 24 = 174; mouseX = 180 is in right wing, edgeDist ~ 30 <= 48
      const wingHit = resolveDragDropTarget({
        mouseX: 180,
        mouseY: 82,
        draggingNodeId: 'drag',
        candidates: [node],
        isDescendant: noDescendants,
        snapMargin: 48,
      })
      expect(wingHit?.targetId).toBe('n1')
      expect(wingHit?.mode).toBe('child')
    })

    it('excludes the dragging node itself and its descendants', () => {
      const candidates: DragCandidateNode[] = [
        { id: 'drag', parentId: 'root', x: 100, y: 100, width: 100, height: 40 },
        { id: 'child-of-drag', parentId: 'drag', x: 105, y: 100, width: 100, height: 40 },
        { id: 'sibling', parentId: 'root', x: 140, y: 100, width: 100, height: 40 },
      ]
      const result = resolveDragDropTarget({
        mouseX: 100,
        mouseY: 100,
        draggingNodeId: 'drag',
        candidates,
        isDescendant: (id) => id === 'child-of-drag',
      })
      expect(result?.targetId).toBe('sibling')
    })

    it('returns null when all valid candidates are beyond snapMargin', () => {
      const node: DragCandidateNode = {
        id: 'far',
        parentId: 'root',
        x: 500,
        y: 500,
        width: 100,
        height: 40,
      }
      const result = resolveDragDropTarget({
        mouseX: 100,
        mouseY: 100,
        draggingNodeId: 'drag',
        candidates: [node],
        isDescendant: noDescendants,
        snapMargin: 48,
      })
      expect(result).toBeNull()
    })
  })

  describe('shouldAllowFreePositionDrop', () => {
    it('blocks free position drop by default and only permits when altKey is true', () => {
      expect(shouldAllowFreePositionDrop({})).toBe(false)
      expect(shouldAllowFreePositionDrop({ altKey: false })).toBe(false)
      expect(shouldAllowFreePositionDrop({ altKey: true })).toBe(true)
    })
  })

  describe('adjustSameParentInsertIndex', () => {
    it('decrements insertIndex by 1 when moving downward within the same parent', () => {
      // [A(0), B(1), C(2)] -> move A after B (insertIndex = 2) => splice(0,1) -> [B, C], insert at 1 -> [B, A, C]
      expect(adjustSameParentInsertIndex('p1', 'p1', 0, 2)).toBe(1)
      // [A(0), B(1), C(2)] -> move A after C (insertIndex = 3) => splice(0,1) -> [B, C], insert at 2 -> [B, C, A]
      expect(adjustSameParentInsertIndex('p1', 'p1', 0, 3)).toBe(2)
    })

    it('keeps insertIndex unchanged when moving upward within the same parent or across different parents', () => {
      expect(adjustSameParentInsertIndex('p1', 'p1', 2, 0)).toBe(0)
      expect(adjustSameParentInsertIndex('p1', 'p1', 2, 1)).toBe(1)
      expect(adjustSameParentInsertIndex('p1', 'p2', 0, 2)).toBe(2)
      expect(adjustSameParentInsertIndex(null, 'p2', 0, 2)).toBe(2)
      expect(adjustSameParentInsertIndex('p1', 'p1', -1, 2)).toBe(2)
    })
  })

  describe('MindMapCanvas.vue & mapStore.ts static regression', () => {
    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../src/components/editor/MindMapCanvas.vue'),
      'utf8',
    )
    const storeSource = fs.readFileSync(
      path.resolve(__dirname, '../src/stores/mapStore.ts'),
      'utf8',
    )

    it('wires resolveDragDropTarget, shouldAllowFreePositionDrop, and drag-preview-layer in MindMapCanvas.vue', () => {
      expect(canvasSource).toContain('resolveDragDropTarget')
      expect(canvasSource).toContain('shouldAllowFreePositionDrop')
      expect(canvasSource).toContain('drag-preview-layer')
      expect(canvasSource).toContain('drag-insert-bar')
      expect(canvasSource).toContain('drag-ghost-pill')
    })

    it('uses adjustSameParentInsertIndex in mapStore.moveNode', () => {
      expect(storeSource).toContain('adjustSameParentInsertIndex')
    })

    it('renders only a single dashed drop outline via .drag-target-outline without duplicate .node.drop-target .node-bg stroke-dasharray', () => {
      expect(canvasSource).not.toMatch(/\.node\.drop-target\s+\.node-bg\s*\{[^}]*stroke-dasharray/)
      expect(canvasSource).toContain('.drag-target-outline')
    })
  })
})
