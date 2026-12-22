import * as path from 'node:path'
import {
  FrontendServiceError,
  type DisposableHandle,
  type DocumentIdentityInput,
  type DocumentOpenInput,
  type DocumentSnapshot,
  type FocusInput,
  type FocusSnapshot,
  type PanelOpenInput,
  type PanelRestoreResult,
  type PanelSnapshot,
  type SelectionInput,
  type SelectionSnapshot,
  type WorkspaceInput,
  type WorkspaceSnapshot,
} from './types.js'

function normalizePathText(raw: string): string {
  const replaced = raw.replace(/\\/g, '/')
  if (/^[a-zA-Z]:\//.test(replaced)) {
    return path.posix.normalize(replaced)
  }
  return path.posix.normalize(replaced)
}

export function extractFileName(fsPathOrUri: string): string {
  const clean = fsPathOrUri.split('?')[0].split('#')[0]
  return path.posix.basename(clean.replace(/\\/g, '/')) || 'untitled'
}

export function canonicalDocIdentity(
  input: DocumentIdentityInput,
  defaultWorkspaceId: string,
): {
  readonly docKey: string
  readonly workspaceId: string
  readonly uri: string
  readonly fsPath: string
  readonly scheme: string
  readonly query: string
  readonly fileName: string
} {
  const workspaceId = (input.workspaceId ?? defaultWorkspaceId).trim()
  if (!workspaceId) {
    throw new FrontendServiceError('INVALID_INPUT', {
      phase: 'bus',
      path: 'document.workspaceId',
      message: '文档标识缺少有效的 workspaceId',
    })
  }

  let scheme = (input.scheme ?? '').trim()
  let fsPath = (input.fsPath ?? '').trim()
  let query = (input.query ?? '').trim().replace(/^\?/, '')
  let uri = (input.uri ?? '').trim()

  if (uri) {
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(uri)
    if (schemeMatch) {
      scheme ||= schemeMatch[1]
      const rest = schemeMatch[2]
      const qIdx = rest.indexOf('?')
      const rawPathPart = qIdx >= 0 ? rest.slice(0, qIdx) : rest
      const rawQueryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : ''
      if (!query && rawQueryPart) {
        query = rawQueryPart.split('#')[0]
      }
      if (!fsPath) {
        if (scheme === 'file' && rawPathPart.startsWith('//')) {
          try {
            fsPath = decodeURIComponent(new URL(uri).pathname)
          } catch {
            fsPath = rawPathPart.replace(/^\/+/, '/')
          }
        } else {
          fsPath = decodeURIComponent(rawPathPart)
        }
      }
    } else if (!fsPath) {
      fsPath = uri
    }
  }

  if (!fsPath) {
    throw new FrontendServiceError('INVALID_INPUT', {
      phase: 'bus',
      path: 'document.fsPath',
      message: '文档标识必须提供 uri 或 fsPath',
    })
  }

  scheme ||= 'file'
  const normalizedPath = normalizePathText(fsPath)
  if (!uri) {
    const encodedPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`
    uri = scheme === 'file'
      ? `file://${encodedPath}${query ? `?${query}` : ''}`
      : `${scheme}:${encodedPath}${query ? `?${query}` : ''}`
  }

  const docKey = JSON.stringify([workspaceId, scheme, normalizedPath, query])
  return {
    docKey,
    workspaceId,
    uri,
    fsPath: normalizedPath,
    scheme,
    query,
    fileName: extractFileName(normalizedPath),
  }
}

interface MutableDocState {
  readonly docKey: string
  readonly workspaceId: string
  readonly uri: string
  readonly fsPath: string
  readonly scheme: string
  readonly query: string
  readonly fileName: string
  readonly viewType: string
  readonly languageId: string
  version: number
  revision: string
  dirty: boolean
  content: string
  ownerModuleId?: string
  lastSaveError?: string
}

interface MutablePanelState {
  readonly panelId: string
  readonly viewType: string
  readonly ownerModuleId: string
  readonly workspaceId: string
  readonly workspaceEpoch: number
  docKey?: string
  docVersion?: number
  docRevision?: string
  generation: number
  visible: boolean
  active: boolean
  disposed: boolean
}

interface ScopedListener<T> {
  readonly id: number
  readonly moduleId: string
  readonly fn: (payload: T) => void
}

export class WorkspaceDocumentBus {
  #workspace: WorkspaceSnapshot
  #documents = new Map<string, MutableDocState>()
  #activeDocKey: string | undefined
  #activeEpoch = 0
  #selectionEpoch = 0
  #focusEpoch = 0
  #selection: SelectionSnapshot
  #focus: FocusSnapshot
  #panels = new Map<string, MutablePanelState>()
  #nextListenerId = 1

  readonly #workspaceListeners = new Map<number, ScopedListener<WorkspaceSnapshot>>()
  readonly #documentListeners = new Map<number, ScopedListener<{ event: string; document: DocumentSnapshot; activeEpoch: number }>>()
  readonly #selectionListeners = new Map<number, ScopedListener<SelectionSnapshot>>()
  readonly #focusListeners = new Map<number, ScopedListener<FocusSnapshot>>()
  readonly #panelListeners = new Map<number, ScopedListener<{ event: string; panel: PanelSnapshot }>>()

  constructor(initialWorkspace: WorkspaceInput = {
    workspaceId: 'default',
    workspaceRoot: '/',
  }) {
    this.#workspace = Object.freeze({
      workspaceId: initialWorkspace.workspaceId,
      workspaceRoot: normalizePathText(initialWorkspace.workspaceRoot),
      ...(initialWorkspace.vaultRoot !== undefined ? { vaultRoot: normalizePathText(initialWorkspace.vaultRoot) } : {}),
      ...(initialWorkspace.endpoint !== undefined ? { endpoint: initialWorkspace.endpoint } : {}),
      ...(initialWorkspace.label !== undefined ? { label: initialWorkspace.label } : {}),
      epoch: 1,
    })
    this.#selection = Object.freeze({
      workspaceId: this.#workspace.workspaceId,
      workspaceEpoch: this.#workspace.epoch,
      docKey: '',
      docVersion: 0,
      activeEpoch: 0,
      selectionEpoch: 0,
      kind: 'none',
      itemIds: Object.freeze([]),
    })
    this.#focus = Object.freeze({
      target: 'none',
      isComposing: false,
      unikeysMode: 'disabled',
      focusEpoch: 0,
    })
  }

  get activeWorkspace(): WorkspaceSnapshot {
    return this.#workspace
  }

  get activeEpoch(): number {
    return this.#activeEpoch
  }

  get activeDocument(): DocumentSnapshot | undefined {
    if (!this.#activeDocKey) return undefined
    const doc = this.#documents.get(this.#activeDocKey)
    return doc ? this.#snapshotDoc(doc) : undefined
  }

  get activeSelection(): SelectionSnapshot {
    return this.#selection
  }

  get activeFocus(): FocusSnapshot {
    return this.#focus
  }

  #snapshotDoc(doc: MutableDocState): DocumentSnapshot {
    return Object.freeze({
      docKey: doc.docKey,
      workspaceId: doc.workspaceId,
      uri: doc.uri,
      fsPath: doc.fsPath,
      scheme: doc.scheme,
      query: doc.query,
      fileName: doc.fileName,
      viewType: doc.viewType,
      languageId: doc.languageId,
      version: doc.version,
      revision: doc.revision,
      dirty: doc.dirty,
      content: doc.content,
      ...(doc.ownerModuleId !== undefined ? { ownerModuleId: doc.ownerModuleId } : {}),
      ...(doc.lastSaveError !== undefined ? { lastSaveError: doc.lastSaveError } : {}),
    })
  }

  #snapshotPanel(panel: MutablePanelState): PanelSnapshot {
    return Object.freeze({
      panelId: panel.panelId,
      viewType: panel.viewType,
      ownerModuleId: panel.ownerModuleId,
      workspaceId: panel.workspaceId,
      workspaceEpoch: panel.workspaceEpoch,
      ...(panel.docKey !== undefined ? { docKey: panel.docKey } : {}),
      ...(panel.docVersion !== undefined ? { docVersion: panel.docVersion } : {}),
      ...(panel.docRevision !== undefined ? { docRevision: panel.docRevision } : {}),
      generation: panel.generation,
      visible: panel.visible,
      active: panel.active,
      disposed: panel.disposed,
    })
  }

  #emit<T>(map: Map<number, ScopedListener<T>>, payload: T): void {
    for (const listener of [...map.values()]) {
      listener.fn(payload)
    }
  }

  #addListener<T>(
    map: Map<number, ScopedListener<T>>,
    moduleId: string,
    fn: (payload: T) => void,
  ): DisposableHandle {
    if (!moduleId || typeof moduleId !== 'string') {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'bus',
        path: 'subscribe.moduleId',
        message: '订阅监听器必须绑定所属 moduleId',
      })
    }
    const id = this.#nextListenerId++
    map.set(id, { id, moduleId, fn })
    return {
      dispose: () => {
        map.delete(id)
      },
    }
  }

  subscribeWorkspace(moduleId: string, fn: (ws: WorkspaceSnapshot) => void): DisposableHandle {
    return this.#addListener(this.#workspaceListeners, moduleId, fn)
  }

  subscribeDocument(
    moduleId: string,
    fn: (evt: { event: string; document: DocumentSnapshot; activeEpoch: number }) => void,
  ): DisposableHandle {
    return this.#addListener(this.#documentListeners, moduleId, fn)
  }

  subscribeSelection(moduleId: string, fn: (sel: SelectionSnapshot) => void): DisposableHandle {
    return this.#addListener(this.#selectionListeners, moduleId, fn)
  }

  subscribeFocus(moduleId: string, fn: (focus: FocusSnapshot) => void): DisposableHandle {
    return this.#addListener(this.#focusListeners, moduleId, fn)
  }

  subscribePanel(
    moduleId: string,
    fn: (evt: { event: string; panel: PanelSnapshot }) => void,
  ): DisposableHandle {
    return this.#addListener(this.#panelListeners, moduleId, fn)
  }

  getListenerCount(moduleId?: string): number {
    const allMaps = [
      this.#workspaceListeners,
      this.#documentListeners,
      this.#selectionListeners,
      this.#focusListeners,
      this.#panelListeners,
    ]
    let total = 0
    for (const m of allMaps) {
      for (const listener of m.values()) {
        if (!moduleId || listener.moduleId === moduleId) {
          total++
        }
      }
    }
    return total
  }

  disposeByModule(moduleId: string): number {
    let removed = 0
    const allMaps = [
      this.#workspaceListeners,
      this.#documentListeners,
      this.#selectionListeners,
      this.#focusListeners,
      this.#panelListeners,
    ]
    for (const m of allMaps) {
      for (const [id, listener] of [...m.entries()]) {
        if (listener.moduleId === moduleId) {
          m.delete(id)
          removed++
        }
      }
    }
    for (const panel of [...this.#panels.values()]) {
      if (panel.ownerModuleId === moduleId && !panel.disposed) {
        this.disposePanel(panel.panelId)
      }
    }
    return removed
  }

  switchWorkspace(next: WorkspaceInput): WorkspaceSnapshot {
    if (!next?.workspaceId || !next?.workspaceRoot) {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'bus',
        path: 'workspace',
        message: '切换工作区必须提供 workspaceId 和 workspaceRoot',
      })
    }
    const prev = this.#workspace
    const nextEpoch = prev.epoch + 1
    this.#workspace = Object.freeze({
      workspaceId: next.workspaceId,
      workspaceRoot: normalizePathText(next.workspaceRoot),
      ...(next.vaultRoot !== undefined ? { vaultRoot: normalizePathText(next.vaultRoot) } : {}),
      ...(next.endpoint !== undefined ? { endpoint: next.endpoint } : {}),
      ...(next.label !== undefined ? { label: next.label } : {}),
      epoch: nextEpoch,
    })

    if (this.#activeDocKey) {
      const current = this.#documents.get(this.#activeDocKey)
      if (!current || current.workspaceId !== this.#workspace.workspaceId) {
        this.#activeDocKey = undefined
        this.#activeEpoch++
      }
    }

    this.#selectionEpoch++
    this.#selection = Object.freeze({
      workspaceId: this.#workspace.workspaceId,
      workspaceEpoch: this.#workspace.epoch,
      docKey: this.#activeDocKey ?? '',
      docVersion: this.#activeDocKey ? (this.#documents.get(this.#activeDocKey)?.version ?? 0) : 0,
      activeEpoch: this.#activeEpoch,
      selectionEpoch: this.#selectionEpoch,
      kind: 'none',
      itemIds: Object.freeze([]),
    })

    this.#emit(this.#workspaceListeners, this.#workspace)
    return this.#workspace
  }

  resolveDocumentKey(input: DocumentIdentityInput | string): string {
    if (typeof input === 'string') {
      if (this.#documents.has(input)) return input
      return canonicalDocIdentity({ fsPath: input }, this.#workspace.workspaceId).docKey
    }
    return canonicalDocIdentity(input, this.#workspace.workspaceId).docKey
  }

  openDocument(input: DocumentOpenInput): DocumentSnapshot {
    const identity = canonicalDocIdentity(input, this.#workspace.workspaceId)
    let doc = this.#documents.get(identity.docKey)
    const isNew = !doc
    if (!doc) {
      doc = {
        ...identity,
        viewType: input.viewType ?? 'default',
        languageId: input.languageId ?? 'plaintext',
        version: 1,
        revision: input.revision ?? 'rev-1',
        dirty: false,
        content: input.content ?? '',
        ownerModuleId: input.ownerModuleId,
      }
      this.#documents.set(identity.docKey, doc)
    }
    if (input.activate !== false) {
      this.#activateKey(doc.docKey)
    }
    const snap = this.#snapshotDoc(doc)
    this.#emit(this.#documentListeners, {
      event: isNew ? 'open' : 'focus',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return snap
  }

  getDocument(docKeyOrInput: string | DocumentIdentityInput): DocumentSnapshot | undefined {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    return doc ? this.#snapshotDoc(doc) : undefined
  }

  listDocuments(workspaceId?: string): readonly DocumentSnapshot[] {
    const result: DocumentSnapshot[] = []
    for (const doc of this.#documents.values()) {
      if (workspaceId && doc.workspaceId !== workspaceId) continue
      result.push(this.#snapshotDoc(doc))
    }
    return Object.freeze(result)
  }

  #activateKey(docKey: string): void {
    this.#activeDocKey = docKey
    this.#activeEpoch++
  }

  clearActiveDocument(): void {
    if (!this.#activeDocKey) return
    const previous = this.activeDocument
    this.#activeDocKey = undefined
    this.#activeEpoch++
    this.setSelection({ kind: 'none' })
    if (previous) this.#emit(this.#documentListeners, {
      event: 'blur', document: previous, activeEpoch: this.#activeEpoch,
    })
  }

  setActiveDocument(docKeyOrInput: string | DocumentIdentityInput): DocumentSnapshot {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: 'activeDocument',
        message: '目标文档未打开，无法设为活动文档',
      })
    }
    if (doc.workspaceId !== this.#workspace.workspaceId) {
      throw new FrontendServiceError('STALE_WORKSPACE', {
        phase: 'bus',
        path: 'activeDocument',
        message: '目标文档不属于当前活动工作区',
      })
    }
    this.#activateKey(doc.docKey)
    const snap = this.#snapshotDoc(doc)
    this.#emit(this.#documentListeners, {
      event: 'activate',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return snap
  }

  updateDocument(
    docKeyOrInput: string | DocumentIdentityInput,
    patch: {
      readonly content?: string
      readonly dirty?: boolean
      readonly revision?: string
      readonly clearSaveError?: boolean
    },
  ): DocumentSnapshot {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: 'updateDocument',
        message: '未找到目标文档',
      })
    }
    if (patch.content !== undefined) {
      doc.content = patch.content
    }
    if (patch.dirty !== undefined) {
      doc.dirty = patch.dirty
    } else if (patch.content !== undefined) {
      doc.dirty = true
    }
    if (patch.revision !== undefined) {
      doc.revision = patch.revision
    }
    if (patch.clearSaveError) {
      doc.lastSaveError = undefined
    }
    doc.version++
    const snap = this.#snapshotDoc(doc)
    this.#emit(this.#documentListeners, {
      event: 'change',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return snap
  }

  markDocumentSaved(
    docKeyOrInput: string | DocumentIdentityInput,
    savedVersion: number,
    nextRevision: string,
  ): DocumentSnapshot {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: 'markDocumentSaved',
        message: '未找到目标文档',
      })
    }
    doc.revision = nextRevision
    doc.lastSaveError = undefined
    // If newer edits landed while the save was in flight, keep dirty=true.
    if (doc.version === savedVersion) {
      doc.dirty = false
    }
    const snap = this.#snapshotDoc(doc)
    this.#emit(this.#documentListeners, {
      event: 'save',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return snap
  }

  markDocumentSaveFailed(
    docKeyOrInput: string | DocumentIdentityInput,
    errorMessage: string,
  ): DocumentSnapshot {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: 'markDocumentSaveFailed',
        message: '未找到目标文档',
      })
    }
    doc.dirty = true
    doc.lastSaveError = errorMessage
    const snap = this.#snapshotDoc(doc)
    this.#emit(this.#documentListeners, {
      event: 'save-failed',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return snap
  }

  closeDocument(docKeyOrInput: string | DocumentIdentityInput): boolean {
    const key = this.resolveDocumentKey(docKeyOrInput)
    const doc = this.#documents.get(key)
    if (!doc) return false
    const snap = this.#snapshotDoc(doc)
    this.#documents.delete(key)
    if (this.#activeDocKey === key) {
      this.#activeDocKey = undefined
      this.#activeEpoch++
    }
    this.#emit(this.#documentListeners, {
      event: 'close',
      document: snap,
      activeEpoch: this.#activeEpoch,
    })
    return true
  }

  setSelection(input: SelectionInput): SelectionSnapshot {
    const targetDocKey = input.docKey ?? this.#activeDocKey ?? ''
    const targetDoc = targetDocKey ? this.#documents.get(targetDocKey) : undefined
    if (targetDoc && targetDoc.workspaceId !== this.#workspace.workspaceId) {
      throw new FrontendServiceError('STALE_WORKSPACE', {
        phase: 'bus',
        path: 'selection.docKey',
        message: '禁止将跨工作区文档写入当前选区',
      })
    }
    this.#selectionEpoch++
    this.#selection = Object.freeze({
      workspaceId: this.#workspace.workspaceId,
      workspaceEpoch: this.#workspace.epoch,
      docKey: targetDocKey,
      docVersion: targetDoc?.version ?? 0,
      activeEpoch: this.#activeEpoch,
      selectionEpoch: this.#selectionEpoch,
      kind: input.kind,
      itemIds: Object.freeze([...(input.itemIds ?? [])]),
      ...(input.primaryId !== undefined ? { primaryId: input.primaryId } : {}),
      ...(input.range !== undefined ? { range: Object.freeze({ ...input.range }) } : {}),
      ...(input.cell !== undefined ? { cell: Object.freeze({ ...input.cell }) } : {}),
      ...(input.typeId !== undefined ? { typeId: input.typeId } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.metadata !== undefined ? { metadata: Object.freeze({ ...input.metadata }) } : {}),
    })
    this.#emit(this.#selectionListeners, this.#selection)
    return this.#selection
  }

  setFocus(input: FocusInput): FocusSnapshot {
    this.#focusEpoch++
    this.#focus = Object.freeze({
      target: input.target,
      ...(input.panelId !== undefined ? { panelId: input.panelId } : {}),
      ...(input.docKey !== undefined ? { docKey: input.docKey } : {}),
      isComposing: input.isComposing ?? false,
      unikeysMode: input.unikeysMode ?? this.#focus.unikeysMode,
      ...(input.activeViewType !== undefined ? { activeViewType: input.activeViewType } : {}),
      focusEpoch: this.#focusEpoch,
    })
    this.#emit(this.#focusListeners, this.#focus)
    return this.#focus
  }

  openPanel(input: PanelOpenInput): PanelSnapshot {
    const doc = input.docKey ? this.#documents.get(input.docKey) : this.activeDocument
    const existing = this.#panels.get(input.panelId)
    const generation = existing ? existing.generation + 1 : 1
    const panel: MutablePanelState = {
      panelId: input.panelId,
      viewType: input.viewType,
      ownerModuleId: input.ownerModuleId,
      workspaceId: this.#workspace.workspaceId,
      workspaceEpoch: this.#workspace.epoch,
      docKey: input.docKey ?? doc?.docKey,
      docVersion: doc?.version,
      docRevision: doc?.revision,
      generation,
      visible: input.visible ?? true,
      active: input.active ?? true,
      disposed: false,
    }
    if (panel.active) {
      for (const other of this.#panels.values()) {
        if (other.panelId !== panel.panelId) other.active = false
      }
    }
    this.#panels.set(panel.panelId, panel)
    const snap = this.#snapshotPanel(panel)
    this.#emit(this.#panelListeners, { event: 'open', panel: snap })
    return snap
  }

  getPanel(panelId: string): PanelSnapshot | undefined {
    const panel = this.#panels.get(panelId)
    return panel ? this.#snapshotPanel(panel) : undefined
  }

  listPanels(ownerModuleId?: string): readonly PanelSnapshot[] {
    const list: PanelSnapshot[] = []
    for (const panel of this.#panels.values()) {
      if (panel.disposed) continue
      if (ownerModuleId && panel.ownerModuleId !== ownerModuleId) continue
      list.push(this.#snapshotPanel(panel))
    }
    return Object.freeze(list)
  }

  hidePanel(panelId: string): PanelSnapshot {
    const panel = this.#panels.get(panelId)
    if (!panel || panel.disposed) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: `panel.${panelId}`,
        message: '面板不存在或已销毁',
      })
    }
    panel.visible = false
    panel.active = false
    const snap = this.#snapshotPanel(panel)
    this.#emit(this.#panelListeners, { event: 'hide', panel: snap })
    return snap
  }

  restorePanel(
    panelId: string,
    hasUnsavedDraftCheck?: (panel: PanelSnapshot) => boolean,
  ): PanelRestoreResult {
    const panel = this.#panels.get(panelId)
    if (!panel || panel.disposed) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: `panel.${panelId}`,
        message: '面板不存在或已销毁，无法恢复',
      })
    }

    const reasons: string[] = []
    if (panel.workspaceId !== this.#workspace.workspaceId || panel.workspaceEpoch !== this.#workspace.epoch) {
      reasons.push('workspace-changed')
    }
    const currentDoc = panel.docKey ? this.#documents.get(panel.docKey) : undefined
    if (panel.docKey && !currentDoc) {
      reasons.push('document-closed')
    } else if (currentDoc) {
      if (currentDoc.version !== panel.docVersion) reasons.push('document-version-changed')
      if (currentDoc.revision !== panel.docRevision) reasons.push('document-revision-changed')
    }

    for (const other of this.#panels.values()) {
      if (other.panelId !== panel.panelId) other.active = false
    }
    panel.visible = true
    panel.active = true
    panel.generation++

    const preRestoreSnap = this.#snapshotPanel(panel)
    const hasUnsavedDraft = hasUnsavedDraftCheck ? hasUnsavedDraftCheck(preRestoreSnap) : Boolean(currentDoc?.dirty)
    const snap = this.#snapshotPanel(panel)
    this.#emit(this.#panelListeners, { event: 'restore', panel: snap })
    return Object.freeze({
      panel: snap,
      needsResync: reasons.length > 0,
      reasons: Object.freeze(reasons),
      hasUnsavedDraft,
    })
  }

  syncPanelSnapshot(panelId: string): PanelSnapshot {
    const panel = this.#panels.get(panelId)
    if (!panel || panel.disposed) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'bus',
        path: `panel.${panelId}`,
        message: '面板不存在或已销毁',
      })
    }
    const currentDoc = panel.docKey ? this.#documents.get(panel.docKey) : undefined
    panel.docVersion = currentDoc?.version
    panel.docRevision = currentDoc?.revision
    panel.generation++
    const snap = this.#snapshotPanel(panel)
    this.#emit(this.#panelListeners, { event: 'sync', panel: snap })
    return snap
  }

  disposePanel(panelId: string): boolean {
    const panel = this.#panels.get(panelId)
    if (!panel || panel.disposed) return false
    panel.visible = false
    panel.active = false
    panel.disposed = true
    const snap = this.#snapshotPanel(panel)
    this.#emit(this.#panelListeners, { event: 'dispose', panel: snap })
    return true
  }
}
