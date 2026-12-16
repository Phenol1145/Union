export type DragDropMode = 'child' | 'before' | 'after'

export interface DragCandidateNode {
  id: string
  parentId: string | null
  x: number
  y: number
  width: number
  height: number
}

export interface DragDropTargetResult {
  targetId: string
  mode: DragDropMode
  edgeDistance: number
  isInside: boolean
}

export interface ResolveDragDropTargetParams {
  mouseX: number
  mouseY: number
  draggingNodeId: string
  candidates: readonly DragCandidateNode[]
  isDescendant: (candidateId: string) => boolean
  snapMargin?: number
}

const DEFAULT_SNAP_MARGIN = 48
const SIBLING_BAND_MAX_PX = 10
const SIBLING_BAND_HEIGHT_RATIO = 0.22
const SIBLING_HORIZONTAL_SLACK_PX = 24

/**
 * Shortest Euclidean distance from point (px, py) to the axis-aligned node
 * rectangle centered at (node.x, node.y) with dimensions node.width x node.height.
 * Returns 0 when the point is inside or on the boundary of the rectangle.
 */
export function distanceToNodeRect(
  px: number,
  py: number,
  node: Pick<DragCandidateNode, 'x' | 'y' | 'width' | 'height'>,
): number {
  const halfW = Math.max(0, node.width) / 2
  const halfH = Math.max(0, node.height) / 2
  const dx = Math.max(0, Math.abs(px - node.x) - halfW)
  const dy = Math.max(0, Math.abs(py - node.y) - halfH)
  return Math.hypot(dx, dy)
}

function classifyDropMode(
  mouseX: number,
  mouseY: number,
  target: DragCandidateNode,
): DragDropMode {
  if (!target.parentId) {
    return 'child'
  }

  const halfW = Math.max(0, target.width) / 2
  const halfH = Math.max(0, target.height) / 2
  const left = target.x - halfW
  const right = target.x + halfW
  const top = target.y - halfH
  const bottom = target.y + halfH
  const edgeBand = Math.min(SIBLING_BAND_MAX_PX, Math.max(0, target.height) * SIBLING_BAND_HEIGHT_RATIO)

  if (mouseX >= left - SIBLING_HORIZONTAL_SLACK_PX && mouseX <= right + SIBLING_HORIZONTAL_SLACK_PX) {
    if (mouseY < top + edgeBand) {
      return 'before'
    }
    if (mouseY > bottom - edgeBand) {
      return 'after'
    }
    return 'child'
  }

  return 'child'
}

/**
 * Resolve the best drop target and insertion mode ('child' | 'before' | 'after')
 * using bounding-box edge distance rather than center distance.
 *
 * Priority 1: cursor inside a candidate's bounding box (edgeDistance === 0),
 *   breaking ties by smallest area (width * height), then smallest center distance.
 * Priority 2: closest candidate with edgeDistance <= snapMargin,
 *   breaking ties by smallest center distance.
 */
export function resolveDragDropTarget(
  params: ResolveDragDropTargetParams,
): DragDropTargetResult | null {
  const {
    mouseX,
    mouseY,
    draggingNodeId,
    candidates,
    isDescendant,
    snapMargin = DEFAULT_SNAP_MARGIN,
  } = params

  let bestInside: DragCandidateNode | null = null
  let bestInsideArea = Infinity
  let bestInsideCenterDist = Infinity

  let bestNearby: DragCandidateNode | null = null
  let bestNearbyEdgeDist = Infinity
  let bestNearbyCenterDist = Infinity

  for (const candidate of candidates) {
    if (candidate.id === draggingNodeId) continue
    if (isDescendant(candidate.id)) continue

    const edgeDist = distanceToNodeRect(mouseX, mouseY, candidate)
    const centerDist = Math.hypot(mouseX - candidate.x, mouseY - candidate.y)

    if (edgeDist === 0) {
      const area = Math.max(0, candidate.width) * Math.max(0, candidate.height)
      if (
        !bestInside ||
        area < bestInsideArea ||
        (area === bestInsideArea && centerDist < bestInsideCenterDist)
      ) {
        bestInside = candidate
        bestInsideArea = area
        bestInsideCenterDist = centerDist
      }
      continue
    }

    if (edgeDist <= snapMargin) {
      if (
        !bestNearby ||
        edgeDist < bestNearbyEdgeDist ||
        (edgeDist === bestNearbyEdgeDist && centerDist < bestNearbyCenterDist)
      ) {
        bestNearby = candidate
        bestNearbyEdgeDist = edgeDist
        bestNearbyCenterDist = centerDist
      }
    }
  }

  const best = bestInside ?? bestNearby
  if (!best) return null

  const isInside = bestInside !== null
  const edgeDistance = isInside ? 0 : bestNearbyEdgeDist

  return {
    targetId: best.id,
    mode: classifyDropMode(mouseX, mouseY, best),
    edgeDistance,
    isInside,
  }
}

/**
 * Only allow detaching a node into free coordinates when the user explicitly
 * holds Alt during drop.
 */
export function shouldAllowFreePositionDrop(opts: { altKey?: boolean }): boolean {
  return Boolean(opts.altKey)
}

/**
 * When moving a node within the same parent, removing the node from `oldIndex`
 * shifts all subsequent sibling indices down by 1. Adjust `insertIndex` so the
 * node lands in the exact intended slot.
 */
export function adjustSameParentInsertIndex(
  oldParentId: string | null,
  newParentId: string,
  oldIndex: number,
  insertIndex: number,
): number {
  return oldParentId === newParentId && oldIndex !== -1 && oldIndex < insertIndex
    ? insertIndex - 1
    : insertIndex
}
