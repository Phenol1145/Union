import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { DesignBoardRecord, DesignShapeNode, DesignShapeType } from '@uni/gateway-client'
import { resolveConfinedResourcePath, type SubpluginApi } from '@uni/subplugin-sdk'
import {
  applyConstrainedBoardEdit,
  buildFallbackBoardSvg,
  createDefaultShapeNode,
  escapeHtml,
  normalizeBakeTargets,
  sanitizeSvgMarkup,
  type ConstrainedNodeEdit,
} from '../../../vscode-unidesign/src/designHelpers'
import {
  assertWritableDesignPath,
  computeSvgProvenance,
  type SvgProvenanceRecord,
} from '../../../vscode-unidesign/src/designProvenance'
import { buildSidebarHtml } from '../../../vscode-unidesign/src/sidebarHtml'
import { buildStudioHtml } from '../../../vscode-unidesign/src/studioHtml'
import type {
  DisposableHandle,
  DocumentIdentityInput,
  DocumentOpenInput,
  DocumentSnapshot,
  DraftRecord,
  DraftScope,
} from '../services/types.js'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unidesign'
export const canonicalId = 'union.unidesign'

interface VscodeUiHostFacade {
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  getActiveDocument(): DocumentSnapshot | undefined
}

interface DocumentsFacade {
  openDocument(input: DocumentOpenInput): DocumentSnapshot
  getDocument(docKeyOrInput: string | DocumentIdentityInput): DocumentSnapshot | undefined
  setActiveDocument(docKeyOrInput: string | DocumentIdentityInput): DocumentSnapshot
  stageDocumentDraft(opts: { readonly moduleId: string; readonly docKey: string; readonly content: string }): {
    readonly docVersion: number
    readonly draftVersion: number
  }
  saveDocument(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly persist: (doc: { readonly docKey: string; readonly content: string; readonly version: number; readonly revision: string }) => Promise<{ readonly revision: string }>
  }): Promise<{ readonly ok: boolean; readonly revision?: string; readonly error?: string; readonly draftPreserved: boolean }>
  requestPreview(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly requireSameFocus?: boolean
    readonly requireActiveDocument?: boolean
    readonly render: (signal: AbortSignal, doc: { readonly docKey: string; readonly uri: string; readonly content: string; readonly version: number }) => Promise<{ readonly html: string; readonly summary?: string }>
  }): Promise<
    | { readonly ok: true; readonly preview: { readonly docKey: string; readonly docVersion: number; readonly html: string; readonly summary?: string }; readonly requestId: string }
    | { readonly ok: false; readonly stale: boolean; readonly reason: string; readonly message: string; readonly requestId: string }
  >
  listRecoverableDrafts(filter?: { readonly workspaceId?: string; readonly moduleId?: string; readonly docKey?: string }): readonly DraftRecord[]
  recoverDraft<T = unknown>(scope: DraftScope): DraftRecord<T> | undefined
  discardDraft(scope: DraftScope): boolean
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

interface DesignBoardSession {
  board: DesignBoardRecord
  docKey: string
  filePath?: string
  provenance: SvgProvenanceRecord
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const docs = api.hostService<DocumentsFacade>('union.documents')
  const vscodeApi = getVscodeApi()
  const { registry } = ui.getModuleMetadata(moduleId)

  let disposed = false
  const boards = new Map<string, DesignBoardSession>()
  let activeBoardId = ''
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: DisposableHandle[] = []

  const workspaceRoot = bus.getActiveWorkspace()?.workspaceRoot || ''

  const resolveConfinedMedia = (relPath: string): string => {
    return resolveConfinedResourcePath(api.resourceRoot, relPath, api.id, 'unidesign.resource')
  }

  api.onDispose(() => {
    disposed = true
    boards.clear()
    activeBoardId = ''
    for (const d of disposables.splice(0)) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore
      }
    }
    openPanels.clear()
  })

  const createDefaultBoard = (opts?: {
    boardId?: string
    name?: string
    width?: number
    height?: number
    nodes?: DesignShapeNode[]
    filePath?: string
  }): DesignBoardSession => {
    const id = opts?.boardId?.trim() || `board_${boards.size + 1}`
    const now = Date.now()
    const board: DesignBoardRecord = {
      id,
      fileId: 'local-file-1',
      pageId: 'local-page-1',
      name: opts?.name?.trim() || `Board ${boards.size + 1}`,
      width: opts?.width && opts.width > 0 ? opts.width : 800,
      height: opts?.height && opts.height > 0 ? opts.height : 600,
      background: '#0f172a',
      layoutMode: 'none',
      cssLayoutProps: {},
      nodes: opts?.nodes ?? [createDefaultShapeNode('rect', 0, { id: 'node_1', name: 'Card', x: 32, y: 32, width: 160, height: 96 })],
      pointerId: `ptr:design:${id}`,
      canonicalHash: createHash('sha256').update(id, 'utf8').digest('hex'),
      createdAt: now,
      updatedAt: now,
    }
    const svg = buildFallbackBoardSvg(board)
    const provenance = computeSvgProvenance(svg, opts?.filePath)
    const targetPath = opts?.filePath || path.join(workspaceRoot || process.cwd(), `${id}.svg`)
    const docSnap = docs.openDocument({
      fsPath: targetPath,
      uri: `file://${targetPath}`,
      viewType: 'unidesign.studio',
      languageId: 'xml',
      content: provenance.sanitizedSvg,
      ownerModuleId: api.id,
      activate: true,
    })
    const session: DesignBoardSession = {
      board,
      docKey: docSnap.docKey,
      filePath: opts?.filePath,
      provenance,
    }
    boards.set(id, session)
    activeBoardId = id
    return session
  }

  const getActiveSession = (): DesignBoardSession => {
    if (activeBoardId && boards.has(activeBoardId)) {
      return boards.get(activeBoardId)!
    }
    return createDefaultBoard()
  }

  const previewSvgContent = (rawSvg: string, opts?: { boardId?: string; name?: string; filePath?: string }) => {
    const provenance = computeSvgProvenance(rawSvg, opts?.filePath)
    const id = opts?.boardId?.trim() || `svg_${boards.size + 1}`
    const now = Date.now()
    const board: DesignBoardRecord = {
      id,
      fileId: 'local-file-1',
      pageId: 'local-page-1',
      name: opts?.name?.trim() || (opts?.filePath ? path.basename(opts.filePath) : 'Imported SVG'),
      width: 800,
      height: 600,
      background: '#0f172a',
      layoutMode: 'none',
      cssLayoutProps: {},
      nodes: [],
      pointerId: `ptr:design:${id}`,
      canonicalHash: provenance.sanitizedSha256,
      createdAt: now,
      updatedAt: now,
    }
    const docPath = opts?.filePath || path.join(workspaceRoot || process.cwd(), `${id}.svg`)
    const docSnap = docs.openDocument({
      fsPath: docPath,
      uri: `file://${docPath}`,
      viewType: 'unidesign.studio',
      languageId: 'xml',
      content: provenance.sanitizedSvg,
      ownerModuleId: api.id,
      activate: true,
    })
    const session: DesignBoardSession = {
      board,
      docKey: docSnap.docKey,
      filePath: opts?.filePath,
      provenance,
    }
    boards.set(id, session)
    activeBoardId = id
    return session
  }

  const applyEditOnBoard = (boardId: string | undefined, edit: ConstrainedNodeEdit) => {
    const session = (boardId && boards.get(boardId)) || getActiveSession()
    const edited = applyConstrainedBoardEdit(session.board, edit)
    const provenance = computeSvgProvenance(edited.svg, session.filePath)
    session.board = edited.board
    session.provenance = provenance
    docs.stageDocumentDraft({
      moduleId: api.id,
      docKey: session.docKey,
      content: provenance.sanitizedSvg,
    })
    return {
      board: session.board,
      docKey: session.docKey,
      svg: provenance.sanitizedSvg,
      sourceSha256: provenance.sourceSha256,
      sanitizedSha256: provenance.sanitizedSha256,
    }
  }

  const saveBoardSvgFile = async (opts: {
    boardId?: string
    outputPath: string
    allowedRoot?: string
  }) => {
    const session = (opts.boardId && boards.get(opts.boardId)) || getActiveSession()
    const svgToSave = session.provenance.sanitizedSvg
    docs.stageDocumentDraft({
      moduleId: api.id,
      docKey: session.docKey,
      content: svgToSave,
    })

    let errorCode: string | undefined
    const res = await docs.saveDocument({
      moduleId: api.id,
      docKey: session.docKey,
      persist: async ({ content }) => {
        try {
          const safe = assertWritableDesignPath(opts.outputPath, opts.allowedRoot)
          await fs.promises.mkdir(path.dirname(safe), { recursive: true })
          const tmp = path.join(path.dirname(safe), `.${path.basename(safe)}.unidesign-tmp-${Date.now().toString(36)}`)
          await fs.promises.writeFile(tmp, content, 'utf8')
          await fs.promises.rename(tmp, safe)
          session.filePath = safe
          return { revision: `rev-${createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)}` }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg.startsWith('READ_ONLY_PATH')) errorCode = 'READ_ONLY_PATH'
          else if (msg.startsWith('UNSAFE_PATH')) errorCode = 'UNSAFE_PATH'
          throw err
        }
      },
    })

    return {
      ...res,
      ...(errorCode ? { errorCode } : {}),
      sourceSha256: session.provenance.sourceSha256,
      sanitizedSha256: session.provenance.sanitizedSha256,
      docKey: session.docKey,
    }
  }

  const openStudioPanel = (opts?: { boardId?: string; title?: string }) => {
    const session = (opts?.boardId && boards.get(opts.boardId)) || getActiveSession()
    const nonce = randomBytes(16).toString('hex')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: 'unidesign.studio',
      title: opts?.title || `UniDesign Studio · ${session.board.name}`,
      html: buildStudioHtml(nonce, "'self'", opts?.title || 'UniDesign Studio'),
    })
    panel.webview.options = { enableScripts: true }

    const msgSub = panel.webview.onDidReceiveMessage?.(async (rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      if (msg.type === 'ready' || msg.type === 'refresh') {
        await panel.webview.postMessage?.({
          type: 'state',
          connected: false,
          serverUrl: 'local-offline',
          files: [{ id: session.board.fileId, name: 'Design System' }],
          pages: [{ id: session.board.pageId, fileId: session.board.fileId, name: 'Page 1' }],
          boards: Array.from(boards.values()).map((s) => s.board),
          activeFileId: session.board.fileId,
          activePageId: session.board.pageId,
          activeBoardId: session.board.id,
          activeBoard: session.board,
          boardSvg: session.provenance.sanitizedSvg,
          sourceSha256: session.provenance.sourceSha256,
          tokenSets: [],
          components: [],
          imageMaterials: [],
          fontMaterials: [],
        })
      } else if (msg.type === 'importSvg' && typeof msg.svgText === 'string') {
        const imported = previewSvgContent(msg.svgText, {
          name: typeof msg.name === 'string' ? msg.name : undefined,
        })
        await panel.webview.postMessage?.({
          type: 'boardUpdated',
          board: imported.board,
          boardSvg: imported.provenance.sanitizedSvg,
          sourceSha256: imported.provenance.sourceSha256,
        })
      }
    })
    if (msgSub) disposables.push(msgSub)
    openPanels.add(panel)
    panel.onDidDispose(() => {
      openPanels.delete(panel)
      msgSub?.dispose()
    })
    return { panel, session }
  }

  // ---------- 1. Views ----------
  api.registerContribution('view', 'unidesign.sidebar', (rawView: unknown) => {
    const wv = rawView as VscodeWebviewViewLike
    const nonce = randomBytes(16).toString('hex')
    wv.webview.options = { enableScripts: true }
    const msgSub = wv.webview.onDidReceiveMessage?.(async (rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as { type?: string }
      if (msg.type === 'ready' || msg.type === 'refresh') {
        const list = Array.from(boards.values()).map((s) => s.board)
        await wv.webview.postMessage?.({
          type: 'overview',
          connected: false,
          serverUrl: 'local-offline',
          files: [{ id: 'local-file-1', name: 'Design System', syncMode: 'local' }],
          pagesByFile: { 'local-file-1': [{ id: 'local-page-1', name: 'Page 1' }] },
          boardsByFile: { 'local-file-1': list },
          tokenSets: [],
          components: [],
          imageMaterials: [],
          fontMaterials: [],
        })
      }
    })
    if (msgSub) disposables.push(msgSub)
    wv.webview.html = buildSidebarHtml(nonce, "'self'", 'UniDesign')
    return { ok: true, viewId: 'unidesign.sidebar', type: 'webview', iconResource: 'media/unidesign.svg' }
  })

  // ---------- 2. Commands ----------
  const customCommands: Record<string, (...args: unknown[]) => unknown> = {
    'unidesign.openStudio': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { boardId?: string; filePath?: string; svgText?: string }
      if (opts.svgText) {
        previewSvgContent(opts.svgText, { boardId: opts.boardId, filePath: opts.filePath })
      } else if (opts.filePath && fs.existsSync(opts.filePath)) {
        previewSvgContent(fs.readFileSync(opts.filePath, 'utf8'), { boardId: opts.boardId, filePath: opts.filePath })
      }
      const { panel, session } = openStudioPanel({ boardId: opts.boardId })
      return {
        ok: true,
        moduleId,
        viewType: panel.viewType,
        boardId: session.board.id,
        sourceSha256: session.provenance.sourceSha256,
        sanitizedSvg: session.provenance.sanitizedSvg,
      }
    },
    'unidesign.createFile': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { name?: string; filePath?: string }
      const s = createDefaultBoard({ name: opts.name, filePath: opts.filePath })
      return {
        ok: true,
        moduleId,
        boardId: s.board.id,
        docKey: s.docKey,
        sourceSha256: s.provenance.sourceSha256,
      }
    },
    'unidesign.createBoard': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        boardId?: string
        name?: string
        width?: number
        height?: number
        nodes?: DesignShapeNode[]
        filePath?: string
      }
      const s = createDefaultBoard(opts)
      return {
        ok: true,
        moduleId,
        boardId: s.board.id,
        docKey: s.docKey,
        sourceSha256: s.provenance.sourceSha256,
        svg: s.provenance.sanitizedSvg,
      }
    },
    'unidesign.bakeProduct': async (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        boardId?: string
        outputDir?: string
        allowedRoot?: string
        targets?: string[]
      }
      const session = (opts.boardId && boards.get(opts.boardId)) || getActiveSession()
      const targets = normalizeBakeTargets(opts.targets)
      const outDir = opts.outputDir || path.join(workspaceRoot || process.cwd(), 'productRoot')
      const svgOut = path.join(outDir, `${session.board.id}.svg`)
      const safeSvgOut = assertWritableDesignPath(svgOut, opts.allowedRoot)
      await fs.promises.mkdir(path.dirname(safeSvgOut), { recursive: true })
      await fs.promises.writeFile(safeSvgOut, session.provenance.sanitizedSvg, 'utf8')
      const manifestPath = path.join(path.dirname(safeSvgOut), `${session.board.id}.provenance.json`)
      const manifest = {
        boardId: session.board.id,
        targets,
        sourceSha256: session.provenance.sourceSha256,
        sanitizedSha256: session.provenance.sanitizedSha256,
        svgFile: path.basename(safeSvgOut),
      }
      await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      return {
        ok: true,
        moduleId,
        artifacts: [safeSvgOut, manifestPath],
        manifest,
      }
    },
    'unidesign.refresh': () => ({
      ok: true,
      moduleId,
      activeBoardId,
      boardCount: boards.size,
    }),
    'unidesign.checkServer': () => ({
      ok: true,
      moduleId,
      serverUrl: vscodeApi?.workspace?.getConfiguration?.('unidesign')?.get<string>('serverUrl') ?? 'auto',
      localSvgFallbackAvailable: true,
    }),
    'unidesign.setServerUrl': () => ({
      ok: true,
      moduleId,
      serverUrl: 'auto',
    }),
  }

  for (const [cmdId, handler] of Object.entries(customCommands)) {
    api.registerContribution('command', cmdId, handler)
  }

  for (const cmdId of registry.commands) {
    if (cmdId in customCommands) continue
    api.registerContribution('command', cmdId, async (...args: unknown[]) => ({
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: cmdId,
      argsCount: args.length,
    }))
  }

  // ---------- 3. Programmatic Session Bridge ----------
  api.registerContribution('event', 'unidesign.session', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getState' }) as {
      readonly action?: string
      readonly relPath?: string
      readonly svgText?: string
      readonly filePath?: string
      readonly outputPath?: string
      readonly allowedRoot?: string
      readonly boardId?: string
      readonly name?: string
      readonly nodeId?: string
      readonly nodeType?: DesignShapeType
      readonly edit?: ConstrainedNodeEdit
    }
    switch (req.action) {
      case 'resolveResource':
        return resolveConfinedMedia(req.relPath ?? 'media/unidesign.svg')
      case 'previewSvg': {
        const raw = req.svgText ?? (req.filePath ? fs.readFileSync(req.filePath, 'utf8') : '')
        const session = previewSvgContent(raw, {
          boardId: req.boardId,
          name: req.name,
          filePath: req.filePath,
        })
        return {
          boardId: session.board.id,
          docKey: session.docKey,
          provenance: session.provenance,
          previewHtml: `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src 'self' data:; img-src data:;"></head><body data-module="unidesign" data-source-sha256="${escapeHtml(session.provenance.sourceSha256)}">${session.provenance.sanitizedSvg}</body></html>`,
        }
      }
      case 'sanitizeSvg':
        return sanitizeSvgMarkup(req.svgText ?? '')
      case 'editNode': {
        if (!req.edit) throw new Error('edit payload is required')
        return applyEditOnBoard(req.boardId, req.edit)
      }
      case 'addNode': {
        const session = (req.boardId && boards.get(req.boardId)) || getActiveSession()
        const newNode = createDefaultShapeNode(req.nodeType ?? 'rect', session.board.nodes.length, {
          id: req.nodeId,
        })
        session.board = { ...session.board, nodes: [...session.board.nodes, newNode] }
        session.provenance = computeSvgProvenance(buildFallbackBoardSvg(session.board), session.filePath)
        docs.stageDocumentDraft({
          moduleId: api.id,
          docKey: session.docKey,
          content: session.provenance.sanitizedSvg,
        })
        return {
          board: session.board,
          svg: session.provenance.sanitizedSvg,
          sourceSha256: session.provenance.sourceSha256,
        }
      }
      case 'saveSvg': {
        if (!req.outputPath) throw new Error('outputPath is required')
        return saveBoardSvgFile({
          boardId: req.boardId,
          outputPath: req.outputPath,
          allowedRoot: req.allowedRoot,
        })
      }
      case 'reopenSvg': {
        const target = req.filePath || req.outputPath
        if (!target) throw new Error('filePath is required')
        const raw = fs.readFileSync(target, 'utf8')
        const session = previewSvgContent(raw, { boardId: req.boardId, filePath: target })
        return {
          boardId: session.board.id,
          docKey: session.docKey,
          sourceSha256: session.provenance.sourceSha256,
          sanitizedSvg: session.provenance.sanitizedSvg,
        }
      }
      case 'requestFencedPreview': {
        const session = (req.boardId && boards.get(req.boardId)) || getActiveSession()
        return docs.requestPreview({
          moduleId: api.id,
          docKey: session.docKey,
          requireActiveDocument: true,
          render: async (_signal, snap) => {
            const prov = computeSvgProvenance(snap.content, snap.uri)
            return { html: prov.sanitizedSvg, summary: `svg:${prov.sourceSha256}` }
          },
        })
      }
      case 'recoverDraft': {
        const session = (req.boardId && boards.get(req.boardId)) || getActiveSession()
        const doc = docs.getDocument(session.docKey)
        if (!doc) return undefined
        return docs.recoverDraft({
          workspaceId: doc.workspaceId,
          docKey: doc.docKey,
          moduleId: api.id,
          kind: 'document',
        })
      }
      case 'getState':
      default:
        return {
          moduleId,
          disposed,
          activeBoardId,
          boardCount: boards.size,
          openPanelsCount: openPanels.size,
          activeBusDocument: bus.getActiveDocument(),
        }
    }
  })
}
