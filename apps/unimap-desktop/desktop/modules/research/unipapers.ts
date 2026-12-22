import { sha256Hex } from '@/services/workbenchSession'
import { assertSafeVirtualPath } from '../../adapters/security'
import type {
  SubpluginApi,
  SubpluginModule,
  WorkbenchFileAdapter,
  WorkbenchSelectionAdapter,
} from '../../adapters/types'
import { ResearchWorkspaceStore, buildSyntheticPages } from './store'
import {
  ResearchWorkbenchError,
  type JumpToSourceResult,
  type JumpToSourceTarget,
  type PaperAnnotation,
  type PaperDocument,
  type PaperSelectionProvenance,
} from './types'

const MAX_NOTE_LEN = 8192

export interface RegisterPaperInput {
  readonly docId: string
  readonly title: string
  readonly authors?: readonly string[]
  readonly year?: number
  readonly sourcePath: string
  readonly pages: readonly { readonly page: number; readonly text: string }[]
  readonly tags?: readonly string[]
  readonly nowMs?: number
}

export interface SelectPassageInput {
  readonly docId: string
  readonly page: number
  readonly startOffset?: number
  readonly endOffset?: number
  readonly selectedText?: string
  readonly anchorHint?: string
  readonly nowMs?: number
}

export interface AnnotateSelectionInput {
  readonly selection: PaperSelectionProvenance
  readonly note: string
  readonly color?: string
  readonly tags?: readonly string[]
  readonly nowMs?: number
}

export interface UniPapersServiceOptions {
  readonly store: ResearchWorkspaceStore
  readonly files?: WorkbenchFileAdapter | null
  readonly selectionAdapter?: WorkbenchSelectionAdapter | null
}

function parseAnchorRange(anchor: string): { page: number; startOffset: number; endOffset: number } | null {
  const m = /^p=(\d+);char=(\d+)-(\d+)/.exec(anchor)
  if (!m) return null
  return {
    page: Number(m[1]),
    startOffset: Number(m[2]),
    endOffset: Number(m[3]),
  }
}

export class UniPapersService {
  private readonly store: ResearchWorkspaceStore
  private files: WorkbenchFileAdapter | null
  private selectionAdapter: WorkbenchSelectionAdapter | null

  constructor(options: UniPapersServiceOptions) {
    this.store = options.store
    this.files = options.files ?? null
    this.selectionAdapter = options.selectionAdapter ?? null
  }

  public setFileAdapter(files: WorkbenchFileAdapter | null): void {
    this.files = files
  }

  public setSelectionAdapter(adapter: WorkbenchSelectionAdapter | null): void {
    this.selectionAdapter = adapter
  }

  public syncPaperFilesToAdapter(): void {
    if (!this.files) return
    for (const paper of this.store.read().papers) {
      if (paper.status === 'available' && this.files.readFile(paper.sourcePath) === null) {
        this.files.writeFile(
          paper.sourcePath,
          JSON.stringify({
            docId: paper.docId,
            title: paper.title,
            docDigest: paper.docDigest,
            pages: paper.pages.map(p => ({ page: p.page, pageDigest: p.pageDigest })),
          }),
        )
      }
    }
  }

  public listPapers(): readonly PaperDocument[] {
    return Object.freeze([...this.store.read().papers])
  }

  public getPaper(docId: string): PaperDocument | null {
    return this.store.read().papers.find(p => p.docId === docId) ?? null
  }

  public getActiveSelection(): PaperSelectionProvenance | null {
    return this.store.read().activeSelection
  }

  public listAnnotations(docId?: string): readonly PaperAnnotation[] {
    const all = this.store.read().annotations
    return Object.freeze(docId ? all.filter(a => a.docId === docId) : [...all])
  }

  public registerPaper(input: RegisterPaperInput): PaperDocument {
    const docId = input.docId.trim()
    const title = input.title.trim()
    if (!docId || !title || !Array.isArray(input.pages) || input.pages.length === 0) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '注册文献需要有效的 docId、title 与至少一页内容')
    }
    const sourcePath = assertSafeVirtualPath(input.sourcePath, 'sourcePath')
    const nowMs = input.nowMs ?? Date.now()
    const pages = buildSyntheticPages(docId, input.pages)
    const docDigest = sha256Hex(JSON.stringify(pages))
    const paper: PaperDocument = {
      docId,
      title,
      authors: input.authors ? [...input.authors] : ['合成作者'],
      ...(input.year !== undefined ? { year: input.year } : {}),
      sourcePath,
      status: 'available',
      pages,
      docDigest,
      tags: input.tags ? [...input.tags] : [],
      createdAt: nowMs,
      updatedAt: nowMs,
    }

    const state = this.store.read()
    const idx = state.papers.findIndex(p => p.docId === docId)
    if (idx >= 0) {
      state.papers[idx] = paper
    } else {
      state.papers.unshift(paper)
    }

    if (this.files) {
      this.files.writeFile(
        sourcePath,
        JSON.stringify({ docId, title, docDigest, pageCount: pages.length }),
      )
    }
    this.store.commit()
    return paper
  }

  private assertPaperAvailable(docId: string, expectedPath?: string): PaperDocument {
    const paper = this.getPaper(docId)
    if (!paper || paper.status === 'missing') {
      throw new ResearchWorkbenchError(
        'PAPER_SOURCE_MISSING',
        `文献原文不存在或已被删除 (${docId})，无法定位到原位置`,
        { docId, expectedPath: expectedPath ?? null },
      )
    }
    if (paper.status === 'moved') {
      throw new ResearchWorkbenchError(
        'PAPER_SOURCE_MOVED',
        `文献原文已移动 (${paper.sourcePath} -> ${paper.movedToPath ?? '未知新位置'})，原路径失效`,
        {
          docId,
          expectedPath: expectedPath ?? paper.sourcePath,
          actualPath: paper.movedToPath ?? null,
        },
      )
    }
    if (expectedPath && paper.sourcePath !== expectedPath) {
      throw new ResearchWorkbenchError(
        'PAPER_SOURCE_MOVED',
        `文献原文已从 ${expectedPath} 移动至 ${paper.sourcePath}`,
        {
          docId,
          expectedPath,
          actualPath: paper.sourcePath,
        },
      )
    }
    if (this.files && this.files.readFile(paper.sourcePath) === null) {
      throw new ResearchWorkbenchError(
        'PAPER_SOURCE_MISSING',
        `工作区虚拟文件已丢失 (${paper.sourcePath})，无法打开文献`,
        { docId, expectedPath: expectedPath ?? paper.sourcePath },
      )
    }
    return paper
  }

  public openPaper(docId: string, page?: number): {
    readonly paper: PaperDocument
    readonly page: number
    readonly pageText: string
  } {
    const paper = this.assertPaperAvailable(docId)
    const targetPage = page ?? paper.pages[0].page
    const pageObj = paper.pages.find(p => p.page === targetPage)
    if (!pageObj) {
      throw new ResearchWorkbenchError(
        'NOT_FOUND',
        `文献 ${docId} 不存在第 ${targetPage} 页`,
        { docId, page: targetPage },
      )
    }
    const state = this.store.read()
    state.activePaperId = paper.docId
    state.activePage = pageObj.page
    this.store.commit()
    return {
      paper,
      page: pageObj.page,
      pageText: pageObj.text,
    }
  }

  /**
   * 在合成 PDF 页面上选择一段文字，生成携带完整来源血缘 (docId, page, anchor, digest) 的选区。
   */
  public selectPassage(input: SelectPassageInput): PaperSelectionProvenance {
    const paper = this.assertPaperAvailable(input.docId)
    const pageObj = paper.pages.find(p => p.page === input.page)
    if (!pageObj) {
      throw new ResearchWorkbenchError(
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
        throw new ResearchWorkbenchError('INVALID_INPUT', 'PDF 页面选区字符范围越界', {
          docId: input.docId,
          page: input.page,
          startOffset,
          endOffset,
          pageLength: pageObj.text.length,
        })
      }
      selectedText = pageObj.text.slice(startOffset, endOffset)
      if (input.selectedText !== undefined && input.selectedText !== selectedText) {
        throw new ResearchWorkbenchError('STALE_SOURCE', '页面选区文本与当前 PDF 页面内容不一致', {
          docId: input.docId,
          page: input.page,
        })
      }
    } else if (typeof input.selectedText === 'string' && input.selectedText.length > 0) {
      const idx = pageObj.text.indexOf(input.selectedText)
      if (idx < 0) {
        throw new ResearchWorkbenchError('NOT_FOUND', '当前 PDF 页面中未找到指定的选区文本', {
          docId: input.docId,
          page: input.page,
        })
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
      sourcePath: paper.sourcePath,
      page: pageObj.page,
      startOffset,
      endOffset,
      anchor,
      selectedText,
      pageDigest: pageObj.pageDigest,
      digest,
      sourceUri,
      capturedAt: input.nowMs ?? Date.now(),
    })

    const state = this.store.read()
    state.activePaperId = paper.docId
    state.activePage = pageObj.page
    state.activeSelection = provenance
    this.store.commit()

    this.selectionAdapter?.emitSelection({
      moduleId: 'unipapers',
      kind: 'paper-selection',
      itemIds: [paper.docId],
      primaryId: sourceUri,
    })

    return provenance
  }

  /**
   * 校验选区来源是否仍然有效且未被移动/删除/篡改。
   */
  public verifySelectionSource(selection: PaperSelectionProvenance): PaperDocument {
    if (!selection || !selection.docId || !selection.anchor || !selection.digest) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '缺少完整的文献选区来源血缘信息')
    }
    const paper = this.assertPaperAvailable(selection.docId, selection.sourcePath)
    const pageObj = paper.pages.find(p => p.page === selection.page)
    if (!pageObj) {
      throw new ResearchWorkbenchError('STALE_SOURCE', `文献 ${selection.docId} 的第 ${selection.page} 页已不存在`, {
        docId: selection.docId,
        page: selection.page,
      })
    }
    const actualSlice = pageObj.text.slice(selection.startOffset, selection.endOffset)
    const actualDigest = sha256Hex(
      JSON.stringify({
        docId: paper.docId,
        page: pageObj.page,
        anchor: selection.anchor,
        selectedText: actualSlice,
        pageDigest: pageObj.pageDigest,
      }),
    )
    if (actualSlice !== selection.selectedText || actualDigest !== selection.digest) {
      throw new ResearchWorkbenchError('STALE_SOURCE', 'PDF 原文页内容或选区摘要已发生变化，请重新选取', {
        docId: selection.docId,
        page: selection.page,
        expectedDigest: selection.digest,
        actualDigest,
      })
    }
    return paper
  }

  /**
   * 基于 PDF 选区创建批注（幂等去重：相同选区 + 相同批注文本不重复写入）。
   */
  public annotateSelection(input: AnnotateSelectionInput): {
    readonly annotation: PaperAnnotation
    readonly deduplicated: boolean
  } {
    const cleanNote = typeof input.note === 'string' ? input.note.trim() : ''
    if (!cleanNote || cleanNote.length > MAX_NOTE_LEN) {
      throw new ResearchWorkbenchError('INVALID_INPUT', `批注内容不能为空且不能超过 ${MAX_NOTE_LEN} 字符`)
    }
    const paper = this.verifySelectionSource(input.selection)
    const dedupKey = sha256Hex(
      JSON.stringify({
        docId: input.selection.docId,
        page: input.selection.page,
        anchor: input.selection.anchor,
        digest: input.selection.digest,
        note: cleanNote,
      }),
    )

    const state = this.store.read()
    const existing = state.annotations.find(a => a.dedupKey === dedupKey)
    if (existing) {
      return { annotation: existing, deduplicated: true }
    }

    const nowMs = input.nowMs ?? Date.now()
    const annotation: PaperAnnotation = {
      id: `ann_${dedupKey.slice(0, 16)}`,
      dedupKey,
      docId: paper.docId,
      title: paper.title,
      sourcePath: paper.sourcePath,
      page: input.selection.page,
      anchor: input.selection.anchor,
      digest: input.selection.digest,
      sourceUri: input.selection.sourceUri,
      selectedText: input.selection.selectedText,
      note: cleanNote,
      ...(input.color ? { color: input.color } : {}),
      tags: input.tags ? Array.from(new Set(input.tags.map(t => t.trim()).filter(Boolean))) : [],
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    state.annotations.unshift(annotation)
    this.store.commit()
    return { annotation, deduplicated: false }
  }

  /**
   * 移动文献文件路径（保留 Paper 记录并更新最新路径；旧路径的跳回将明确报告 PAPER_SOURCE_MOVED）。
   */
  public movePaper(docId: string, newVirtualPath: string, nowMs = Date.now()): PaperDocument {
    const cleanNewPath = assertSafeVirtualPath(newVirtualPath, 'newVirtualPath')
    const state = this.store.read()
    const idx = state.papers.findIndex(p => p.docId === docId)
    if (idx < 0 || state.papers[idx].status === 'missing') {
      throw new ResearchWorkbenchError('PAPER_SOURCE_MISSING', `无法移动不存在的文献 (${docId})`, { docId })
    }
    const prev = state.papers[idx]
    if (this.files) {
      const prevContent = this.files.readFile(prev.sourcePath)
      this.files.deleteFile(prev.sourcePath)
      this.files.writeFile(
        cleanNewPath,
        prevContent ?? JSON.stringify({ docId: prev.docId, title: prev.title, docDigest: prev.docDigest }),
      )
    }
    const updated: PaperDocument = {
      ...prev,
      sourcePath: cleanNewPath,
      status: 'available',
      movedToPath: undefined,
      updatedAt: nowMs,
    }
    state.papers[idx] = updated
    if (state.activePaperId === docId && state.activeSelection?.sourcePath === prev.sourcePath) {
      state.activeSelection = null
    }
    this.store.commit()
    return updated
  }

  /**
   * 模拟文献文件被外部移走（原位置失联，明确标为 moved）。
   */
  public markPaperMoved(docId: string, movedToPath?: string, nowMs = Date.now()): PaperDocument {
    const cleanTarget = movedToPath ? assertSafeVirtualPath(movedToPath, 'movedToPath') : undefined
    const state = this.store.read()
    const idx = state.papers.findIndex(p => p.docId === docId)
    if (idx < 0) {
      throw new ResearchWorkbenchError('PAPER_SOURCE_MISSING', `文献不存在 (${docId})`, { docId })
    }
    const prev = state.papers[idx]
    if (this.files) {
      this.files.deleteFile(prev.sourcePath)
      if (cleanTarget) {
        this.files.writeFile(cleanTarget, JSON.stringify({ docId: prev.docId, movedFrom: prev.sourcePath }))
      }
    }
    const updated: PaperDocument = {
      ...prev,
      status: 'moved',
      ...(cleanTarget ? { movedToPath: cleanTarget } : {}),
      updatedAt: nowMs,
    }
    state.papers[idx] = updated
    this.store.commit()
    return updated
  }

  /**
   * 删除文献（使文献不可达，后续回查明确报错 PAPER_SOURCE_MISSING）。
   */
  public deletePaper(docId: string, nowMs = Date.now()): boolean {
    const state = this.store.read()
    const idx = state.papers.findIndex(p => p.docId === docId)
    if (idx < 0) return false
    const prev = state.papers[idx]
    if (this.files) {
      this.files.deleteFile(prev.sourcePath)
    }
    state.papers[idx] = {
      ...prev,
      status: 'missing',
      updatedAt: nowMs,
    }
    if (state.activePaperId === docId) {
      state.activeSelection = null
    }
    this.store.commit()
    return true
  }

  /**
   * 从卡片或批注跳回原文位置，严格校验 docId、路径、页码、锚点与摘要。
   */
  public jumpToSource(target: JumpToSourceTarget): JumpToSourceResult {
    const paper = this.assertPaperAvailable(target.docId, target.expectedPath)
    const pageObj = paper.pages.find(p => p.page === target.page)
    if (!pageObj) {
      throw new ResearchWorkbenchError(
        'STALE_SOURCE',
        `文献 ${paper.title} 中未找到第 ${target.page} 页`,
        { docId: target.docId, page: target.page, anchor: target.anchor },
      )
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
        throw new ResearchWorkbenchError(
          'STALE_SOURCE',
          `锚点 ${target.anchor} 超出当前 PDF 页面范围`,
          { docId: target.docId, page: target.page, anchor: target.anchor },
        )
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
      throw new ResearchWorkbenchError(
        'STALE_SOURCE',
        `文献摘要不匹配，原文选区已修改 (${target.docId} p.${target.page})`,
        {
          docId: target.docId,
          page: target.page,
          anchor: target.anchor,
          expectedDigest: target.digest,
          actualDigest: recomputedDigest,
        },
      )
    }

    const state = this.store.read()
    state.activePaperId = paper.docId
    state.activePage = pageObj.page
    this.store.commit()

    return {
      ok: true,
      docId: paper.docId,
      title: paper.title,
      sourcePath: paper.sourcePath,
      page: pageObj.page,
      anchor: target.anchor,
      digest: target.digest,
      selectedText,
      pageText: pageObj.text,
    }
  }
}

export function createUniPapersSubplugin(service: UniPapersService): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const hasSelectionCap = api.grantedOptionalCapabilities.includes('selection.emit')
      const hasWorkspaceFs = api.grantedOptionalCapabilities.includes('workspace.fs')

      if (hasWorkspaceFs) {
        try {
          const files = api.hostService<WorkbenchFileAdapter>('union.workbench.files')
          service.setFileAdapter(files)
          service.syncPaperFilesToAdapter()
        } catch {
          // ignore if host lacks files service
        }
      } else {
        service.setFileAdapter(null)
      }

      if (hasSelectionCap) {
        try {
          const sel = api.hostService<WorkbenchSelectionAdapter>('union.selection')
          service.setSelectionAdapter(sel)
        } catch {
          service.setSelectionAdapter(null)
        }
      } else {
        service.setSelectionAdapter(null)
      }

      api.registerContribution('command', 'unipapers.open', (docId?: unknown, page?: unknown) => {
        if (typeof docId === 'string' && docId.trim()) {
          return service.openPaper(docId, typeof page === 'number' ? page : undefined)
        }
        return {
          moduleId: 'unipapers',
          papers: service.listPapers().map(p => ({ docId: p.docId, title: p.title, status: p.status })),
        }
      })

      api.registerContribution('command', 'unipapers.openPaper', (docId: unknown, page?: unknown) =>
        service.openPaper(String(docId ?? ''), typeof page === 'number' ? page : undefined),
      )

      api.registerContribution('command', 'unipapers.selectPassage', (input: unknown) =>
        service.selectPassage(input as SelectPassageInput),
      )

      api.registerContribution('command', 'unipapers.annotate', (input: unknown) =>
        service.annotateSelection(input as AnnotateSelectionInput),
      )

      api.registerContribution('command', 'unipapers.jumpToSource', (target: unknown) =>
        service.jumpToSource(target as JumpToSourceTarget),
      )

      api.registerContribution('view', 'unipapers.main', () => ({
        moduleId: 'unipapers',
        paperCount: service.listPapers().length,
        annotationCount: service.listAnnotations().length,
        activeSelection: service.getActiveSelection(),
      }))

      api.onDispose(() => {
        service.setSelectionAdapter(null)
        service.setFileAdapter(null)
      })
    },
  }
}
