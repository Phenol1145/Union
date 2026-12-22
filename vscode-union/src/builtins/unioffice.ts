import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { resolveConfinedResourcePath, type SubpluginApi } from '@uni/subplugin-sdk'
import { extractOutline, extractReferencedResources, parseDocument } from '../../../vscode-unidoc/src/core/document'
import { parseOfficeBuffer } from '../../../vscode-unidoc/src/office/officeDispatcher'
import {
  assertWritableOutputPath,
  buildMinimalPdfBuffer,
  escapeOfficeHtml,
  executeConfirmedOfficeExport,
  OfficeSafetyError,
  renderOfficePreview,
  type OfficeExportTarget,
} from '../../../vscode-unidoc/src/office/officeSafety'
import {
  createEmptyCsv,
  createEmptyDocx,
  createEmptyPptx,
  createEmptyXlsx,
  createPptxFromSlides,
  createXlsxFromSheets,
} from '../../../vscode-unidoc/src/office/officeTemplates'
import type { SheetData, SlideItem } from '../../../vscode-unidoc/src/office/types'
import {
  groupOfficeFilesByCategory,
  scanOfficeFiles,
} from '../../../vscode-unidoc/src/views/officeWorkspaceModel'
import {
  buildDocumentThumbnails,
  buildPresentationThumbnails,
  buildSpreadsheetThumbnails,
  buildUnidocLayout,
} from '../../../vscode-unidoc/src/views/thumbnailModel'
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

export const moduleId = 'unioffice'
export const canonicalId = 'union.unioffice'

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

interface ActiveOfficeSession {
  docKey: string
  filePath: string
  fileName: string
  format: string
  thumbIndex: number
  thumbCount: number
  sheets?: SheetData[]
  slides?: SlideItem[]
  contentText?: string
  sourceSha256: string
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const docs = api.hostService<DocumentsFacade>('union.documents')
  const vscodeApi = getVscodeApi()
  const { registry } = ui.getModuleMetadata(moduleId)

  let disposed = false
  let activeSession: ActiveOfficeSession | null = null
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const panelSubs: DisposableHandle[] = []

  const workspaceRoot = bus.getActiveWorkspace()?.workspaceRoot || ''

  const resolveConfinedMedia = (relPath: string): string => {
    return resolveConfinedResourcePath(api.resourceRoot, relPath, api.id, 'unioffice.resource')
  }

  api.onDispose(() => {
    disposed = true
    activeSession = null
    for (const sub of panelSubs.splice(0)) {
      try {
        sub.dispose()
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

  const buildToolbarHtml = (nonce: string): string => {
    const title = activeSession ? activeSession.fileName : '未打开文档'
    const format = activeSession ? activeSession.format.toUpperCase() : 'NONE'
    const pos = activeSession && activeSession.thumbCount > 0
      ? `${activeSession.thumbIndex + 1} / ${activeSession.thumbCount}`
      : '0 / 0'
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeOfficeHtml(nonce)}'; font-src 'self' data:;">
<title>UniOffice Toolbar</title>
</head>
<body data-module="unioffice" style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 12px;">
  <div id="officeToolbarRoot">
    <strong>${escapeOfficeHtml(title)}</strong>
    <span>[${escapeOfficeHtml(format)}]</span>
    <span>(${escapeOfficeHtml(pos)})</span>
  </div>
</body>
</html>`
  }

  const openDocumentAndPreview = async (input: {
    filePath: string
    buffer?: Buffer
    viewType?: string
    panel?: VscodeWebviewPanelLike
  }) => {
    const filePath = path.resolve(input.filePath)
    const fileName = path.basename(filePath)
    const buffer = input.buffer ?? fs.readFileSync(filePath)
    const preview = renderOfficePreview(buffer, fileName)
    const ext = path.extname(fileName).replace(/^\./, '').toLowerCase()

    let sheets: SheetData[] | undefined
    let slides: SlideItem[] | undefined
    let contentText: string | undefined
    let thumbCount = 1

    if (ext === 'pdf') {
      thumbCount = preview.summary.pages ?? 1
    } else if (ext === 'md' || ext === 'udoc' || ext === 'unidoc') {
      contentText = buffer.toString('utf8')
      const doc = parseDocument(contentText, fileName)
      thumbCount = Math.max(1, buildUnidocLayout(doc).thumbnails.length)
    } else {
      const model = parseOfficeBuffer(buffer, fileName)
      if (model.type === 'spreadsheet') {
        sheets = model.sheets
        thumbCount = Math.max(1, buildSpreadsheetThumbnails(model).length)
      } else if (model.type === 'presentation') {
        slides = model.slides
        thumbCount = Math.max(1, buildPresentationThumbnails(model).length)
      } else {
        contentText = model.rawText
        thumbCount = Math.max(1, buildDocumentThumbnails(model).length)
      }
    }

    const docSnap = docs.openDocument({
      fsPath: filePath,
      uri: `file://${filePath}`,
      viewType: input.viewType ?? (ext === 'md' || ext === 'udoc' || ext === 'unidoc' ? 'unidoc.editor' : 'unidoc.officeViewer'),
      languageId: ext === 'md' ? 'markdown' : ext,
      content: contentText ?? buffer.toString('base64'),
      ownerModuleId: api.id,
      activate: true,
    })

    activeSession = {
      docKey: docSnap.docKey,
      filePath,
      fileName,
      format: ext,
      thumbIndex: 0,
      thumbCount,
      sheets,
      slides,
      contentText,
      sourceSha256: preview.sourceSha256,
    }

    if (input.panel) {
      input.panel.webview.options = { enableScripts: false }
      input.panel.webview.html = preview.html
      openPanels.add(input.panel)
      const disp = input.panel.onDidDispose(() => {
        openPanels.delete(input.panel!)
      })
      panelSubs.push(disp)
    }

    return { docSnap, preview, session: activeSession }
  }

  // ---------- 1. CustomEditors ----------
  api.registerContribution('customEditor', 'unidoc.editor', async (rawPayload: unknown) => {
    const payload = rawPayload as {
      readonly uri: string
      readonly fsPath?: string
      readonly webviewPanel: VscodeWebviewPanelLike
    }
    const targetPath = payload.fsPath || payload.uri.replace(/^file:\/\//, '')
    if (fs.existsSync(targetPath)) {
      const res = await openDocumentAndPreview({
        filePath: targetPath,
        viewType: 'unidoc.editor',
        panel: payload.webviewPanel,
      })
      return { ok: true, moduleId, viewType: 'unidoc.editor', uri: payload.uri, preview: res.preview }
    }
    const fallbackBuf = Buffer.from('# UniDoc\n\nEmpty document\n', 'utf8')
    const preview = renderOfficePreview(fallbackBuf, path.basename(targetPath || 'untitled.md'))
    payload.webviewPanel.webview.options = { enableScripts: false }
    payload.webviewPanel.webview.html = preview.html
    openPanels.add(payload.webviewPanel)
    panelSubs.push(payload.webviewPanel.onDidDispose(() => openPanels.delete(payload.webviewPanel)))
    return { ok: true, moduleId, viewType: 'unidoc.editor', uri: payload.uri, preview }
  })

  api.registerContribution('customEditor', 'unidoc.officeViewer', async (rawPayload: unknown) => {
    const payload = rawPayload as {
      readonly uri: string
      readonly fsPath?: string
      readonly webviewPanel: VscodeWebviewPanelLike
    }
    const targetPath = payload.fsPath || payload.uri.replace(/^file:\/\//, '')
    if (fs.existsSync(targetPath)) {
      const res = await openDocumentAndPreview({
        filePath: targetPath,
        viewType: 'unidoc.officeViewer',
        panel: payload.webviewPanel,
      })
      return { ok: true, moduleId, viewType: 'unidoc.officeViewer', uri: payload.uri, preview: res.preview }
    }
    const fallbackBuf = createEmptyDocx(path.basename(targetPath || 'document.docx', '.docx'))
    const preview = renderOfficePreview(fallbackBuf, path.basename(targetPath || 'document.docx'))
    payload.webviewPanel.webview.options = { enableScripts: false }
    payload.webviewPanel.webview.html = preview.html
    openPanels.add(payload.webviewPanel)
    panelSubs.push(payload.webviewPanel.onDidDispose(() => openPanels.delete(payload.webviewPanel)))
    return { ok: true, moduleId, viewType: 'unidoc.officeViewer', uri: payload.uri, preview }
  })

  // ---------- 2. Views (Webview + Tree) ----------
  api.registerContribution('view', 'unidoc.toolbar', (rawView: unknown) => {
    const wv = rawView as VscodeWebviewViewLike
    wv.webview.options = { enableScripts: false }
    wv.webview.html = buildToolbarHtml('unioffice-toolbar')
    return { ok: true, viewId: 'unidoc.toolbar', type: 'webview' }
  })

  api.registerContribution('view', 'unidoc.bottomThumbnails', (rawView: unknown) => {
    const wv = rawView as VscodeWebviewViewLike
    wv.webview.options = { enableScripts: false }
    wv.webview.html = buildToolbarHtml('unioffice-thumbs')
    return { ok: true, viewId: 'unidoc.bottomThumbnails', type: 'webview' }
  })

  api.registerContribution('view', 'unidoc.officeWorkspace', () => {
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
      return [{ id: 'unidoc.officeWorkspace:empty', label: '当前工作区暂无 Office 文档', description: 'unioffice' }]
    }
    const scanned = scanOfficeFiles([workspaceRoot], { maxFiles: 100 })
    const groups = groupOfficeFilesByCategory(scanned.entries)
    if (groups.length === 0) {
      return [{ id: 'unidoc.officeWorkspace:none', label: '未找到 .docx/.xlsx/.pptx/.udoc 文件', description: 'unioffice' }]
    }
    return groups.map((g) => ({
      id: `unidoc.officeWorkspace:group:${g.category}`,
      label: g.label,
      description: `${g.files.length} file(s)`,
    }))
  })

  api.registerContribution('view', 'unidoc.outline', () => {
    if (!activeSession?.contentText) {
      return [{ id: 'unidoc.outline:empty', label: '打开长文文档后显示大纲', description: 'unioffice' }]
    }
    const doc = parseDocument(activeSession.contentText, activeSession.fileName)
    return extractOutline(doc).map((item) => ({
      id: `unidoc.outline:${item.id}`,
      label: item.title,
      description: `H${item.level}`,
    }))
  })

  api.registerContribution('view', 'unidoc.resources', () => {
    if (!activeSession?.contentText) {
      return [{ id: 'unidoc.resources:empty', label: '暂无引用资源', description: 'unioffice' }]
    }
    const doc = parseDocument(activeSession.contentText, activeSession.fileName)
    return extractReferencedResources(doc).map((r) => ({
      id: `unidoc.resources:${r.blockId}`,
      label: r.protocolUri,
      description: r.category,
    }))
  })

  // ---------- 3. Commands ----------
  const createSyntheticFile = async (arg: unknown, kind: 'docx' | 'xlsx' | 'csv' | 'pptx' | 'udoc' | 'md') => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      outputPath?: string
      title?: string
      sheets?: SheetData[]
      slides?: SlideItem[]
      content?: string
    }
    const targetDir = workspaceRoot || process.cwd()
    const defaultName = `synthetic.${kind}`
    const targetPath = opts.outputPath || path.join(targetDir, defaultName)
    const safePath = assertWritableOutputPath(targetPath, opts.outputPath ? undefined : targetDir)

    let data: Buffer
    if (kind === 'docx') {
      data = createEmptyDocx(opts.title || 'Synthetic Word')
    } else if (kind === 'xlsx') {
      data = opts.sheets ? createXlsxFromSheets(opts.sheets) : createEmptyXlsx(opts.title || 'Sheet1')
    } else if (kind === 'csv') {
      data = Buffer.from(createEmptyCsv(), 'utf8')
    } else if (kind === 'pptx') {
      data = opts.slides ? createPptxFromSlides(opts.slides, opts.title) : createEmptyPptx(opts.title || 'Synthetic Deck')
    } else if (kind === 'md') {
      data = Buffer.from(opts.content ?? `# ${opts.title || 'Document'}\n\nBody\n`, 'utf8')
    } else {
      data = Buffer.from(
        JSON.stringify(
          {
            version: 1,
            id: `doc_${Date.now()}`,
            title: opts.title || 'Synthetic UniDoc',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            blocks: [{ id: 'blk_1', type: 'heading', content: opts.title || 'Synthetic UniDoc', meta: { level: 1 } }],
          },
          null,
          2,
        ),
        'utf8',
      )
    }

    await fs.promises.mkdir(path.dirname(safePath), { recursive: true })
    await fs.promises.writeFile(safePath, data)
    const opened = await openDocumentAndPreview({ filePath: safePath, buffer: data })
    return {
      ok: true,
      moduleId,
      filePath: safePath,
      sha256: createHash('sha256').update(data).digest('hex'),
      preview: opened.preview,
    }
  }

  const customCommands: Record<string, (...args: unknown[]) => unknown> = {
    'unidoc.newDocument': (arg?: unknown) => createSyntheticFile(arg, 'udoc'),
    'unidoc.newWord': (arg?: unknown) => createSyntheticFile(arg, 'docx'),
    'unidoc.newSheet': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { outputPath?: string }
      const kind = opts.outputPath?.toLowerCase().endsWith('.csv') ? 'csv' : 'xlsx'
      return createSyntheticFile(arg, kind)
    },
    'unidoc.newPresentation': (arg?: unknown) => createSyntheticFile(arg, 'pptx'),
    'unidoc.open': async (arg?: unknown) => {
      const filePath = typeof arg === 'string' ? arg : (arg as { filePath?: string } | undefined)?.filePath
      if (!filePath) return { ok: false, moduleId, errorCode: 'INVALID_INPUT', errorMessage: 'filePath is required' }
      const opened = await openDocumentAndPreview({ filePath })
      return { ok: true, moduleId, filePath, preview: opened.preview, docKey: opened.docSnap.docKey }
    },
    'unidoc.openOfficeFile': async (arg?: unknown) => {
      const filePath = typeof arg === 'string' ? arg : (arg as { filePath?: string } | undefined)?.filePath
      if (!filePath) return { ok: false, moduleId, errorCode: 'INVALID_INPUT', errorMessage: 'filePath is required' }
      const opened = await openDocumentAndPreview({ filePath })
      return { ok: true, moduleId, filePath, preview: opened.preview, docKey: opened.docSnap.docKey }
    },
    'unidoc.exportMarkdown': async (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        outputPath?: string
        confirmed?: boolean
        allowedRoot?: string
        contentText?: string
        sourceFileName?: string
      }
      const outPath = opts.outputPath || path.join(workspaceRoot || process.cwd(), 'export.md')
      return executeConfirmedOfficeExport({
        sourceFileName: opts.sourceFileName || activeSession?.fileName || 'document.udoc',
        targetFormat: 'md',
        outputPath: outPath,
        contentText: opts.contentText ?? activeSession?.contentText ?? '# Exported\n',
        confirmed: opts.confirmed,
        allowedRoot: opts.allowedRoot,
      })
    },
    'unidoc.convertWithLibreOffice': async (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        sourceFileName?: string
        targetFormat?: OfficeExportTarget
        outputPath?: string
        confirmed?: boolean
        allowedRoot?: string
        sheets?: SheetData[]
        slides?: SlideItem[]
        contentText?: string
      }
      if (!opts.outputPath || !opts.targetFormat) {
        return { ok: false, moduleId, errorCode: 'INVALID_INPUT', errorMessage: 'outputPath and targetFormat are required' }
      }
      return executeConfirmedOfficeExport({
        sourceFileName: opts.sourceFileName || activeSession?.fileName || 'workbook.xlsx',
        targetFormat: opts.targetFormat,
        outputPath: opts.outputPath,
        sheets: opts.sheets ?? activeSession?.sheets,
        slides: opts.slides ?? activeSession?.slides,
        contentText: opts.contentText ?? activeSession?.contentText,
        confirmed: opts.confirmed,
        allowedRoot: opts.allowedRoot,
      })
    },
    'unidoc.checkOfficeBackend': () => ({
      ok: true,
      moduleId,
      mode: vscodeApi?.workspace?.getConfiguration?.('unidoc')?.get<string>('libreofficeBackend') ?? 'auto',
      localFallbackAvailable: true,
    }),
    'unidoc.prevThumbnail': () => {
      if (!activeSession) return { ok: false, moduleId, reason: 'NO_ACTIVE_SESSION' }
      activeSession.thumbIndex = Math.max(0, activeSession.thumbIndex - 1)
      return { ok: true, moduleId, activeThumbnailIndex: activeSession.thumbIndex, total: activeSession.thumbCount }
    },
    'unidoc.nextThumbnail': () => {
      if (!activeSession) return { ok: false, moduleId, reason: 'NO_ACTIVE_SESSION' }
      activeSession.thumbIndex = Math.min(Math.max(0, activeSession.thumbCount - 1), activeSession.thumbIndex + 1)
      return { ok: true, moduleId, activeThumbnailIndex: activeSession.thumbIndex, total: activeSession.thumbCount }
    },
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

  // ---------- 4. Programmatic Session Bridge ----------
  api.registerContribution('event', 'unioffice.session', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getState' }) as {
      readonly action?: string
      readonly relPath?: string
      readonly filePath?: string
      readonly targetPath?: string
      readonly allowedRoot?: string
      readonly bufferBase64?: string
      readonly content?: string
      readonly targetFormat?: OfficeExportTarget
      readonly confirmed?: boolean
      readonly sheets?: SheetData[]
      readonly slides?: SlideItem[]
      readonly docKey?: string
    }
    switch (req.action) {
      case 'resolveResource':
        return resolveConfinedMedia(req.relPath ?? 'media/unidoc.svg')
      case 'openAndPreview': {
        if (!req.filePath) throw new Error('filePath is required')
        const buf = req.bufferBase64 ? Buffer.from(req.bufferBase64, 'base64') : undefined
        return openDocumentAndPreview({ filePath: req.filePath, buffer: buf })
      }
      case 'previewBuffer': {
        const buf = req.bufferBase64
          ? Buffer.from(req.bufferBase64, 'base64')
          : req.content !== undefined
            ? Buffer.from(req.content, 'utf8')
            : buildMinimalPdfBuffer('Sample', ['Preview'])
        return renderOfficePreview(buf, path.basename(req.filePath || 'sample.md'))
      }
      case 'stageDraft': {
        const docKey = req.docKey || activeSession?.docKey
        if (!docKey) throw new Error('No active UniOffice document')
        return docs.stageDocumentDraft({
          moduleId: api.id,
          docKey,
          content: req.content ?? '',
        })
      }
      case 'saveDocument': {
        const docKey = req.docKey || activeSession?.docKey
        if (!docKey) throw new Error('No active UniOffice document')
        const doc = docs.getDocument(docKey)
        if (!doc) throw new Error('Document not found in bus')
        const writePath = req.targetPath || doc.fsPath
        return docs.saveDocument({
          moduleId: api.id,
          docKey,
          persist: async ({ content }) => {
            const safe = assertWritableOutputPath(writePath, req.allowedRoot)
            await fs.promises.writeFile(safe, content, 'utf8')
            return { revision: `rev-${createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)}` }
          },
        })
      }
      case 'exportConfirmed': {
        return executeConfirmedOfficeExport({
          sourceFileName: req.filePath ? path.basename(req.filePath) : (activeSession?.fileName || 'workbook.xlsx'),
          targetFormat: req.targetFormat || 'xlsx',
          outputPath: req.targetPath || path.join(workspaceRoot || process.cwd(), 'export.xlsx'),
          sheets: req.sheets ?? activeSession?.sheets,
          slides: req.slides ?? activeSession?.slides,
          contentText: req.content ?? activeSession?.contentText,
          confirmed: req.confirmed,
          allowedRoot: req.allowedRoot,
        })
      }
      case 'requestFencedPreview': {
        const docKey = req.docKey || activeSession?.docKey
        if (!docKey) throw new Error('No active UniOffice document')
        return docs.requestPreview({
          moduleId: api.id,
          docKey,
          requireActiveDocument: true,
          render: async (_signal, snap) => {
            const res = renderOfficePreview(Buffer.from(snap.content, 'utf8'), path.basename(snap.uri))
            return { html: res.html, summary: `${res.kind}:${res.sourceSha256}` }
          },
        })
      }
      case 'recoverDraft': {
        const docKey = req.docKey || activeSession?.docKey
        const doc = docKey ? docs.getDocument(docKey) : undefined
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
          activeSession,
          activeBusDocument: bus.getActiveDocument(),
          openPanelsCount: openPanels.size,
        }
    }
  })
}

export { OfficeSafetyError }
