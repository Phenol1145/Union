import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { WorkspaceDocumentBus } from './contextBus.js'
import type { DraftRecoveryService } from './draftRecovery.js'
import type { WebviewOperationFence } from './webviewFence.js'
import {
  FrontendServiceError,
  type DisposableHandle,
  type DraftRecord,
  type DraftScope,
  type FenceToken,
  type SharedTypeBackend,
  type SharedTypeSaveReceipt,
  type TypeCatalogSnapshot,
  type TypeSchema,
} from './types.js'

export type CompileDraft = (catalog: TypeCatalogSnapshot, draft: TypeDraftPayload, storageDir: string) => Promise<string>

export interface TypeDraftPayload {
  readonly typeId: string
  readonly entry: TypeSchema
  readonly version: number
  readonly revision: string
  readonly pendingVersion?: number
}

interface TypeSubmission {
  readonly version: number
  readonly entry: TypeSchema
  readonly revision?: string
}

export interface TypeSessionEvent {
  readonly type:
    | 'catalog-loaded'
    | 'catalog-updated'
    | 'select'
    | 'draft-saved'
    | 'draft-recovered'
    | 'draft-discarded'
    | 'saved'
    | 'pending'
    | 'conflict'
    | 'save-failed'
  readonly typeId?: string
  readonly workspaceId: string
  readonly endpoint: string
  readonly providerMode: 'shared-gateway' | 'local-fallback'
  readonly message?: string
  readonly revision?: string
  readonly remote?: TypeSchema
  readonly catalog?: TypeCatalogSnapshot
  readonly draft?: TypeDraftPayload
}

function typeDraftScope(workspaceId: string, endpoint: string, typeId: string): DraftScope {
  return {
    workspaceId,
    docKey: `types://${endpoint}/${workspaceId}/${typeId}`,
    moduleId: 'union.sharedTypeEditor',
    kind: 'type-schema',
  }
}

export class SharedTypeEditorService {
  readonly #bus: WorkspaceDocumentBus
  readonly #drafts: DraftRecoveryService
  readonly #listeners = new Map<number, { readonly moduleId: string; readonly fn: (evt: TypeSessionEvent) => void }>()
  #nextListenerId = 1

  #backend: SharedTypeBackend
  #fallbackBackend?: SharedTypeBackend
  #catalog?: TypeCatalogSnapshot
  #activeTypeId?: string
  #activePanelId?: string
  #endpoint = 'local://default'
  #sequence = 0
  #busy = new Map<string, { saving: number; retrying: boolean }>()
  #versions = new Map<string, number>()
  // A webview generation is local to that editor. A different window may have
  // replaced the draft on disk even if its generation number is lower.
  #draftHeads = new Map<string, string>()

  constructor(deps: {
    readonly bus: WorkspaceDocumentBus
    readonly drafts: DraftRecoveryService
    readonly backend: SharedTypeBackend
    readonly fallbackBackend?: SharedTypeBackend
    readonly endpoint?: string
  }) {
    this.#bus = deps.bus
    this.#drafts = deps.drafts
    this.#backend = deps.backend
    this.#fallbackBackend = deps.fallbackBackend
    if (deps.endpoint) this.#endpoint = deps.endpoint
  }

  setEndpoint(endpoint: string): void {
    this.#endpoint = endpoint
  }

  setBackend(backend: SharedTypeBackend): void {
    this.#backend = backend
  }

  get currentCatalog(): TypeCatalogSnapshot | undefined {
    return this.#catalog
  }

  get activeTypeId(): string | undefined {
    return this.#activeTypeId
  }

  subscribe(moduleId: string, fn: (evt: TypeSessionEvent) => void): DisposableHandle {
    const id = this.#nextListenerId++
    this.#listeners.set(id, { moduleId, fn })
    return {
      dispose: () => {
        this.#listeners.delete(id)
      },
    }
  }

  disposeByModule(moduleId: string): number {
    let count = 0
    for (const [id, entry] of [...this.#listeners.entries()]) {
      if (entry.moduleId === moduleId) {
        this.#listeners.delete(id)
        count++
      }
    }
    return count
  }

  #emit(evt: TypeSessionEvent): void {
    for (const listener of [...this.#listeners.values()]) {
      listener.fn(evt)
    }
  }

  #scopeKey(workspaceId: string, endpoint: string, typeId: string): string {
    return JSON.stringify([workspaceId, endpoint, typeId])
  }

  #baseRevision(typeId: string): string {
    const revs = this.#catalog?.revisions ?? {}
    return Object.hasOwn(revs, typeId) ? revs[typeId] : 'new'
  }

  async openOrRefresh(options: {
    readonly typeId?: string
    readonly panelId?: string
    readonly preferFallback?: boolean
  } = {}): Promise<TypeCatalogSnapshot> {
    const ws = this.#bus.activeWorkspace
    if (this.#catalog && (this.#catalog.workspaceId !== ws.workspaceId || this.#catalog.endpoint !== this.#endpoint)) {
      this.#activeTypeId = undefined
      this.#catalog = undefined
    }
    const seq = ++this.#sequence
    const provider = options.preferFallback && this.#fallbackBackend
      ? this.#fallbackBackend
      : this.#backend

    let loaded: TypeCatalogSnapshot
    try {
      loaded = await provider.getCatalog(ws.workspaceId, this.#endpoint)
    } catch (error) {
      if (this.#fallbackBackend && provider !== this.#fallbackBackend) {
        loaded = await this.#fallbackBackend.getCatalog(ws.workspaceId, this.#endpoint)
      } else {
        throw error
      }
    }

    if (loaded.workspaceId !== ws.workspaceId || loaded.endpoint !== this.#endpoint) {
      throw new FrontendServiceError('STALE_WORKSPACE', {
        phase: 'type-editor',
        path: 'openOrRefresh',
        message: '返回的类型目录不属于当前活动工作区或网关端点',
      })
    }

    // Never clobber an active in-flight save or a newer sequence!
    if (seq !== this.#sequence || this.#busy.size > 0) {
      return this.#catalog ?? loaded
    }

    this.#catalog = loaded
    if (options.typeId) {
      this.#activeTypeId = options.typeId
    } else if (!this.#activeTypeId || !loaded.types.some(t => t.id === this.#activeTypeId)) {
      this.#activeTypeId = loaded.types[0]?.id
    }
    if (options.panelId) {
      this.#activePanelId = options.panelId
    }

    this.#emit({
      type: 'catalog-loaded',
      typeId: this.#activeTypeId,
      workspaceId: ws.workspaceId,
      endpoint: this.#endpoint,
      providerMode: loaded.providerMode,
    })
    return loaded
  }

  selectType(typeId: string, panelId?: string): void {
    this.#activeTypeId = typeId
    if (panelId !== undefined) this.#activePanelId = panelId
    const ws = this.#bus.activeWorkspace
    this.#emit({
      type: 'select',
      typeId,
      workspaceId: ws.workspaceId,
      endpoint: this.#endpoint,
      providerMode: this.#catalog?.providerMode ?? 'shared-gateway',
    })
  }

  #checkDraft(key: string, record?: DraftRecord<TypeDraftPayload>): void {
    if (this.#draftHeads.get(key) !== record?.contentDigest) {
      throw new FrontendServiceError('CONFLICT', {
        phase: 'type-editor', path: 'typeDraft',
        message: '另一窗口已修改或处理此草稿。请先复制当前修改，再重新打开类型编辑器核对。',
      })
    }
  }

  /** Unsaved new types have no catalog entry yet. Discover them from the recovery store. */
  listDrafts() {
    const { workspaceId } = this.#bus.activeWorkspace
    const records = this.#drafts.listRecoverableDrafts({ workspaceId, moduleId: 'union.sharedTypeEditor' })
    for (const key of this.#draftHeads.keys()) {
      const [workspace, endpoint] = JSON.parse(key)
      if (workspace === workspaceId && endpoint === this.#endpoint) this.#draftHeads.delete(key)
    }
    return records.flatMap(record => {
      const draft = record.payload as TypeDraftPayload
      if (record.kind !== 'type-schema' || !draft?.typeId ||
          record.docKey !== typeDraftScope(workspaceId, this.#endpoint, draft.typeId).docKey) return []
      const key = this.#scopeKey(workspaceId, this.#endpoint, draft.typeId)
      this.#versions.set(key, Math.max(this.#versions.get(key) ?? 0, draft.version))
      this.#draftHeads.set(key, record.contentDigest)
      return [{ ...draft, draftVersion: record.draftVersion, ...this.#busy.get(key) }]
    })
  }

  stageDraft(input: TypeSubmission & { readonly typeId: string }): DraftRecord<TypeDraftPayload> {
    if (!input.typeId || input.entry?.id !== input.typeId || !Array.isArray(input.entry.slots)) {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'type-editor',
        path: 'stageDraft',
        message: '类型草稿结构无效',
      })
    }
    if (!Number.isSafeInteger(input.version) || input.version < 1) {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'type-editor',
        path: 'stageDraft.version',
        message: '草稿版本号必须为正整数',
      })
    }
    const ws = this.#bus.activeWorkspace
    const versionKey = this.#scopeKey(ws.workspaceId, this.#endpoint, input.typeId)
    const scope = typeDraftScope(ws.workspaceId, this.#endpoint, input.typeId)
    const existing = this.#drafts.readDraft<TypeDraftPayload>(scope)
    const prevVersion = Math.max(this.#versions.get(versionKey) ?? 0, existing?.payload.version ?? 0)
    if (input.version < prevVersion) {
      throw new FrontendServiceError('STALE_VERSION', {
        phase: 'type-editor',
        path: 'stageDraft.version',
        message: '拒绝写入低版本过期草稿',
      })
    }

    this.#checkDraft(versionKey, existing)
    if (existing && existing.payload.version === input.version) {
      if (isDeepStrictEqual(existing.payload.entry, JSON.parse(JSON.stringify(input.entry)))) return existing
      throw new FrontendServiceError('CONFLICT', {
        phase: 'type-editor',
        path: 'stageDraft.version',
        message: '相同草稿版本存在不一致内容',
      })
    }

    const revision = existing?.payload.revision ?? input.revision ?? this.#baseRevision(input.typeId)
    const payload: TypeDraftPayload = {
      typeId: input.typeId,
      entry: input.entry,
      version: input.version,
      revision,
      pendingVersion: existing?.payload.pendingVersion,
    }
    const saved = this.#drafts.withDraftMutation(scope, () => {
      this.#checkDraft(versionKey, this.#drafts.readDraft<TypeDraftPayload>(scope))
      return this.#drafts.saveDraft(scope, payload, { baseRevision: revision })
    })
    this.#versions.set(versionKey, input.version)
    this.#draftHeads.set(versionKey, saved.contentDigest)

    this.#emit({
      type: 'draft-saved',
      typeId: input.typeId,
      workspaceId: ws.workspaceId,
      endpoint: this.#endpoint,
      providerMode: this.#catalog?.providerMode ?? 'shared-gateway',
      draft: payload,
    })
    return saved
  }

  /** A webview may have been destroyed while the extension host stayed alive. */
  generations(): Record<string, number> {
    const versions: Record<string, number> = Object.create(null)
    for (const [key, version] of this.#versions) {
      const [workspace, endpoint, typeId] = JSON.parse(key) as [string, string, string]
      if (workspace === this.#bus.activeWorkspace.workspaceId && endpoint === this.#endpoint) versions[typeId] = version
    }
    return versions
  }

  getDraft(typeId: string): DraftRecord<TypeDraftPayload> | undefined {
    const ws = this.#bus.activeWorkspace
    return this.#drafts.readDraft<TypeDraftPayload>(typeDraftScope(ws.workspaceId, this.#endpoint, typeId))
  }

  discardDraft(typeId: string): boolean {
    const ws = this.#bus.activeWorkspace
    const busyKey = this.#scopeKey(ws.workspaceId, this.#endpoint, typeId)
    if (this.#busy.has(busyKey)) {
      throw new FrontendServiceError('CONFLICT', {
        phase: 'type-editor',
        path: 'discardDraft',
        message: '类型正在保存中，禁止丢弃草稿',
      })
    }
    const scope = typeDraftScope(ws.workspaceId, this.#endpoint, typeId)
    const removed = this.#drafts.withDraftMutation(scope, () => {
      this.#checkDraft(busyKey, this.getDraft(typeId))
      return this.#drafts.discardDraft(scope)
    })
    if (removed) {
      this.#draftHeads.delete(busyKey)
      this.#emit({
        type: 'draft-discarded',
        typeId,
        workspaceId: ws.workspaceId,
        endpoint: this.#endpoint,
        providerMode: this.#catalog?.providerMode ?? 'shared-gateway',
      })
    }
    return removed
  }

  async saveType(input: {
    readonly compile?: CompileDraft
    readonly submission?: TypeSubmission
    readonly typeId: string
    readonly panelId?: string
    readonly retry?: boolean
    readonly preferFallback?: boolean
  }): Promise<SharedTypeSaveReceipt> {
    if (!this.#catalog) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'type-editor',
        path: 'saveType',
        message: '类型目录尚未加载',
      })
    }
    const ws = this.#bus.activeWorkspace
    if (this.#catalog.workspaceId !== ws.workspaceId || this.#catalog.endpoint !== this.#endpoint) {
      throw new FrontendServiceError('STALE_WORKSPACE', {
        phase: 'type-editor',
        path: 'saveType.workspace',
        message: '工作区或网关已切换，请先刷新类型目录后再保存',
      })
    }
    // Reject background saves after focus moved to a different type or panel.
    if (this.#activeTypeId && input.typeId !== this.#activeTypeId) {
      throw new FrontendServiceError('STALE_FOCUS', {
        phase: 'type-editor',
        path: 'saveType.typeId',
        message: '活动类型已切换，拒绝提交后台过期保存请求',
      })
    }
    if (input.panelId && this.#activePanelId && input.panelId !== this.#activePanelId) {
      throw new FrontendServiceError('STALE_FOCUS', {
        phase: 'type-editor',
        path: 'saveType.panelId',
        message: '面板焦点已转移，拒绝提交旧面板保存请求',
      })
    }
    const busyKey = this.#scopeKey(ws.workspaceId, this.#endpoint, input.typeId)
    if (this.#busy.has(busyKey)) {
      throw new FrontendServiceError('CONFLICT', {
        phase: 'type-editor',
        path: 'saveType.busy',
        message: '当前类型已有进行中的保存请求',
      })
    }

    const scope = typeDraftScope(ws.workspaceId, this.#endpoint, input.typeId)
    const retry = input.retry === true
    if (input.submission && !retry) this.stageDraft({ ...input.submission, typeId: input.typeId })
    // Use the serialized snapshot for both compile and commit. Optional undefined
    // properties are omitted on disk and must not count as a concurrent edit.
    const draftRecord = this.#drafts.readDraft<TypeDraftPayload>(scope)
    this.#checkDraft(busyKey, draftRecord)
    if (!retry && !draftRecord) {
      throw new FrontendServiceError('NOT_FOUND', {
        phase: 'type-editor',
        path: 'saveType.draft',
        message: '没有待保存的类型草稿',
      })
    }

    const baseRevision = this.#baseRevision(input.typeId)
    if (draftRecord && draftRecord.payload.revision !== baseRevision) {
      const remote = this.#catalog.types.find(t => t.id === input.typeId)
      this.#emit({
        type: 'conflict',
        typeId: input.typeId,
        workspaceId: ws.workspaceId,
        endpoint: this.#endpoint,
        providerMode: this.#catalog.providerMode,
        revision: baseRevision,
        remote,
        message: '类型已由其他客户端更新，本地草稿已保留以便核对',
      })
      throw new FrontendServiceError('CONFLICT', {
        phase: 'type-editor',
        path: 'saveType.revision',
        message: '类型修订已过期，本地草稿已保留',
      })
    }

    const requestId = randomUUID()
    const generation = retry
      ? (draftRecord?.payload.pendingVersion ?? draftRecord?.payload.version ?? 0)
      : draftRecord!.payload.version
    const capturedEndpoint = this.#endpoint
    const capturedWorkspaceId = ws.workspaceId
    const capturedDraftVersion = draftRecord?.draftVersion

    this.#busy.set(busyKey, { saving: generation, retrying: retry })
    this.#drafts.beginSave(scope)
    ++this.#sequence

    const provider = input.preferFallback && this.#fallbackBackend
      ? this.#fallbackBackend
      : this.#backend

    try {
      let compileMessage: string | undefined
      if (input.compile && !retry && draftRecord) {
        const snapshot = this.#catalog
        compileMessage = await input.compile(snapshot, draftRecord.payload, dirname(this.#drafts.storageRoot))
        const recent = await provider.getCatalog(capturedWorkspaceId, capturedEndpoint)
        const draft = this.#drafts.readDraft<TypeDraftPayload>(scope)
        // A compile may take several seconds. Commit only the checked revision, never a newer draft.
        if (ws.epoch !== this.#bus.activeWorkspace.epoch || this.#endpoint !== capturedEndpoint ||
            capturedWorkspaceId !== recent.workspaceId || capturedEndpoint !== recent.endpoint ||
            this.#catalog !== snapshot || (this.#activeTypeId && this.#activeTypeId !== input.typeId) ||
            (input.panelId && input.panelId !== this.#activePanelId) ||
            draft?.draftVersion !== capturedDraftVersion || !isDeepStrictEqual(draft?.payload, draftRecord.payload) ||
            !isDeepStrictEqual({ ...recent.revisions }, { ...snapshot.revisions }) ||
            !isDeepStrictEqual(recent.pending, snapshot.pending) ||
            !isDeepStrictEqual({ ...recent.diagnostics }, { ...snapshot.diagnostics })) {
          throw new FrontendServiceError('CONFLICT', {
            phase: 'type-editor', path: 'saveType.compile',
            message: '编译期间工作区、目录或草稿有变化，未提交。请刷新后重新编译。',
          })
        }
      }
      const receipt = await provider.saveType({
        workspaceId: capturedWorkspaceId,
        endpoint: capturedEndpoint,
        typeId: input.typeId,
        requestId,
        generation,
        revision: baseRevision,
        ...(!retry && draftRecord ? { type: draftRecord.payload.entry } : {}),
        ...(retry ? { retry: true } : {}),
      })

      if (
        receipt.workspaceId !== this.#bus.activeWorkspace.workspaceId ||
        receipt.endpoint !== this.#endpoint ||
        receipt.typeId !== input.typeId ||
        receipt.requestId !== requestId ||
        receipt.generation !== generation ||
        receipt.catalog.workspaceId !== capturedWorkspaceId ||
        receipt.catalog.endpoint !== capturedEndpoint
      ) {
        throw new FrontendServiceError('SAVE_FAILED', {
          phase: 'type-editor',
          path: 'saveType.receipt',
          message: '保存回执与请求上下文不匹配，本地草稿已保留',
        })
      }

      const remoteType = receipt.catalog.types.find(t => t.id === input.typeId)
      if (receipt.status !== 'conflict' && (!remoteType ||
          receipt.catalog.revisions[input.typeId] !== receipt.revision ||
          (!retry && !isDeepStrictEqual(remoteType, draftRecord?.payload.entry)))) {
        throw new FrontendServiceError('SAVE_FAILED', {
          phase: 'type-editor',
          path: 'saveType.roundtrip',
          message: '保存回执中的类型定义或修订与提交不一致，本地草稿已保留',
        })
      }

      this.#catalog = receipt.catalog

      if (receipt.status === 'conflict') {
        this.#drafts.endSave(scope)
        this.#emit({
          type: 'conflict',
          typeId: input.typeId,
          workspaceId: capturedWorkspaceId,
          endpoint: capturedEndpoint,
          providerMode: receipt.catalog.providerMode,
          revision: receipt.revision,
          remote: remoteType,
          message: receipt.message ?? '并发保存冲突，本地草稿已保留',
        })
        return receipt
      }

      this.#drafts.endSave(scope)
      this.#drafts.withDraftMutation(scope, () => {
        const latest = this.#drafts.readDraft<TypeDraftPayload>(scope)
        if (!latest || latest.contentDigest !== this.#draftHeads.get(busyKey)) return
        if (receipt.status === 'saved' && latest.payload.version === generation &&
            latest.draftVersion === capturedDraftVersion) {
          if (this.#drafts.confirmSaved(scope, capturedDraftVersion)) this.#draftHeads.delete(busyKey)
        } else if (latest.payload.revision === baseRevision) {
          // Only advance the base of our own newer edits, preserving their content.
          const updated = this.#drafts.saveDraft(scope, {
            ...latest.payload, revision: receipt.revision,
            pendingVersion: receipt.status === 'pending' ? generation : undefined,
          }, { baseRevision: receipt.revision })
          this.#draftHeads.set(busyKey, updated.contentDigest)
        }
      })
      if (receipt.status === 'saved') {
        this.#emit({
          type: 'saved',
          typeId: input.typeId,
          workspaceId: capturedWorkspaceId,
          endpoint: capturedEndpoint,
          providerMode: receipt.catalog.providerMode,
          revision: receipt.revision,
        })
      } else if (receipt.status === 'pending' && draftRecord) {
        this.#emit({
          type: 'pending',
          typeId: input.typeId,
          workspaceId: capturedWorkspaceId,
          endpoint: capturedEndpoint,
          providerMode: receipt.catalog.providerMode,
          revision: receipt.revision,
          message: receipt.message ?? '语义已保存，文件待修复',
        })
      }

      this.#emit({
        type: 'catalog-updated',
        catalog: receipt.catalog,
        typeId: input.typeId,
        workspaceId: capturedWorkspaceId,
        endpoint: capturedEndpoint,
        providerMode: receipt.catalog.providerMode,
        revision: receipt.revision,
      })

      return compileMessage && receipt.status === 'saved' ? { ...receipt, compileMessage } : receipt
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.#drafts.endSave(scope)
      try {
        this.#drafts.withDraftMutation(scope, () => {
          const latest = this.#drafts.readDraft<TypeDraftPayload>(scope)
          if (latest && latest.contentDigest === draftRecord?.contentDigest) this.#drafts.recordSaveFailure(scope, msg)
        })
      } catch { /* Do not mask the original failure or overwrite another writer. */ }
      this.#emit({
        type: 'save-failed',
        typeId: input.typeId,
        workspaceId: capturedWorkspaceId,
        endpoint: capturedEndpoint,
        providerMode: this.#catalog?.providerMode ?? 'local-fallback',
        message: msg,
      })
      throw error
    } finally {
      this.#busy.delete(busyKey)
      ++this.#sequence
    }
  }
}

export interface PreviewRenderPayload {
  readonly docKey: string
  readonly docVersion: number
  readonly html: string
  readonly summary?: string
}

export class SharedDocumentPreviewService {
  readonly #bus: WorkspaceDocumentBus
  readonly #fence: WebviewOperationFence
  readonly #drafts: DraftRecoveryService
  readonly #previews = new Map<string, PreviewRenderPayload>()

  constructor(deps: {
    readonly bus: WorkspaceDocumentBus
    readonly fence: WebviewOperationFence
    readonly drafts: DraftRecoveryService
  }) {
    this.#bus = deps.bus
    this.#fence = deps.fence
    this.#drafts = deps.drafts
  }

  getPreview(docKey: string): PreviewRenderPayload | undefined {
    return this.#previews.get(docKey)
  }

  stageDocumentDraft(options: {
    readonly moduleId: string
    readonly docKey: string
    readonly content: string
  }): { readonly docVersion: number; readonly draftVersion: number } {
    const updated = this.#bus.updateDocument(options.docKey, {
      content: options.content,
      dirty: true,
    })
    const draft = this.#drafts.saveDraft(
      {
        workspaceId: updated.workspaceId,
        docKey: updated.docKey,
        moduleId: options.moduleId,
        kind: 'document',
      },
      { content: options.content, uri: updated.uri },
      { baseDocVersion: updated.version, baseRevision: updated.revision },
    )
    return {
      docVersion: updated.version,
      draftVersion: draft.draftVersion,
    }
  }

  async saveDocument(options: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly persist: (doc: { readonly docKey: string; readonly content: string; readonly version: number; readonly revision: string }) => Promise<{ readonly revision: string }>
  }): Promise<{ readonly ok: boolean; readonly revision?: string; readonly error?: string; readonly draftPreserved: boolean }> {
    const doc = this.#bus.getDocument(options.docKey)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId: options.moduleId,
        phase: 'document',
        path: 'saveDocument',
        message: '目标文档不存在',
      })
    }

    const scope: DraftScope = {
      workspaceId: doc.workspaceId,
      docKey: doc.docKey,
      moduleId: options.moduleId,
      kind: 'document',
    }
    const draftBefore = this.#drafts.readDraft(scope)
    const savedVersion = doc.version
    const savedDraftVersion = draftBefore?.draftVersion
    const token = this.#fence.issueToken({
      moduleId: options.moduleId,
      docKey: doc.docKey,
      panelId: options.panelId,
    })

    this.#drafts.beginSave(scope)
    try {
      const persisted = await options.persist({
        docKey: doc.docKey,
        content: doc.content,
        version: savedVersion,
        revision: doc.revision,
      })
      const check = this.#fence.validateToken(token, {
        requireActiveDocument: false,
        requireActivePanel: false,
      })
      // A newer local edit (STALE_VERSION) during an in-flight save means the older
      // persist succeeded on remote while the newer local edit must remain dirty & drafted.
      if (!check.accepted && check.reason !== 'STALE_VERSION') {
        this.#drafts.endSave(scope)
        return {
          ok: false,
          error: check.message,
          draftPreserved: Boolean(this.#drafts.readDraft(scope)),
        }
      }
      this.#bus.markDocumentSaved(doc.docKey, savedVersion, persisted.revision)
      if (savedDraftVersion !== undefined) {
        this.#drafts.confirmSaved(scope, savedDraftVersion)
      } else {
        this.#drafts.endSave(scope)
      }
      return {
        ok: true,
        revision: persisted.revision,
        draftPreserved: Boolean(this.#drafts.readDraft(scope)),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.#bus.markDocumentSaveFailed(doc.docKey, msg)
      this.#drafts.recordSaveFailure(scope, msg)
      return {
        ok: false,
        error: msg,
        draftPreserved: Boolean(this.#drafts.readDraft(scope)),
      }
    }
  }

  async requestPreview(options: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly requireSameFocus?: boolean
    readonly requireActiveDocument?: boolean
    readonly render: (signal: AbortSignal, docSnapshot: {
      readonly docKey: string
      readonly uri: string
      readonly content: string
      readonly version: number
    }) => Promise<{ readonly html: string; readonly summary?: string }>
  }): Promise<
    | { readonly ok: true; readonly preview: PreviewRenderPayload; readonly requestId: string }
    | { readonly ok: false; readonly stale: boolean; readonly reason: string; readonly message: string; readonly requestId: string }
  > {
    const doc = this.#bus.getDocument(options.docKey)
    if (!doc) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId: options.moduleId,
        phase: 'document',
        path: 'requestPreview',
        message: '预览目标文档不存在',
      })
    }

    const token: FenceToken = this.#fence.issueToken({
      moduleId: options.moduleId,
      docKey: doc.docKey,
      panelId: options.panelId,
    })

    const result = await this.#fence.guardAsync(
      token,
      signal => options.render(signal, {
        docKey: doc.docKey,
        uri: doc.uri,
        content: doc.content,
        version: doc.version,
      }),
      rendered => {
        const payload: PreviewRenderPayload = Object.freeze({
          docKey: doc.docKey,
          docVersion: doc.version,
          html: rendered.html,
          ...(rendered.summary !== undefined ? { summary: rendered.summary } : {}),
        })
        this.#previews.set(doc.docKey, payload)
        return payload
      },
      {
        requireActiveDocument: options.requireActiveDocument ?? true,
        requireSameFocus: options.requireSameFocus ?? false,
        requireVisiblePanel: Boolean(options.panelId),
      },
    )

    if (result.ok) {
      return { ok: true, preview: result.value, requestId: result.requestId }
    }
    return {
      ok: false,
      stale: result.stale,
      reason: result.reason,
      message: result.message,
      requestId: result.requestId,
    }
  }
}
