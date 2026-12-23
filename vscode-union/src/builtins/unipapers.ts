import { pathToFileURL } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  buildExternalMountRegisterPayload,
  buildFolderMountModeItems,
  discoverUniStorageAvailability,
  registerWorkingDirMount,
  resolveUniStorageMountQuery,
  type ManagedFolderCandidate,
  type UniStorageAvailabilityResult,
  type UniStorageMountLike,
  type UniStorageZoneLike,
} from '../../../vscode-unipapers/src/folderMountHelper'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'unipapers'
export const canonicalId = 'union.unipapers'
export const PDF_VIEWER_VIEW_TYPE = 'unipapers.pdfViewer'

export const UNIPAPERS_TRANSIENT_DRAFT_NOTICE =
  '未保存的会话内批注草稿/临时覆盖层仅保留在当前阅读窗口，窗口重启或关闭后将丢失；已保存批注会持久化保留且不会修改原始 PDF 文件。'

const STATE_URI = 'union-state:///unipapers/store.json'
const STATE_MODULE_SCOPE = 'union.unipapers:state'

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
  openWithDefaultEditor?(uri: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
  subscribeSelection(
    moduleId: string,
    fn: (sel: {
      readonly kind: string
      readonly itemIds: readonly string[]
      readonly primaryId?: string
      readonly metadata?: Readonly<Record<string, unknown>>
    }) => void,
  ): { dispose(): void }
}

interface SelectionFacade {
  emitSelection(input: {
    readonly docKey?: string
    readonly kind: 'pdf-annotation' | 'custom'
    readonly itemIds?: readonly string[]
    readonly primaryId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }): unknown
}

interface CapabilitiesFacade {
  getModule(moduleId: string): {
    readonly id: string
    readonly state: string
    readonly enabled: boolean
    readonly capabilities: readonly string[]
  } | undefined
  hasCapability(moduleId: string, capability: string): boolean
}

interface DocumentsFacade {
  openDocument(input: {
    readonly uri?: string
    readonly fsPath?: string
    readonly scheme?: string
    readonly viewType?: string
    readonly content?: string
    readonly activate?: boolean
  }): { readonly docKey: string; readonly workspaceId: string }
  stageDocumentDraft(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly content: string
  }): unknown
  recoverDraft<T = unknown>(scope: {
    readonly workspaceId: string
    readonly docKey: string
    readonly moduleId: string
    readonly kind?: string
  }): { readonly payload?: T } | undefined
}

export interface PaperPageContent {
  readonly page: number
  readonly text: string
  readonly pageDigest: string
}

export interface PaperDocumentRecord {
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly uriString: string
  readonly status: 'available' | 'moved' | 'missing'
  readonly movedToPath?: string
  readonly pages: readonly PaperPageContent[]
  readonly binaryDigest?: string
  readonly docDigest: string
  readonly lastPage: number
  readonly updatedAt: number
}

export interface PaperSelectionProvenance {
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly uriString: string
  readonly page: number
  readonly startOffset: number
  readonly endOffset: number
  readonly anchor: string
  readonly selectedText: string
  readonly pageDigest: string
  readonly digest: string
  readonly sourceUri: string
  readonly capturedAt: number
}

export interface PaperAnnotationRecord {
  readonly id: string
  readonly dedupKey: string
  readonly idempotencyKey?: string
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly sourceUri: string
  readonly selectedText: string
  readonly note: string
  readonly color: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface TransientAnnotationOverlay {
  readonly docId: string
  readonly page: number
  readonly note: string
  readonly startOffset?: number
  readonly endOffset?: number
  readonly persisted: false
  readonly notice: string
  readonly updatedAt: number
}

export interface JumpToSourceResult {
  readonly ok: true
  readonly docId: string
  readonly title: string
  readonly fsPath: string
  readonly page: number
  readonly anchor: string
  readonly digest: string
  readonly selectedText: string
  readonly pageText: string
}

interface PersistedPapersState {
  papers: PaperDocumentRecord[]
  annotations: PaperAnnotationRecord[]
  activeDocId: string | null
  activePage: number
  activeSelection: PaperSelectionProvenance | null
  workingDir: string | null
  mounts: ManagedFolderCandidate[]
}

export class UniPapersRuntimeError extends Error {
  readonly code: string
  readonly details?: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'UniPapersRuntimeError'
    this.code = code
    this.details = details
  }
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

export function parsePdfPagesFromText(docId: string, rawText: string): readonly PaperPageContent[] {
  const normalized = rawText.replace(/\r\n/g, '\n')
  const markerRegex = /^%\s*PAGE\s+(\d+)\s*:?\s*$/gim
  const markers: Array<{ page: number; headerEnd: number; headerStart: number }> = []
  let m: RegExpExecArray | null
  while ((m = markerRegex.exec(normalized)) !== null) {
    markers.push({
      page: Math.max(1, Number(m[1])),
      headerStart: m.index,
      headerEnd: m.index + m[0].length,
    })
  }

  const rawPages: Array<{ page: number; text: string }> = []
  if (markers.length > 0) {
    for (let i = 0; i < markers.length; i++) {
      const start = markers[i]!.headerEnd
      const end = i + 1 < markers.length ? markers[i + 1]!.headerStart : normalized.length
      const slice = normalized.slice(start, end).trim()
      rawPages.push({
        page: markers[i]!.page,
        text: slice || `[Page ${markers[i]!.page}]`,
      })
    }
  } else {
    // Also support PDF form-feed page breaks (\f) or literal Tj text blocks
    const split = normalized.split('\f').map((s) => s.trim()).filter(Boolean)
    if (split.length > 1) {
      split.forEach((txt, idx) => rawPages.push({ page: idx + 1, text: txt }))
    } else {
      const tjMatches = [...normalized.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)]
        .map((hit) => hit[1]!.replace(/\\([()\\])/g, '$1'))
        .filter((s) => s.trim().length > 0)
      const body = tjMatches.length > 0 ? tjMatches.join(' ') : normalized.trim()
      rawPages.push({ page: 1, text: body || `[PDF:${docId}]` })
    }
  }

  return Object.freeze(
    rawPages.map((p) => ({
      page: p.page,
      text: p.text,
      pageDigest: sha256Hex(JSON.stringify({ docId, page: p.page, text: p.text })),
    })),
  )
}

const pdfDir = path.resolve(__dirname, '../pdfjs')

async function readPdfPages(docId: string, bytes: Buffer): Promise<PaperPageContent[]> {
  const pdf = await import(pathToFileURL(path.join(pdfDir, 'pdf.mjs')).href)
  const task = pdf.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useWorkerFetch: false,
    standardFontDataUrl: path.join(pdfDir, 'standard_fonts') + path.sep,
    cMapUrl: path.join(pdfDir, 'cmaps') + path.sep, cMapPacked: true,
  })
  try {
    const doc = await task.promise
    const pages: PaperPageContent[] = []
    for (let page = 1; page <= doc.numPages; page++) {
      const sheet = await doc.getPage(page)
      const content = await sheet.getTextContent()
      const text = content.items.map((item: {str?: string; hasEOL?: boolean}) =>
        (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').trim()
      pages.push({ page, text, pageDigest: sha256Hex(JSON.stringify({docId, page, text})) })
      sheet.cleanup()
    }
    return pages
  } finally {
    await task.destroy()
  }
}

function readLivePages(paper: PaperDocumentRecord) {
  const bytes = fs.readFileSync(paper.fsPath)
  if (!paper.binaryDigest) return parsePdfPagesFromText(paper.docId, bytes.toString('utf8'))
  if (createHash('sha256').update(bytes).digest('hex') !== paper.binaryDigest) {
    throw new UniPapersRuntimeError('STALE_SOURCE', 'PDF 已变更，请重新打开文献后选择原文')
  }
  return paper.pages
}

function formatExcerptMarkdown(
  ann: Pick<PaperAnnotationRecord, 'selectedText' | 'note' | 'page'> | {
    readonly quoteText?: string
    readonly selectedText?: string
    readonly note?: string
    readonly page: number
  },
  title?: string,
): string {
  const quote = ((ann as { quoteText?: string }).quoteText ?? ann.selectedText ?? '').replace(/\s+/g, ' ').trim()
  const note = (ann.note ?? '').trim()
  const pageSuffix = ann.page > 0 ? ` (p. ${ann.page})` : ''
  const titleSuffix = title?.trim() ? ` — *${title.trim()}*` : ''
  const lines: string[] = []
  if (quote) lines.push(`> "${quote}"${pageSuffix}${titleSuffix}`)
  else if (note) lines.push(`- 批注${pageSuffix}${titleSuffix}: ${note}`)
  if (quote && note) lines.push(`> 批注: ${note}`)
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

function parseAnchorRange(anchor: string): { page: number; startOffset: number; endOffset: number } | null {
  const m = /^p=(\d+);char=(\d+)-(\d+)/.exec(anchor)
  if (!m) return null
  return { page: Number(m[1]), startOffset: Number(m[2]), endOffset: Number(m[3]) }
}

interface ReaderDraft {
  note: string
  startOffset?: number
  endOffset?: number
}

interface ReaderSession {
  workspace: string
  paper: PaperDocumentRecord
  page: number
  drafts: Map<number, ReaderDraft>
}

function renderPdfViewerHtml(options: {
  readonly draft?: ReaderDraft
  readonly assets?: { reader: string; source: string }
  readonly paper: PaperDocumentRecord
  readonly page: number
  readonly activeSelection: PaperSelectionProvenance | null
  readonly annotations: readonly PaperAnnotationRecord[]
}): string {
  const pageObj = options.paper.pages.find((p) => p.page === options.page) ?? options.paper.pages[0]
  const draft = options.draft
  const quote = draft?.startOffset !== undefined && draft.endOffset !== undefined && pageObj
    ? `<blockquote id="quote" data-start="${draft.startOffset}" data-end="${draft.endOffset}">${escapeHtml(pageObj.text.slice(draft.startOffset, draft.endOffset))}</blockquote>`
    : '<blockquote id="quote">在本页文本中选择原文</blockquote>'
  const pageAnns = options.annotations.filter((a) => a.page === options.page)
  const annItems = pageAnns
    .map(
      (a) =>
        `<li><code>${escapeHtml(a.anchor)}</code>: "${escapeHtml(a.selectedText)}" — ${escapeHtml(a.note)}</li>`,
    )
    .join('')

  const nonce = randomBytes(18).toString('base64')
  const source = options.assets?.source ?? "'none'"
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${source}; style-src 'unsafe-inline'; worker-src blob: ${source}; connect-src ${source}; font-src data: ${source}; img-src data: blob:">
<title>${escapeHtml(options.paper.title)} · p.${options.page}</title></head>
<body data-page="${options.page}" style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <div id="transient-state-notice" data-union-transient-notice="unipapers-draft" data-persisted="false" style="padding:8px 12px;margin-bottom:12px;border:1px solid #d4a72c;border-radius:6px;background:#fff8c5;color:#4d2d00;font-size:12px;">${escapeHtml(UNIPAPERS_TRANSIENT_DRAFT_NOTICE)}${draft ? '（当前页存在未保存临时草稿）' : ''}</div>
  <h2>${escapeHtml(options.paper.title)}</h2>
  <p>DocId: <code>${escapeHtml(options.paper.docId)}</code> | Page: <strong>${options.page} / ${options.paper.pages.length}</strong> | Path: <code>${escapeHtml(options.paper.fsPath)}</code></p>
  ${options.activeSelection && options.activeSelection.docId === options.paper.docId ? `<p>Active Selection: <code>${escapeHtml(options.activeSelection.anchor)}</code> — "${escapeHtml(options.activeSelection.selectedText)}"</p>` : ''}
  <button data-go="${options.page-1}" ${options.page <= 1 ? 'disabled' : ''}>上一页</button>
  <button data-go="${options.page+1}" ${options.page >= options.paper.pages.length ? 'disabled' : ''}>下一页</button>
  <p id="message" role="alert"></p>
  <canvas id="pdf" hidden style="max-width:100%"></canvas>
  <h3>本页文本</h3>
  <pre id="page-text" style="white-space: pre-wrap; padding: 12px; border: 1px solid #ddd; border-radius: 6px;">${escapeHtml(pageObj?.text ?? '')}</pre>
  ${quote}
  <textarea id="note" aria-label="批注内容">
${escapeHtml(draft?.note ?? '')}</textarea> <button id="annotate">保存批注</button>
  ${options.assets ? `<script nonce="${nonce}" type="module" src="${escapeHtml(options.assets.reader)}"></script>` : ''}
  <h3>第 ${options.page} 页批注 (${pageAnns.length})</h3>
  <ul>${annItems || '<li>暂无批注</li>'}</ul>
</body>
</html>`
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const selection = api.hostService<SelectionFacade>('union.selection')
  const capabilities = api.hostService<CapabilitiesFacade>('union.capabilities')
  const documents = api.hostService<DocumentsFacade>('union.documents')
  let disposed = false
  const vscodeApi = getVscodeApi()

  const workspaceStores = new Map<string, PersistedPapersState>()
  // A custom editor and a command panel can read the same PDF concurrently.
  // Unsaved notes belong only to the live panel, never to the persisted library.
  const readers = new Map<VscodeWebviewPanelLike, ReaderSession>()
  // Session-only transient annotation overlays (non-persistent across restart).
  const transientOverlays = new Map<string, TransientAnnotationOverlay>()
  // Cancelled idempotency keys (strictly 0 writes if retried after cancel).
  const cancelledIdempotencyKeys = new Set<string>()
  let storageAuthorized = true
  let customStorageFetcher:
    | (() => Promise<{
        readonly mounts?: readonly UniStorageMountLike[] | null
        readonly zones?: readonly UniStorageZoneLike[] | null
      }>)
    | null = null

  const getWorkspaceId = (): string => bus.getActiveWorkspace()?.workspaceId || 'empty-window'

  const readStore = (wsId = getWorkspaceId()): PersistedPapersState => {
    const cached = workspaceStores.get(wsId)
    if (cached) return cached

    const doc = documents.openDocument({ uri: STATE_URI, activate: false })
    const recovered = documents.recoverDraft<{ content?: string }>({
      workspaceId: doc.workspaceId,
      docKey: doc.docKey,
      moduleId: STATE_MODULE_SCOPE,
    })

    let parsed: Partial<PersistedPapersState> = {}
    if (typeof recovered?.payload?.content === 'string') {
      try {
        parsed = JSON.parse(recovered.payload.content) as Partial<PersistedPapersState>
      } catch {
        parsed = {}
      }
    }

    const initialized: PersistedPapersState = {
      papers: Array.isArray(parsed.papers) ? parsed.papers : [],
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
      activeDocId: typeof parsed.activeDocId === 'string' ? parsed.activeDocId : null,
      activePage: typeof parsed.activePage === 'number' && parsed.activePage >= 1 ? parsed.activePage : 1,
      activeSelection: parsed.activeSelection ?? null,
      workingDir: typeof parsed.workingDir === 'string' ? parsed.workingDir : null,
      mounts: Array.isArray(parsed.mounts) ? parsed.mounts : [],
    }
    workspaceStores.set(wsId, initialized)
    return initialized
  }

  const persistStore = (wsId = getWorkspaceId()): void => {
    const state = readStore(wsId)
    const doc = documents.openDocument({ uri: STATE_URI, activate: false })
    documents.stageDocumentDraft({
      moduleId: STATE_MODULE_SCOPE,
      docKey: doc.docKey,
      content: JSON.stringify(state),
    })
  }

  const detectMovedSiblingOnDisk = (paper: PaperDocumentRecord): string | null => {
    const dir = path.dirname(paper.fsPath)
    if (!fs.existsSync(dir)) return null
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.toLowerCase().endsWith('.pdf')) continue
        const candidate = path.join(dir, entry)
        if (path.resolve(candidate) === path.resolve(paper.fsPath)) continue
        try {
          if (paper.binaryDigest) {
            if (createHash('sha256').update(fs.readFileSync(candidate)).digest('hex') === paper.binaryDigest) return candidate
            continue
          }
          const text = fs.readFileSync(candidate, 'utf8')
          const pages = parsePdfPagesFromText(paper.docId, text)
          const digest = sha256Hex(JSON.stringify(pages))
          if (digest === paper.docDigest) {
            return candidate
          }
        } catch {
          // ignore unreadable sibling
        }
      }
    } catch {
      // ignore directory read errors
    }
    return null
  }

  const assertPaperAvailable = (docId: string, expectedPath?: string): PaperDocumentRecord => {
    const state = readStore()
    const paper = state.papers.find((p) => p.docId === docId)
    if (!paper || paper.status === 'missing') {
      throw new UniPapersRuntimeError(
        'PAPER_SOURCE_MISSING',
        `文献原文不存在或已被删除 (${docId})`,
        { docId, expectedPath: expectedPath ?? null },
      )
    }
    if (paper.status === 'moved') {
      throw new UniPapersRuntimeError(
        'PAPER_SOURCE_MOVED',
        `文献原文已移动 (${paper.fsPath} -> ${paper.movedToPath ?? '未知路径'})`,
        { docId, expectedPath: expectedPath ?? paper.fsPath, actualPath: paper.movedToPath ?? null },
      )
    }
    if (expectedPath && path.resolve(paper.fsPath) !== path.resolve(expectedPath)) {
      throw new UniPapersRuntimeError(
        'PAPER_SOURCE_MOVED',
        `文献原文路径已从 ${expectedPath} 移动至 ${paper.fsPath}`,
        { docId, expectedPath, actualPath: paper.fsPath },
      )
    }
    if (!fs.existsSync(paper.fsPath)) {
      const movedSibling = detectMovedSiblingOnDisk(paper)
      if (movedSibling) {
        throw new UniPapersRuntimeError(
          'PAPER_SOURCE_MOVED',
          `文献原文已从 ${paper.fsPath} 移动至 ${movedSibling}`,
          { docId, expectedPath: expectedPath ?? paper.fsPath, actualPath: movedSibling },
        )
      }
      throw new UniPapersRuntimeError(
        'PAPER_SOURCE_MISSING',
        `文献文件已从磁盘丢失 (${paper.fsPath})`,
        { docId, expectedPath: expectedPath ?? paper.fsPath },
      )
    }
    return paper
  }

  const loadPdfFromDisk = async (fsPath: string, opts: { readonly docId?: string; readonly title?: string; readonly page?: number } = {}): Promise<{
    readonly paper: PaperDocumentRecord
    readonly restoredPage: number
  }> => {
    const resolvedPath = path.resolve(fsPath)
    if (!fs.existsSync(resolvedPath)) {
      const state = readStore()
      const prev = state.papers.find((p) => path.resolve(p.fsPath) === resolvedPath)
      if (prev) {
        const movedSibling = detectMovedSiblingOnDisk(prev)
        if (movedSibling) {
          throw new UniPapersRuntimeError(
            'PAPER_SOURCE_MOVED',
            `PDF 源文件已移动 (${resolvedPath} -> ${movedSibling})`,
            { docId: prev.docId, expectedPath: resolvedPath, actualPath: movedSibling },
          )
        }
      }
      throw new UniPapersRuntimeError(
        'PAPER_SOURCE_MISSING',
        `PDF 文件不存在: ${resolvedPath}`,
        { fsPath: resolvedPath },
      )
    }

    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const existing = state.papers.find(
      (p) => (opts.docId && p.docId === opts.docId) || path.resolve(p.fsPath) === resolvedPath,
    )
    const docId = opts.docId?.trim() || existing?.docId || `paper_${sha256Hex(resolvedPath).slice(0, 12)}`
    const title = opts.title?.trim() || existing?.title || path.basename(resolvedPath, path.extname(resolvedPath))
    const bytes = await fs.promises.readFile(resolvedPath)
    // Retain the legacy plain-text interchange format. Never display PDF
    // streams as text, even if parsing a damaged PDF fails.
    const binary = bytes.subarray(0, 1024).includes('%PDF-') &&
      (bytes.includes('%%EOF') || !/^%PDF-[^\n]+\n%\s*PAGE\s+1\b/i.test(bytes.subarray(0, 128).toString()))
    const pages = binary ? await readPdfPages(docId, bytes) : parsePdfPagesFromText(docId, bytes.toString('utf8'))
    if (wsId !== getWorkspaceId() || disposed) throw new UniPapersRuntimeError('STALE_SOURCE', '工作区已经改变')
    const docDigest = sha256Hex(JSON.stringify(pages))
    const restoredPage =
      typeof opts.page === 'number' && Number.isInteger(opts.page) && opts.page >= 1 && opts.page <= pages.length
        ? opts.page
        : existing?.lastPage && existing.lastPage <= pages.length
          ? existing.lastPage
          : 1

    const record: PaperDocumentRecord = {
      docId,
      title,
      fsPath: resolvedPath,
      uriString: `file://${resolvedPath}`,
      status: 'available',
      pages,
      ...(binary ? {binaryDigest: createHash('sha256').update(bytes).digest('hex')} : {}),
      docDigest,
      lastPage: restoredPage,
      updatedAt: Date.now(),
    }

    const idx = state.papers.findIndex((p) => p.docId === docId)
    if (idx >= 0) state.papers[idx] = record
    else state.papers.unshift(record)

    state.activeDocId = docId
    state.activePage = restoredPage
    persistStore(wsId)

    return { paper: record, restoredPage }
  }

  const assets = new WeakMap<VscodeWebviewPanelLike, {reader:string;source:string}>()
  const refreshPanelForDoc = (docId: string, page?: number, target?: VscodeWebviewPanelLike): void => {
    const state = readStore()
    const paper = state.papers.find((p) => p.docId === docId)
    if (!paper) return
    const annotations = state.annotations.filter((a) => a.docId === docId)
    for (const [panel, reader] of readers) {
      if (target && panel !== target) continue
      if (reader.workspace !== getWorkspaceId() || reader.paper.docId !== docId ||
          reader.paper.fsPath !== paper.fsPath || reader.paper.binaryDigest !== paper.binaryDigest) continue
      if (page !== undefined) reader.page = page
      panel.webview.html = renderPdfViewerHtml({
        assets: assets.get(panel), paper, page: reader.page, draft: reader.drafts.get(reader.page),
        activeSelection: state.activeSelection, annotations,
      })
    }
  }

  const selectPassage = (input: {
    readonly docId: string
    readonly page: number
    readonly startOffset?: number
    readonly endOffset?: number
    readonly selectedText?: string
    readonly anchorHint?: string
  }, refresh = true): PaperSelectionProvenance => {
    const paper = assertPaperAvailable(input.docId)
    // Re-read current disk content so external mutations are caught immediately
    const livePages = readLivePages(paper)
    const pageObj = livePages.find((p) => p.page === input.page)
    if (!pageObj) {
      throw new UniPapersRuntimeError(
        'NOT_FOUND',
        `文献 ${input.docId} 不存在第 ${input.page} 页`,
        { docId: input.docId, page: input.page },
      )
    }

    let startOffset = input.startOffset
    let endOffset = input.endOffset
    let selectedText: string

    if (startOffset !== undefined && endOffset !== undefined) {
      if (
        !Number.isInteger(startOffset) ||
        !Number.isInteger(endOffset) ||
        startOffset < 0 ||
        endOffset <= startOffset ||
        endOffset > pageObj.text.length
      ) {
        throw new UniPapersRuntimeError('INVALID_INPUT', 'PDF 页面选区字符范围越界', {
          docId: input.docId,
          page: input.page,
          startOffset,
          endOffset,
        })
      }
      selectedText = pageObj.text.slice(startOffset, endOffset)
      if (input.selectedText !== undefined && input.selectedText !== selectedText) {
        throw new UniPapersRuntimeError('STALE_SOURCE', '页面选区文本与当前 PDF 内容不一致')
      }
    } else if (typeof input.selectedText === 'string' && input.selectedText.length > 0) {
      const idx = pageObj.text.indexOf(input.selectedText)
      if (idx < 0) {
        throw new UniPapersRuntimeError('NOT_FOUND', '当前 PDF 页面中未找到指定的选区文本')
      }
      startOffset = idx
      endOffset = idx + input.selectedText.length
      selectedText = input.selectedText
    } else {
      startOffset = 0
      endOffset = pageObj.text.length
      selectedText = pageObj.text
    }

    const cleanHint = input.anchorHint?.trim()
    const anchor = cleanHint
      ? `p=${pageObj.page};char=${startOffset}-${endOffset};hint=${cleanHint}`
      : `p=${pageObj.page};char=${startOffset}-${endOffset}`
    const digest = sha256Hex(
      JSON.stringify({
        docId: paper.docId,
        page: pageObj.page,
        anchor,
        selectedText,
        pageDigest: pageObj.pageDigest,
      }),
    )
    const sourceUri = `unipapers://${paper.docId}#page=${pageObj.page}&anchor=${anchor}`

    const provenance: PaperSelectionProvenance = Object.freeze({
      docId: paper.docId,
      title: paper.title,
      fsPath: paper.fsPath,
      uriString: paper.uriString,
      page: pageObj.page,
      startOffset,
      endOffset,
      anchor,
      selectedText,
      pageDigest: pageObj.pageDigest,
      digest,
      sourceUri,
      capturedAt: Date.now(),
    })

    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const idx = state.papers.findIndex((p) => p.docId === paper.docId)
    if (idx >= 0) {
      state.papers[idx] = { ...paper, lastPage: pageObj.page, pages: livePages, updatedAt: Date.now() }
    }
    state.activeDocId = paper.docId
    state.activePage = pageObj.page
    state.activeSelection = provenance
    persistStore(wsId)

    selection.emitSelection({
      kind: 'pdf-annotation',
      itemIds: [paper.docId],
      primaryId: sourceUri,
      metadata: {
        ...provenance,
        sourcePath: paper.fsPath,
      },
    })
    if (refresh) refreshPanelForDoc(paper.docId, pageObj.page)
    return provenance
  }

  const verifySelectionSource = (sel: PaperSelectionProvenance): PaperDocumentRecord => {
    if (!sel || !sel.docId || !sel.anchor || !sel.digest) {
      throw new UniPapersRuntimeError('INVALID_INPUT', '缺少完整的文献选区来源血缘信息')
    }
    const paper = assertPaperAvailable(sel.docId, sel.fsPath)
    const livePages = readLivePages(paper)
    const pageObj = livePages.find((p) => p.page === sel.page)
    if (!pageObj) {
      throw new UniPapersRuntimeError('STALE_SOURCE', `文献 ${sel.docId} 第 ${sel.page} 页已不存在`)
    }
    const actualSlice = pageObj.text.slice(sel.startOffset, sel.endOffset)
    const actualDigest = sha256Hex(
      JSON.stringify({
        docId: paper.docId,
        page: pageObj.page,
        anchor: sel.anchor,
        selectedText: actualSlice,
        pageDigest: pageObj.pageDigest,
      }),
    )
    if (actualSlice !== sel.selectedText || actualDigest !== sel.digest) {
      throw new UniPapersRuntimeError('STALE_SOURCE', 'PDF 原文页内容或选区摘要已发生变化', {
        docId: sel.docId,
        page: sel.page,
        expectedDigest: sel.digest,
        actualDigest,
      })
    }
    return paper
  }

  const annotateSelection = (input: {
    readonly selection: PaperSelectionProvenance
    readonly note: string
    readonly color?: string
    readonly idempotencyKey?: string
  }, refresh = true): { readonly annotation: PaperAnnotationRecord; readonly deduplicated: boolean } => {
    const idempotencyKey = typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim()
      : undefined
    if (idempotencyKey && cancelledIdempotencyKeys.has(idempotencyKey)) {
      throw new UniPapersRuntimeError('CANCELLED', `批注操作 ${idempotencyKey} 已取消，拒绝重复写入`, {
        idempotencyKey,
        writesPerformed: 0,
      })
    }
    const cleanNote = typeof input.note === 'string' ? input.note.trim() : ''
    if (!cleanNote) {
      throw new UniPapersRuntimeError('INVALID_INPUT', '批注内容不能为空')
    }
    const paper = verifySelectionSource(input.selection)
    const dedupKey = sha256Hex(
      JSON.stringify({
        docId: input.selection.docId,
        page: input.selection.page,
        anchor: input.selection.anchor,
        digest: input.selection.digest,
        note: cleanNote,
      }),
    )

    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const existing = state.annotations.find(
      (a) => a.dedupKey === dedupKey || (idempotencyKey !== undefined && a.idempotencyKey === idempotencyKey),
    )
    if (existing) {
      return { annotation: existing, deduplicated: true }
    }

    const nowMs = Date.now()
    const annotation: PaperAnnotationRecord = {
      id: `ann_${dedupKey.slice(0, 12)}`,
      dedupKey,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      docId: paper.docId,
      title: paper.title,
      fsPath: paper.fsPath,
      page: input.selection.page,
      anchor: input.selection.anchor,
      digest: input.selection.digest,
      sourceUri: input.selection.sourceUri,
      selectedText: input.selection.selectedText,
      note: cleanNote,
      color: input.color || '#ffd400',
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    state.annotations.unshift(annotation)
    persistStore(wsId)
    if (refresh) refreshPanelForDoc(paper.docId)
    return { annotation, deduplicated: false }
  }

  const jumpToSource = (target: {
    readonly docId: string
    readonly page: number
    readonly anchor: string
    readonly digest: string
    readonly expectedPath?: string
  }): JumpToSourceResult => {
    const paper = assertPaperAvailable(target.docId, target.expectedPath)
    const livePages = readLivePages(paper)
    const pageObj = livePages.find((p) => p.page === target.page)
    if (!pageObj) {
      throw new UniPapersRuntimeError('STALE_SOURCE', `文献 ${paper.title} 中未找到第 ${target.page} 页`)
    }
    const parsed = parseAnchorRange(target.anchor)
    let selectedText = pageObj.text
    if (parsed) {
      if (
        parsed.page !== target.page ||
        parsed.startOffset < 0 ||
        parsed.endOffset <= parsed.startOffset ||
        parsed.endOffset > pageObj.text.length
      ) {
        throw new UniPapersRuntimeError('STALE_SOURCE', `锚点 ${target.anchor} 超出当前 PDF 页面范围`)
      }
      selectedText = pageObj.text.slice(parsed.startOffset, parsed.endOffset)
    }
    const recomputedDigest = sha256Hex(
      JSON.stringify({
        docId: paper.docId,
        page: pageObj.page,
        anchor: target.anchor,
        selectedText,
        pageDigest: pageObj.pageDigest,
      }),
    )
    if (recomputedDigest !== target.digest) {
      throw new UniPapersRuntimeError('STALE_SOURCE', 'PDF 选区摘要已失效，原文可能被修改')
    }

    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const idx = state.papers.findIndex((p) => p.docId === paper.docId)
    if (idx >= 0) {
      state.papers[idx] = { ...paper, lastPage: pageObj.page, pages: livePages, updatedAt: Date.now() }
    }
    state.activeDocId = paper.docId
    state.activePage = pageObj.page
    persistStore(wsId)
    refreshPanelForDoc(paper.docId, pageObj.page)

    return {
      ok: true,
      docId: paper.docId,
      title: paper.title,
      fsPath: paper.fsPath,
      page: pageObj.page,
      anchor: target.anchor,
      digest: target.digest,
      selectedText,
      pageText: pageObj.text,
    }
  }

  const checkUniStorageAvailability = async (): Promise<UniStorageAvailabilityResult> => {
    let diagDisabled = false
    if (vscodeApi?.commands?.executeCommand) {
      try {
        const diag = (await vscodeApi.commands.executeCommand('union.host.getDiagnostics')) as
          | { readonly disabledModules?: readonly string[] }
          | undefined
        if (Array.isArray(diag?.disabledModules) && diag.disabledModules.includes('unistorage')) {
          diagDisabled = true
        }
      } catch {
        // ignore if host diagnostics command unavailable
      }
    }
    if (diagDisabled) {
      return discoverUniStorageAvailability({
        getModule: () => ({ id: 'union.unistorage', state: 'disabled', enabled: false }),
        isAuthorized: storageAuthorized,
      })
    }
    return discoverUniStorageAvailability({
      getModule: (id) => capabilities.getModule(id),
      hasCapability: (id, cap) => capabilities.hasCapability(id, cap),
      isAuthorized: storageAuthorized,
      getExtension: (id) => vscodeApi?.extensions?.getExtension?.(id),
    })
  }

  const selSub = bus.subscribeSelection(api.id, (sel) => {
    if (sel.kind === 'pdf-annotation' && sel.metadata?.jumpRequest === true) {
      const m = sel.metadata
      if (
        typeof m.docId === 'string' &&
        typeof m.page === 'number' &&
        typeof m.anchor === 'string' &&
        typeof m.digest === 'string'
      ) {
        try {
          jumpToSource({
            docId: m.docId,
            page: m.page,
            anchor: m.anchor,
            digest: m.digest,
            expectedPath: typeof m.fsPath === 'string' ? m.fsPath : undefined,
          })
        } catch {
          // Caller handles explicit verification error.
        }
      }
    }
  })

  api.onDispose(() => {
    disposed = true
    selSub.dispose()
    for (const panel of readers.keys()) {
      try {
        panel.dispose()
      } catch {
        // ignore already disposed panels
      }
    }
    readers.clear()
    transientOverlays.clear()
    cancelledIdempotencyKeys.clear()
  })

  function bindReader(panel: VscodeWebviewPanelLike, paper: PaperDocumentRecord) {
    const reader: ReaderSession = { workspace: getWorkspaceId(), paper, page: paper.lastPage, drafts: new Map() }
    readers.set(panel, reader)
    const web = panel.webview as unknown as import('vscode').Webview
    if (vscodeApi?.Uri && web.asWebviewUri) {
      const base = vscodeApi.Uri.file(pdfDir)
      web.options = { enableScripts: true, localResourceRoots: [base] }
      assets.set(panel, { reader: web.asWebviewUri(vscodeApi.Uri.joinPath(base, 'pdfReader.mjs')).toString(), source: web.cspSource })
    }
    const listener = panel.webview.onDidReceiveMessage?.((raw) => {
      if (disposed || reader.workspace !== getWorkspaceId() || readers.get(panel) !== reader) return
      const msg = raw as { type: string; page: number; selectedText: string; startOffset: number; endOffset: number; note: string }
      try {
        const current = readStore().papers.find(p => p.docId === paper.docId)
        if (!current || current.fsPath !== paper.fsPath || current.binaryDigest !== paper.binaryDigest) {
          throw new Error('PDF 已变更，请重新打开')
        }
        if (msg?.type === 'ready' && paper.binaryDigest) {
          const bytes = fs.readFileSync(paper.fsPath)
          if (createHash('sha256').update(bytes).digest('hex') !== paper.binaryDigest) {
            throw new Error('PDF 已变更，请重新打开')
          }
          return panel.webview.postMessage?.({type: 'pdf', bytes: bytes.toString('base64')})
        }
        if (!Number.isInteger(msg?.page) || msg.page < 1 || msg.page > paper.pages.length) return
        if (msg.type === 'draft' && msg.page === reader.page && typeof msg.note === 'string') {
          const draft: ReaderDraft = { note: msg.note }
          const source = paper.pages.find(p => p.page === msg.page)
          if (source && Number.isInteger(msg.startOffset) && Number.isInteger(msg.endOffset) &&
              msg.startOffset >= 0 && msg.startOffset < msg.endOffset && msg.endOffset <= source.text.length) {
            draft.startOffset = msg.startOffset
            draft.endOffset = msg.endOffset
          }
          if (draft.note || draft.startOffset !== undefined) reader.drafts.set(msg.page, draft)
          else reader.drafts.delete(msg.page)
        } else if (msg.type === 'page') {
          const state = readStore()
          state.activeDocId = paper.docId
          state.activePage = msg.page
          state.papers = state.papers.map(p => p.docId === paper.docId ? {...p,lastPage:msg.page} : p)
          persistStore()
          refreshPanelForDoc(paper.docId, msg.page, panel)
        } else if (msg.type === 'annotate' && msg.page === reader.page && typeof msg.note === 'string' && msg.note.trim() &&
          typeof msg.selectedText === 'string' && Number.isInteger(msg.startOffset) && Number.isInteger(msg.endOffset)) {
          const selected = selectPassage({docId: paper.docId, page: msg.page, selectedText: msg.selectedText,
            startOffset: msg.startOffset, endOffset: msg.endOffset}, false)
          annotateSelection({selection: selected, note: msg.note}, false)
          reader.drafts.delete(msg.page)
          refreshPanelForDoc(paper.docId)
        }
      } catch (error) {
        void panel.webview.postMessage?.({type:'error', message: error instanceof Error ? error.message : '操作失败'})
      }
    })
    panel.onDidDispose(() => {
      listener?.dispose()
      readers.delete(panel)
      reader.drafts.clear()
    })
    refreshPanelForDoc(paper.docId, reader.page, panel)
  }

  // ---------- Custom Editor: unipapers.pdfViewer ----------
  api.registerContribution('customEditor', PDF_VIEWER_VIEW_TYPE, async (rawPayload: unknown) => {
    const payload = rawPayload as {
      readonly uri: string
      readonly fsPath?: string
      readonly webviewPanel: VscodeWebviewPanelLike
    }
    const fsPath =
      payload.fsPath ||
      (payload.uri.startsWith('file://') ? decodeURIComponent(payload.uri.slice('file://'.length)) : payload.uri)

    const { paper, restoredPage } = await loadPdfFromDisk(fsPath)
    const state = readStore()
    const anns = state.annotations.filter((a) => a.docId === paper.docId)

    bindReader(payload.webviewPanel, paper)

    return {
      ok: true,
      moduleId,
      viewType: PDF_VIEWER_VIEW_TYPE,
      uri: payload.uri,
      docId: paper.docId,
      restoredPage,
      annotationCount: anns.length,
      activeSelection: state.activeSelection?.docId === paper.docId ? state.activeSelection : null,
    }
  })

  // ---------- Tree View: unipapers.annotationsView ----------
  api.registerContribution('view', 'unipapers.annotationsView', (rawElement?: unknown) => {
    const state = readStore()
    const paper = state.activeDocId
      ? state.papers.find((p) => p.docId === state.activeDocId)
      : state.papers[0]

    if (!paper) {
      return [
        { id: 'unipapers.idle.open', kind: 'action', label: '打开 PDF 开始批注' },
        { id: 'unipapers.idle.storage', kind: 'action', label: '查看 UniStorage 文献库' },
      ]
    }

    const elem = rawElement as { readonly id?: string; readonly kind?: string; readonly page?: number } | undefined
    const paperAnns = state.annotations.filter((a) => a.docId === paper.docId)
    if (!elem) {
      const pages = Array.from(new Set(paperAnns.map((a) => a.page))).sort((a, b) => a - b)
      return [
        {
          id: `unipapers:session:${paper.docId}`,
          kind: 'session',
          label: paper.title,
          description: `第 ${state.activePage} / ${paper.pages.length} 页 · ${paperAnns.length} 条批注`,
        },
        ...pages.map((pageNum) => ({
          id: `unipapers:page:${paper.docId}:${pageNum}`,
          kind: 'page-group',
          page: pageNum,
          label: `第 ${pageNum} 页`,
          description: `${paperAnns.filter((a) => a.page === pageNum).length} 条`,
        })),
      ]
    }

    if (elem.kind === 'page-group' && typeof elem.page === 'number') {
      return paperAnns
        .filter((a) => a.page === elem.page)
        .map((a) => ({
          id: a.id,
          kind: 'annotation',
          label: a.selectedText,
          description: a.note,
          page: a.page,
          anchor: a.anchor,
        }))
    }
    return []
  })

  // ---------- Commands (8 declared) ----------
  api.registerContribution('command', 'unipapers.openPdfForAnnotation', async (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly fsPath?: string
      readonly pdfPath?: string
      readonly page?: number
      readonly title?: string
      readonly docId?: string
    }
    const rawPath = typeof arg === 'string' ? arg : (opts.fsPath ?? opts.pdfPath)
    if (!rawPath) {
      const state = readStore()
      return {
        ok: true,
        moduleId,
        canonicalId: api.id,
        commandId: 'unipapers.openPdfForAnnotation',
        papersCount: state.papers.length,
        activeDocId: state.activeDocId,
      }
    }

    const { paper, restoredPage } = await loadPdfFromDisk(rawPath, {
      docId: opts.docId,
      title: opts.title,
      page: opts.page,
    })
    const state = readStore()
    const anns = state.annotations.filter((a) => a.docId === paper.docId)
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: PDF_VIEWER_VIEW_TYPE,
      title: paper.title,
      html: renderPdfViewerHtml({
        paper,
        page: restoredPage,
        activeSelection: state.activeSelection,
        annotations: anns,
      }),
    })
    bindReader(panel, paper)

    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      docId: paper.docId,
      fsPath: paper.fsPath,
      page: restoredPage,
      pageCount: paper.pages.length,
      annotationCount: anns.length,
    }
  })

  api.registerContribution('command', 'unipapers.exportAnnotationsProduct', (arg?: unknown) => {
    const state = readStore()
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly docId?: string
      readonly format?: 'markdown' | 'json' | 'both'
      readonly outDir?: string
    }
    const docId = opts.docId || state.activeDocId || state.papers[0]?.docId
    const paper = docId ? state.papers.find((p) => p.docId === docId) : undefined
    if (!paper) {
      throw new UniPapersRuntimeError('NOT_FOUND', '当前没有已打开的 PDF 文献可导出批注')
    }
    const anns = state.annotations.filter((a) => a.docId === paper.docId)
    const format = opts.format || 'both'
    const baseDir = opts.outDir ? path.resolve(opts.outDir) : path.dirname(paper.fsPath)
    const slug = paper.docId.replace(/[^\w.-]+/g, '_')
    const writtenPaths: string[] = []

    if (format === 'markdown' || format === 'both') {
      const mdPath = path.join(baseDir, `${slug}.annotations.md`)
      const mdBody = [
        `# ${paper.title} · 批注产物`,
        '',
        ...anns.map((a) => formatExcerptMarkdown(a, paper.title)),
      ].join('\n')
      fs.writeFileSync(mdPath, mdBody, 'utf8')
      writtenPaths.push(mdPath)
    }
    if (format === 'json' || format === 'both') {
      const jsonPath = path.join(baseDir, `${slug}.annotations.json`)
      fs.writeFileSync(
        jsonPath,
        JSON.stringify({ docId: paper.docId, title: paper.title, fsPath: paper.fsPath, annotations: anns }, null, 2),
        'utf8',
      )
      writtenPaths.push(jsonPath)
    }

    return {
      ok: true,
      moduleId,
      docId: paper.docId,
      count: anns.length,
      outPath: writtenPaths[0],
      writtenPaths,
    }
  })

  api.registerContribution('command', 'unipapers.refreshAnnotations', () => {
    const state = readStore()
    if (state.activeDocId) refreshPanelForDoc(state.activeDocId)
    return {
      ok: true,
      moduleId,
      activeDocId: state.activeDocId,
      annotationCount: state.annotations.length,
    }
  })

  api.registerContribution('command', 'unipapers.jumpToAnnotation', (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly docId?: string
      readonly page?: number
      readonly anchor?: string
      readonly digest?: string
      readonly expectedPath?: string
      readonly annotationId?: string
    }
    const state = readStore()
    if (opts.annotationId) {
      const found = state.annotations.find((a) => a.id === opts.annotationId)
      if (!found) {
        throw new UniPapersRuntimeError('NOT_FOUND', `批注不存在: ${opts.annotationId}`)
      }
      return jumpToSource({
        docId: found.docId,
        page: found.page,
        anchor: found.anchor,
        digest: found.digest,
        expectedPath: found.fsPath,
      })
    }
    return jumpToSource({
      docId: String(opts.docId ?? ''),
      page: Number(opts.page ?? 1),
      anchor: String(opts.anchor ?? ''),
      digest: String(opts.digest ?? ''),
      expectedPath: opts.expectedPath,
    })
  })

  api.registerContribution('command', 'unipapers.deleteAnnotation', (arg?: unknown) => {
    const annId = typeof arg === 'string'
      ? arg
      : (arg && typeof arg === 'object' && 'id' in arg ? String((arg as { id: unknown }).id) : '')
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const before = state.annotations.length
    state.annotations = state.annotations.filter((a) => a.id !== annId)
    const deleted = before !== state.annotations.length
    if (deleted) {
      persistStore(wsId)
      if (state.activeDocId) refreshPanelForDoc(state.activeDocId)
    }
    return { ok: true, moduleId, deleted, annotationId: annId }
  })

  api.registerContribution('command', 'unipapers.insertExcerptToEditor', (arg?: unknown) => {
    const state = readStore()
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly annotationId?: string
      readonly quoteText?: string
      readonly note?: string
      readonly page?: number
      readonly title?: string
    }
    const ann = opts.annotationId
      ? state.annotations.find((a) => a.id === opts.annotationId)
      : state.annotations[0]
    const markdown = ann
      ? formatExcerptMarkdown(ann, ann.title)
      : formatExcerptMarkdown(
          {
            quoteText: opts.quoteText || state.activeSelection?.selectedText || '',
            note: opts.note || '',
            page: opts.page || state.activePage || 1,
          },
          opts.title,
        )
    return { ok: true, moduleId, markdown }
  })

  api.registerContribution('command', 'unipapers.openUniMaterials', async () => {
    const avail = await checkUniStorageAvailability()
    if (!avail.available) {
      await ui.showNotification(avail.message)
      return {
        ok: false,
        moduleId,
        errorCode: avail.reasonCode,
        message: avail.message,
        alternativeAction: avail.alternativeAction,
      }
    }
    return {
      ok: true,
      moduleId,
      via: avail.via,
      storageModuleId: avail.moduleId,
    }
  })

  api.registerContribution('command', 'unipapers.selectWorkingDir', async (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly mode?: 'unistorage' | 'external'
      readonly path?: string
    }
    const avail = await checkUniStorageAvailability()
    const modeItems = buildFolderMountModeItems(avail.available)

    if (opts.mode === 'unistorage' || (!opts.mode && !opts.path)) {
      const queryOutcome = await resolveUniStorageMountQuery(avail, async () => {
        if (customStorageFetcher) return customStorageFetcher()
        return { mounts: [], zones: [] }
      })
      if (!queryOutcome.ok) {
        return {
          ok: false,
          moduleId,
          errorCode: queryOutcome.errorCode,
          message: queryOutcome.message,
          fallbackMode: queryOutcome.fallbackMode,
          modeItems,
        }
      }
      if (!opts.path) {
        return {
          ok: true,
          moduleId,
          mode: 'unistorage',
          candidates: queryOutcome.candidates,
          modeItems,
        }
      }
    }

    if (opts.path) {
      const wsId = getWorkspaceId()
      const state = readStore(wsId)
      const res = registerWorkingDirMount(state.mounts, opts.path)
      state.mounts = res.mounts
      state.workingDir = res.mount.absPath
      persistStore(wsId)
      return {
        ok: true,
        moduleId,
        status: res.status,
        deduplicated: res.deduplicated,
        mount: res.mount,
        workingDir: state.workingDir,
        registerPayload: buildExternalMountRegisterPayload(res.mount.absPath, 'unipapers'),
        message: res.message,
      }
    }

    return {
      ok: true,
      moduleId,
      availability: avail,
      modeItems,
    }
  })

  // ---------- Programmatic / E2E Session Bridge ----------
  api.registerContribution('event', 'unipapers.session', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getSnapshot' }) as Record<string, unknown>
    const wsId = getWorkspaceId()
    const state = readStore(wsId)

    switch (req.action) {
      case 'openPdf': {
        return loadPdfFromDisk(String(req.fsPath ?? ''), {
          docId: typeof req.docId === 'string' ? req.docId : undefined,
          title: typeof req.title === 'string' ? req.title : undefined,
          page: typeof req.page === 'number' ? req.page : undefined,
        })
      }
      case 'selectPassage': {
        return selectPassage(req as unknown as Parameters<typeof selectPassage>[0])
      }
      case 'annotate': {
        return annotateSelection(req as unknown as Parameters<typeof annotateSelection>[0])
      }
      case 'verifySelection': {
        return verifySelectionSource(req.selection as PaperSelectionProvenance)
      }
      case 'jumpToSource': {
        return jumpToSource(req as unknown as Parameters<typeof jumpToSource>[0])
      }
      case 'markMoved': {
        const docId = String(req.docId ?? '')
        const idx = state.papers.findIndex((p) => p.docId === docId)
        if (idx < 0) throw new UniPapersRuntimeError('PAPER_SOURCE_MISSING', `文献不存在 (${docId})`)
        state.papers[idx] = {
          ...state.papers[idx]!,
          status: 'moved',
          movedToPath: typeof req.movedToPath === 'string' ? req.movedToPath : undefined,
          updatedAt: Date.now(),
        }
        persistStore(wsId)
        return state.papers[idx]
      }
      case 'setStorageProbe': {
        if (typeof req.authorized === 'boolean') storageAuthorized = req.authorized
        if (typeof req.fetcher === 'function') {
          customStorageFetcher = req.fetcher as typeof customStorageFetcher
        } else if (req.fetcher === null) {
          customStorageFetcher = null
        }
        return { ok: true, storageAuthorized }
      }
      case 'checkUniStorage': {
        return checkUniStorageAvailability()
      }
      case 'setTransientOverlay': {
        const docId = String(req.docId ?? state.activeDocId ?? '')
        const page = Number(req.page ?? state.activePage ?? 1)
        const note = typeof req.note === 'string' ? req.note : ''
        if (!docId) throw new UniPapersRuntimeError('INVALID_INPUT', '缺少 docId')
        const key = `${wsId}:${docId}:p${page}`
        const overlay: TransientAnnotationOverlay = Object.freeze({
          docId,
          page,
          note,
          ...(typeof req.startOffset === 'number' ? { startOffset: req.startOffset } : {}),
          ...(typeof req.endOffset === 'number' ? { endOffset: req.endOffset } : {}),
          persisted: false as const,
          notice: UNIPAPERS_TRANSIENT_DRAFT_NOTICE,
          updatedAt: Date.now(),
        })
        transientOverlays.set(key, overlay)
        return overlay
      }
      case 'getTransientOverlays': {
        const docFilter = typeof req.docId === 'string' ? req.docId : undefined
        const items = [...transientOverlays.entries()]
          .filter(([k, v]) => k.startsWith(`${wsId}:`) && (!docFilter || v.docId === docFilter))
          .map(([, v]) => v)
        return {
          persisted: false as const,
          notice: UNIPAPERS_TRANSIENT_DRAFT_NOTICE,
          items,
        }
      }
      case 'cancelAnnotationOp': {
        const key = typeof req.idempotencyKey === 'string' ? req.idempotencyKey.trim() : ''
        if (!key) throw new UniPapersRuntimeError('INVALID_INPUT', '缺少 idempotencyKey')
        cancelledIdempotencyKeys.add(key)
        return { ok: true, cancelled: true, idempotencyKey: key, writesPerformed: 0 }
      }
      case 'getSnapshot':
      default: {
        const activeTransientCount = [...transientOverlays.keys()].filter((k) => k.startsWith(`${wsId}:`)).length
        return {
          moduleId,
          workspaceId: wsId,
          paperCount: state.papers.length,
          annotationCount: state.annotations.length,
          activeDocId: state.activeDocId,
          activePage: state.activePage,
          activeSelection: state.activeSelection,
          workingDir: state.workingDir,
          mountsCount: state.mounts.length,
          openPanelCount: [...readers.values()].filter(reader => reader.workspace === wsId).length,
          transientOverlayCount: activeTransientCount,
          transientStateNotice: UNIPAPERS_TRANSIENT_DRAFT_NOTICE,
        }
      }
    }
  })
}
