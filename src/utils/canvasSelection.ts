export type CanvasDragAction = 'box-select' | 'pan' | 'ignore'

export interface CanvasPoint {
  x: number
  y: number
}

export interface SelectionBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
  hasDragArea: boolean
}

export interface NodeBoxTarget {
  x: number
  y: number
  width: number
  height: number
}

export function resolveCanvasDragAction(event: { button: number; altKey: boolean }): CanvasDragAction {
  if (event.button === 0 && !event.altKey) {
    return 'box-select'
  }
  if (event.button === 1 || event.button === 2 || (event.button === 0 && event.altKey)) {
    return 'pan'
  }
  return 'ignore'
}

export function computeSelectionBox(start: CanvasPoint, end: CanvasPoint): SelectionBox {
  const minX = Math.min(start.x, end.x)
  const maxX = Math.max(start.x, end.x)
  const minY = Math.min(start.y, end.y)
  const maxY = Math.max(start.y, end.y)
  const width = maxX - minX
  const height = maxY - minY
  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    hasDragArea: Math.max(width, height) > 4,
  }
}

export function isNodeIntersectingBox(
  node: NodeBoxTarget,
  box: Pick<SelectionBox, 'minX' | 'minY' | 'maxX' | 'maxY'>,
): boolean {
  const halfW = node.width / 2
  const halfH = node.height / 2
  const nodeMinX = node.x - halfW
  const nodeMaxX = node.x + halfW
  const nodeMinY = node.y - halfH
  const nodeMaxY = node.y + halfH

  return (
    nodeMaxX >= box.minX &&
    nodeMinX <= box.maxX &&
    nodeMaxY >= box.minY &&
    nodeMinY <= box.maxY
  )
}
