import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import {
  parseSvgToNodes,
  renderBoardSvg,
} from '../../../../../packages/uniengine/dist/design/svgEngine.js'
import type {
  DesignBoardRecord,
  DesignShapeNode,
  DesignShapeType,
} from '../../../../../packages/uniengine/dist/design/types.js'
import {
  createEditorsHostBridge,
  localEditorStorage,
  safeDigest,
  safeTextDigest,
  sanitizeEditorError,
  type EditorsHostBridge,
} from './shared'

export type UniDesignOrigin =
  | 'imported-svg'
  | 'workspace-file'
  | 'unimap-diagram'
  | 'sample'
  | 'new-board'

export type UniDesignExportFormat = 'svg' | 'unidesign-json' | 'txt'

export interface UniDesignProvenance {
  readonly origin: UniDesignOrigin
  readonly sourcePath?: string
  readonly sourceDocId?: string
  readonly pointerRef?: string
  readonly sourceSha256: string
  readonly currentSha256: string
  readonly revision: number
  readonly editedFields: readonly string[]
  readonly workspaceId: string
  readonly updatedAt: number
}

export interface UniDesignBoardState {
  readonly boardId: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly background: string
  readonly gridSize: number
  readonly snapToGrid: boolean
  readonly nodes: readonly DesignShapeNode[]
  readonly selectedNodeId: string | null
  readonly previewSvg: string
  readonly provenance: UniDesignProvenance
  readonly offlineCached: boolean
}

export interface UniDesignLossyAssessment {
  readonly targetFormat: UniDesignExportFormat
  readonly isLossy: boolean
  readonly requiresConfirmation: boolean
  readonly lostFeatures: readonly string[]
  readonly warnings: readonly string[]
  readonly promptMessage: string
}

export type UniDesignExportResult =
  | {
      readonly exported: false
      readonly confirmationRequired: true
      readonly assessment: UniDesignLossyAssessment
    }
  | {
      readonly exported: true
      readonly confirmationRequired: false
      readonly assessment: UniDesignLossyAssessment
      readonly artifact: {
        readonly fileName: string
        readonly mimeType: string
        readonly content: string
        readonly sha256: string
        readonly provenance: UniDesignProvenance
      }
    }

const STORAGE_BOARDS_KEY = 'unidesign.boards.v1'
const ALLOWED_PRIMITIVES = new Set<DesignShapeType>([
  'frame',
  'rect',
  'ellipse',
  'text',
  'path',
  'line',
])

export function sanitizeSvgInput(rawSvg: string): {
  readonly cleanSvg: string
  readonly strippedDangerousElements: boolean
} {
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    throw new Error('SVG 内容不能为空')
  }
  if (!/<svg[\s>]/i.test(rawSvg)) {
    throw new Error('无效的 SVG 文档：缺少 <svg> 根标签')
  }

  let stripped = false
  let clean = rawSvg.replace(/<script\b[\s\S]*?<\/script>/gi, () => {
    stripped = true
    return ''
  })
  clean = clean.replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, () => {
    stripped = true
    return ''
  })
  clean = clean.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
    stripped = true
    return ''
  })
  clean = clean.replace(/javascript\s*:/gi, () => {
    stripped = true
    return 'blocked:'
  })

  return { cleanSvg: clean, strippedDangerousElements: stripped }
}

export function normalizeDesignHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase()
  }
  if (/^#[0-9a-fA-F]{8}$/.test(s)) return s.slice(0, 7).toLowerCase()
  if (s === 'none') return 'none'
  return null
}

function snapCoord(val: number, gridSize: number, enabled: boolean): number {
  if (!Number.isFinite(val)) return 0
  if (!enabled || gridSize <= 1) return Math.round(val)
  return Math.round(val / gridSize) * gridSize
}

function cloneDesignNode(node: DesignShapeNode): DesignShapeNode {
  return {
    ...node,
    ...(node.tokenBindings ? { tokenBindings: { ...node.tokenBindings } } : {}),
    ...(node.cssLayoutProps ? { cssLayoutProps: { ...node.cssLayoutProps } } : {}),
    ...(node.overrides ? { overrides: { ...node.overrides } } : {}),
    ...(node.children ? { children: node.children.map(cloneDesignNode) } : {}),
  }
}

function renderStateToSvg(board: {
  boardId: string
  name: string
  width: number
  height: number
  background: string
  nodes: readonly DesignShapeNode[]
}): string {
  const record: DesignBoardRecord = {
    id: board.boardId,
    pointerId: `unidesign://board/${board.boardId}`,
    fileId: 'local-file',
    pageId: 'local-page',
    name: board.name,
    width: board.width,
    height: board.height,
    background: board.background,
    layoutMode: 'none',
    cssLayoutProps: {},
    nodes: board.nodes.map(cloneDesignNode),
    canonicalHash: null,
    createdAt: 0,
    updatedAt: 0,
  }
  return renderBoardSvg(record)
}

export function buildSampleDiagramSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240">
  <rect id="box-input" data-name="Input Node" x="32" y="64" width="128" height="72" rx="8" fill="#1d4ed8" stroke="#93c5fd" stroke-width="2" />
  <line id="edge-1" data-name="Flow Edge" x1="160" y1="100" x2="280" y2="100" stroke="#94a3b8" stroke-width="2" />
  <rect id="box-output" data-name="Output Node" x="280" y="64" width="144" height="72" rx="8" fill="#0f766e" stroke="#5eead4" stroke-width="2" />
  <text id="lbl-title" data-name="Diagram Title" x="32" y="36" font-size="16" fill="#e2e8f0">Union System Flow</text>
</svg>`
}

export function assessLossyDesignExport(
  board: UniDesignBoardState,
  targetFormat: UniDesignExportFormat,
): UniDesignLossyAssessment {
  if (targetFormat === 'unidesign-json') {
    return {
      targetFormat,
      isLossy: false,
      requiresConfirmation: false,
      lostFeatures: [],
      warnings: [],
      promptMessage: '无损 UniDesign 画板工程导出。',
    }
  }

  const lostFeatures: string[] = [
    '画板来源溯源与修订历史 (sourceProvenance / editedFields)',
  ]
  const hasBindings = board.nodes.some(
    n => (n.tokenBindings && Object.keys(n.tokenBindings).length > 0) ||
         (n.cssLayoutProps && Object.keys(n.cssLayoutProps).length > 0),
  )
  if (hasBindings) {
    lostFeatures.push('W3C Design Token 绑定与 CSS 布局约束')
  }
  if (targetFormat === 'txt') {
    lostFeatures.push('全部矢量几何图形、坐标、颜色与层级结构')
  }

  const warnings = [
    targetFormat === 'svg'
      ? `导出为静态 .svg 仅保留矢量图形与文字，将省略：${lostFeatures.join('、')}。`
      : `导出为纯文本 .txt 仅保留图层文本摘要，将省略：${lostFeatures.join('、')}。`,
  ]

  return {
    targetFormat,
    isLossy: true,
    requiresConfirmation: true,
    lostFeatures: Object.freeze(lostFeatures),
    warnings: Object.freeze(warnings),
    promptMessage: `确认有损导出？${warnings[0]}`,
  }
}

export class UniDesignWorkbenchService {
  private readonly boards = new Map<string, UniDesignBoardState>()
  private activeBoardId: string | null = null
  private disposed = false
  private bridge: EditorsHostBridge | null = null
  private readonly fallbackStore = new Map<string, string>()

  private readonly storage?: ReturnType<typeof localEditorStorage>
  private readonly workspaceId?: string
  constructor(options: { bridge?: EditorsHostBridge; workspaceId?: string } = {}) {
    this.workspaceId = options.workspaceId
    if (options.workspaceId) this.storage = localEditorStorage(options.workspaceId)
    this.bridge = options.bridge ?? null
    this.restoreCache()
  }

  private getWorkspaceId(): string {
    return this.bridge?.workspaceId ?? this.workspaceId ?? 'ws-local-default'
  }

  private readStorage(key: string): string | null {
    if (this.storage) return this.storage.getItem(key)
    if (this.bridge) return this.bridge.storageLike.getItem(key)
    return this.fallbackStore.get(`${this.getWorkspaceId()}::${key}`) ?? null
  }

  private writeStorage(key: string, val: string): void {
    if (this.storage) return this.storage.setItem(key, val)
    if (this.bridge) {
      this.bridge.storageLike.setItem(key, val)
      return
    }
    this.fallbackStore.set(`${this.getWorkspaceId()}::${key}`, val)
  }

  private persistBoards(): void {
    this.writeStorage(STORAGE_BOARDS_KEY, JSON.stringify([...this.boards.values()]))
  }

  private restoreCache(): void {
    const raw = this.readStorage(STORAGE_BOARDS_KEY)
    if (!raw) return
    try {
      const list = JSON.parse(raw) as UniDesignBoardState[]
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item.boardId === 'string') {
            this.boards.set(item.boardId, { ...item, offlineCached: true })
            this.activeBoardId ??= item.boardId
          }
        }
      }
    } catch {
      // ignore corrupt cache
    }
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('UniDesign 模块已停用或已释放')
    }
  }

  public importSvg(input: {
    readonly boardId?: string
    readonly name: string
    readonly svgText: string
    readonly origin?: UniDesignOrigin
    readonly sourcePath?: string
    readonly sourceDocId?: string
    readonly pointerRef?: string
    readonly gridSize?: number
    readonly snapToGrid?: boolean
  }): {
    readonly board: UniDesignBoardState
    readonly strippedDangerousElements: boolean
  } {
    this.assertActive()
    const cleanName = input.name.trim()
    if (!cleanName) {
      throw new Error('画板名称不能为空')
    }

    const { cleanSvg, strippedDangerousElements } = sanitizeSvgInput(input.svgText)
    const parsed = parseSvgToNodes(cleanSvg)
    const width = Math.max(1, Math.min(16384, Math.round(parsed.width || 480)))
    const height = Math.max(1, Math.min(16384, Math.round(parsed.height || 240)))
    const boardId = input.boardId ?? `design:${cleanName.replace(/[^a-zA-Z0-9._-]/g, '_')}`
    const background = '#0f172a'
    const previewSvg = renderStateToSvg({
      boardId,
      name: cleanName,
      width,
      height,
      background,
      nodes: parsed.nodes,
    })

    const sourceSha256 = safeTextDigest(cleanSvg)
    const currentSha256 = safeDigest({ width, height, background, nodes: parsed.nodes })

    const board: UniDesignBoardState = Object.freeze({
      boardId,
      name: cleanName,
      width,
      height,
      background,
      gridSize: Math.max(1, Math.min(64, Math.round(input.gridSize ?? 8))),
      snapToGrid: input.snapToGrid ?? true,
      nodes: Object.freeze(parsed.nodes.map(cloneDesignNode)),
      selectedNodeId: parsed.nodes[0]?.id ?? null,
      previewSvg,
      provenance: Object.freeze({
        origin: input.origin ?? 'imported-svg',
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(input.sourceDocId ? { sourceDocId: input.sourceDocId } : {}),
        pointerRef: input.pointerRef ?? `unidesign://board/${boardId}`,
        sourceSha256,
        currentSha256,
        revision: 1,
        editedFields: Object.freeze([]),
        workspaceId: this.getWorkspaceId(),
        updatedAt: Date.now(),
      }),
      offlineCached: true,
    })

    this.boards.set(boardId, board)
    this.activeBoardId = boardId
    this.persistBoards()

    try {
      this.bridge?.files?.writeFile(`unidesign/${boardId}.json`, JSON.stringify(board))
    } catch {
      // ignore if workspace.fs degraded
    }

    return { board, strippedDangerousElements }
  }

  public selectNode(boardId: string, nodeId: string | null): UniDesignBoardState {
    this.assertActive()
    const board = this.boards.get(boardId)
    if (!board) throw new Error(`UniDesign 画板不存在: ${boardId}`)
    if (nodeId !== null && !board.nodes.some(n => n.id === nodeId)) {
      throw new Error(`UniDesign 图元节点不存在: ${nodeId}`)
    }

    const updated: UniDesignBoardState = Object.freeze({
      ...board,
      selectedNodeId: nodeId,
    })
    this.boards.set(boardId, updated)
    this.persistBoards()

    if (nodeId) {
      try {
        this.bridge?.selection?.emitSelection({
          moduleId: 'unidesign',
          kind: 'design-node',
          itemIds: [nodeId],
          primaryId: nodeId,
        })
      } catch {
        // optional selection.emit degraded cleanly
      }
    }
    return updated
  }

  public updateBoardMeta(
    boardId: string,
    patch: {
      readonly name?: string
      readonly width?: number
      readonly height?: number
      readonly background?: string
      readonly expectedRevision?: number
    },
  ): UniDesignBoardState {
    this.assertActive()
    const current = this.boards.get(boardId)
    if (!current) throw new Error(`UniDesign 画板不存在: ${boardId}`)

    if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.provenance.revision) {
      throw Object.assign(
        new Error(`UniDesign 修订冲突：期望 ${patch.expectedRevision}，当前 ${current.provenance.revision}`),
        { code: 'REVISION_CONFLICT' },
      )
    }

    const editedFields = new Set(current.provenance.editedFields)
    let nextName = current.name
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim()
      if (!trimmed) throw new Error('画板标题不能为空')
      nextName = trimmed
      editedFields.add('board.name')
    }

    let nextWidth = current.width
    if (patch.width !== undefined) {
      if (!Number.isFinite(patch.width) || patch.width < 1 || patch.width > 16384) {
        throw new Error('画板宽度超出约束范围 [1, 16384]')
      }
      nextWidth = Math.round(patch.width)
      editedFields.add('board.width')
    }

    let nextHeight = current.height
    if (patch.height !== undefined) {
      if (!Number.isFinite(patch.height) || patch.height < 1 || patch.height > 16384) {
        throw new Error('画板高度超出约束范围 [1, 16384]')
      }
      nextHeight = Math.round(patch.height)
      editedFields.add('board.height')
    }

    let nextBg = current.background
    if (patch.background !== undefined) {
      const norm = normalizeDesignHexColor(patch.background)
      if (!norm || norm === 'none') {
        throw new Error(`非法背景颜色格式: ${patch.background}`)
      }
      nextBg = norm
      editedFields.add('board.background')
    }

    const previewSvg = renderStateToSvg({
      boardId,
      name: nextName,
      width: nextWidth,
      height: nextHeight,
      background: nextBg,
      nodes: current.nodes,
    })

    const nextBoard: UniDesignBoardState = Object.freeze({
      ...current,
      name: nextName,
      width: nextWidth,
      height: nextHeight,
      background: nextBg,
      previewSvg,
      provenance: Object.freeze({
        ...current.provenance,
        currentSha256: safeDigest({ width: nextWidth, height: nextHeight, background: nextBg, nodes: current.nodes }),
        revision: current.provenance.revision + 1,
        editedFields: Object.freeze([...editedFields]),
        updatedAt: Date.now(),
      }),
    })

    this.boards.set(boardId, nextBoard)
    this.persistBoards()
    return nextBoard
  }

  public editNodeConstrained(
    boardId: string,
    nodeId: string,
    patch: {
      readonly x?: number
      readonly y?: number
      readonly width?: number
      readonly height?: number
      readonly fill?: string
      readonly stroke?: string
      readonly opacity?: number
      readonly text?: string
      readonly snap?: boolean
      readonly expectedRevision?: number
    },
  ): UniDesignBoardState {
    this.assertActive()
    const current = this.boards.get(boardId)
    if (!current) throw new Error(`UniDesign 画板不存在: ${boardId}`)

    if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.provenance.revision) {
      throw Object.assign(
        new Error(`UniDesign 修订冲突：期望 ${patch.expectedRevision}，当前 ${current.provenance.revision}`),
        { code: 'REVISION_CONFLICT' },
      )
    }

    const targetIdx = current.nodes.findIndex(n => n.id === nodeId)
    if (targetIdx < 0) throw new Error(`UniDesign 图元节点不存在: ${nodeId}`)

    const target = current.nodes[targetIdx]!
    if (!ALLOWED_PRIMITIVES.has(target.type)) {
      throw new Error(`节点类型 ${target.type} 不允许受限编辑`)
    }

    const nextNode: DesignShapeNode = cloneDesignNode(target)
    const editedFields = new Set(current.provenance.editedFields)
    const useSnap = patch.snap ?? current.snapToGrid

    if (patch.x !== undefined) {
      if (!Number.isFinite(patch.x) || patch.x < -4096 || patch.x > 16384) {
        throw new Error('节点 X 坐标超出受限画布边界')
      }
      nextNode.x = snapCoord(patch.x, current.gridSize, useSnap)
      editedFields.add(`${nodeId}.x`)
    }
    if (patch.y !== undefined) {
      if (!Number.isFinite(patch.y) || patch.y < -4096 || patch.y > 16384) {
        throw new Error('节点 Y 坐标超出受限画布边界')
      }
      nextNode.y = snapCoord(patch.y, current.gridSize, useSnap)
      editedFields.add(`${nodeId}.y`)
    }
    if (patch.width !== undefined) {
      if (!Number.isFinite(patch.width) || patch.width < 1 || patch.width > 16384) {
        throw new Error('节点宽度必须在 [1, 16384] 之间')
      }
      nextNode.width = snapCoord(patch.width, current.gridSize, useSnap) || 1
      editedFields.add(`${nodeId}.width`)
    }
    if (patch.height !== undefined) {
      if (!Number.isFinite(patch.height) || patch.height < 1 || patch.height > 16384) {
        throw new Error('节点高度必须在 [1, 16384] 之间')
      }
      nextNode.height = snapCoord(patch.height, current.gridSize, useSnap) || 1
      editedFields.add(`${nodeId}.height`)
    }
    if (patch.fill !== undefined) {
      const hex = normalizeDesignHexColor(patch.fill)
      if (!hex) throw new Error(`非法填充色: ${patch.fill}`)
      nextNode.fill = hex
      editedFields.add(`${nodeId}.fill`)
    }
    if (patch.stroke !== undefined) {
      const hex = normalizeDesignHexColor(patch.stroke)
      if (!hex) throw new Error(`非法描边色: ${patch.stroke}`)
      nextNode.stroke = hex
      editedFields.add(`${nodeId}.stroke`)
    }
    if (patch.opacity !== undefined) {
      if (!Number.isFinite(patch.opacity) || patch.opacity < 0 || patch.opacity > 1) {
        throw new Error('透明度必须在 [0, 1] 之间')
      }
      nextNode.opacity = Number(patch.opacity.toFixed(3))
      editedFields.add(`${nodeId}.opacity`)
    }
    if (patch.text !== undefined) {
      if (/<script\b/i.test(patch.text)) {
        throw new Error('禁止在文本节点中注入脚本标签')
      }
      nextNode.text = patch.text.slice(0, 500)
      editedFields.add(`${nodeId}.text`)
    }

    const nextNodes = current.nodes.map((n, idx) => (idx === targetIdx ? nextNode : cloneDesignNode(n)))
    const previewSvg = renderStateToSvg({
      boardId,
      name: current.name,
      width: current.width,
      height: current.height,
      background: current.background,
      nodes: nextNodes,
    })

    const nextBoard: UniDesignBoardState = Object.freeze({
      ...current,
      nodes: Object.freeze(nextNodes),
      selectedNodeId: nodeId,
      previewSvg,
      provenance: Object.freeze({
        ...current.provenance,
        currentSha256: safeDigest({
          width: current.width,
          height: current.height,
          background: current.background,
          nodes: nextNodes,
        }),
        revision: current.provenance.revision + 1,
        editedFields: Object.freeze([...editedFields]),
        updatedAt: Date.now(),
      }),
    })

    this.boards.set(boardId, nextBoard)
    this.persistBoards()

    try {
      this.bridge?.selection?.emitSelection({
        moduleId: 'unidesign',
        kind: 'design-node',
        itemIds: [nodeId],
        primaryId: nodeId,
      })
      this.bridge?.files?.writeFile(`unidesign/${boardId}.json`, JSON.stringify(nextBoard))
    } catch {
      // ignore optional capability degradation
    }

    return nextBoard
  }

  public reopenOffline(boardId: string): UniDesignBoardState {
    this.assertActive()
    this.restoreCache()
    const board = this.boards.get(boardId)
    if (!board) {
      throw new Error(`离线缓存中未找到 UniDesign 画板: ${boardId}`)
    }
    this.activeBoardId = boardId
    return board
  }

  public getBoard(boardId: string): UniDesignBoardState | null {
    return this.boards.get(boardId) ?? null
  }

  public getActiveBoard(): UniDesignBoardState | null {
    return this.activeBoardId ? this.boards.get(this.activeBoardId) ?? null : null
  }

  public listBoards(): readonly UniDesignBoardState[] {
    return Object.freeze([...this.boards.values()])
  }

  public assessExport(boardId: string, targetFormat: UniDesignExportFormat): UniDesignLossyAssessment {
    this.assertActive()
    const board = this.boards.get(boardId)
    if (!board) throw new Error(`UniDesign 画板不存在: ${boardId}`)
    return assessLossyDesignExport(board, targetFormat)
  }

  public exportBoard(
    boardId: string,
    targetFormat: UniDesignExportFormat,
    options: { readonly confirmed?: boolean } = {},
  ): UniDesignExportResult {
    this.assertActive()
    const board = this.boards.get(boardId)
    if (!board) throw new Error(`UniDesign 画板不存在: ${boardId}`)

    const assessment = assessLossyDesignExport(board, targetFormat)
    if (assessment.requiresConfirmation && options.confirmed !== true) {
      return {
        exported: false,
        confirmationRequired: true,
        assessment,
      }
    }

    let content = ''
    let mimeType = 'image/svg+xml;charset=utf-8'
    let ext = '.svg'

    if (targetFormat === 'unidesign-json') {
      mimeType = 'application/json;charset=utf-8'
      ext = '.unidesign.json'
      content = JSON.stringify({
        schemaVersion: 1,
        boardId: board.boardId,
        name: board.name,
        width: board.width,
        height: board.height,
        background: board.background,
        gridSize: board.gridSize,
        snapToGrid: board.snapToGrid,
        nodes: board.nodes,
        provenance: board.provenance,
      }, null, 2)
    } else if (targetFormat === 'txt') {
      mimeType = 'text/plain;charset=utf-8'
      ext = '.txt'
      content = [
        `Board: ${board.name} (${board.width}x${board.height})`,
        ...board.nodes.map(n => `- [${n.type}] ${n.name}${n.text ? `: ${n.text}` : ''}`),
      ].join('\n')
    } else {
      content = board.previewSvg
    }

    const baseName = board.name.replace(/[^a-zA-Z0-9._-\u4e00-\u9fa5]/g, '_') || 'board'
    return {
      exported: true,
      confirmationRequired: false,
      assessment,
      artifact: {
        fileName: `${baseName}${ext}`,
        mimeType,
        content,
        sha256: safeTextDigest(content),
        provenance: board.provenance,
      },
    }
  }

  public dispose(): void {
    this.disposed = true
    this.boards.clear()
  }
}

export function createUniDesignModule(
  fallbackStorageMap: Map<string, string> = new Map(),
): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const bridge = createEditorsHostBridge(api, 'unidesign', fallbackStorageMap)
      const service = new UniDesignWorkbenchService({ bridge })

      api.onDispose(() => {
        service.dispose()
      })

      api.registerContribution('command', 'unidesign.open', () => ({
        moduleId: 'unidesign',
        surface: 'adapter-slot',
        boards: service.listBoards(),
      }))

      api.registerContribution('command', 'unidesign.importSvg', (input: unknown) => {
        try {
          return service.importSvg(input as Parameters<UniDesignWorkbenchService['importSvg']>[0])
        } catch (err) {
          throw new Error(sanitizeEditorError(err, '导入 UniDesign SVG 失败'))
        }
      })

      api.registerContribution('command', 'unidesign.editNode', (boardId: unknown, nodeId: unknown, patch: unknown) => {
        return service.editNodeConstrained(
          String(boardId ?? ''),
          String(nodeId ?? ''),
          patch as Parameters<UniDesignWorkbenchService['editNodeConstrained']>[2],
        )
      })

      api.registerContribution('command', 'unidesign.save', (boardId: unknown, patch: unknown) => {
        return service.updateBoardMeta(
          String(boardId ?? ''),
          patch as Parameters<UniDesignWorkbenchService['updateBoardMeta']>[1],
        )
      })

      api.registerContribution('command', 'unidesign.reopen', (boardId: unknown) => {
        return service.reopenOffline(String(boardId ?? ''))
      })

      api.registerContribution('command', 'unidesign.export', (boardId: unknown, fmt: unknown, opts: unknown) => {
        return service.exportBoard(
          String(boardId ?? ''),
          fmt as UniDesignExportFormat,
          (opts as { confirmed?: boolean }) ?? {},
        )
      })

      api.registerContribution('command', 'unidesign.getState', () => ({
        active: service.getActiveBoard(),
        boards: service.listBoards(),
      }))

      api.registerContribution('view', 'unidesign.main', () => ({
        moduleId: 'unidesign',
        extensionId: 'union.unidesign',
        activeBoard: service.getActiveBoard(),
        boards: service.listBoards(),
      }))
    },
  }
}
