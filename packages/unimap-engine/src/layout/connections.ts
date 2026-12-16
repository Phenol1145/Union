/**
 * 连线路径生成（迁移自应用层 src/core/layout/mindLayout.ts / layouts.ts）
 */

/** 横向导图连线（curve/straight/polyline） */
export function generateConnectionPath(
    from: { x: number; y: number; width: number },
    to: { x: number; y: number; width: number },
    style: 'curve' | 'straight' | 'polyline' = 'curve',
): string {
    const startX = from.x + from.width / 2
    const startY = from.y
    const endX = to.x - to.width / 2
    const endY = to.y

    switch (style) {
        case 'straight':
            return `M ${startX} ${startY} L ${endX} ${endY}`

        case 'polyline': {
            const midX = (startX + endX) / 2
            return `M ${startX} ${startY} L ${midX} ${startY} L ${midX} ${endY} L ${endX} ${endY}`
        }

        case 'curve':
        default: {
            const controlOffset = (endX - startX) / 2
            return `M ${startX} ${startY} C ${startX + controlOffset} ${startY}, ${endX - controlOffset} ${endY}, ${endX} ${endY}`
        }
    }
}

/** 自顶向下树形连线（方形折线） */
export function generateTreeConnectionPath(
    from: { x: number; y: number; height: number },
    to: { x: number; y: number; height: number },
): string {
    const startX = from.x
    const startY = from.y + from.height / 2
    const endX = to.x
    const endY = to.y - to.height / 2

    const midY = (startY + endY) / 2

    return `M ${startX} ${startY} L ${startX} ${midY} L ${endX} ${midY} L ${endX} ${endY}`
}
