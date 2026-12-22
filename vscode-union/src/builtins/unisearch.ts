import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  assertNoDirectNetworkBypass,
  ControlledSearchError,
  escapeHtml,
  normalizeOmniboxInput,
  queryOfflineIndex,
  validateSafeSearchUrl,
  type OfflineSearchHit,
  type OfflineSearchIndexItem,
} from '../../../vscode-unisearch/src/searchHelpers'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unisearch'
export const canonicalId = 'union.unisearch'

const STATE_URI = 'union-state:///unisearch/store.json'
const STATE_MODULE_SCOPE = 'union.unisearch:state'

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
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
}

interface SelectionFacade {
  emitSelection(input: {
    readonly kind: 'custom' | 'text'
    readonly itemIds?: readonly string[]
    readonly primaryId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }): unknown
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

interface SessionBridgeFacade {
  openSession(input: {
    readonly moduleId: string
    readonly workspaceId: string
    readonly grants?: Readonly<Record<string, readonly ('read' | 'write' | 'network' | 'execute')[]>> | readonly string[]
  }): {
    readonly sessionId: string
    readonly generation: number
    readonly status: string
    readonly mode: string
    readonly endpoints: { readonly businessRpc: string | null }
  }
  getSnapshot(moduleId: string, workspaceId: string): {
    readonly sessionId: string
    readonly generation: number
    readonly status: string
    readonly mode: string
  } | undefined
  revokeModuleSession(moduleId: string, workspaceId: string, userId?: string, reason?: string): boolean
}

export interface FlowEngineSearchHitInput {
  readonly id?: string
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly authors?: readonly string[]
  readonly tags?: readonly string[]
}

export type FlowEngineSearchTransport = (params: {
  readonly query: string
  readonly limit: number
  readonly workspaceId: string
  readonly sessionId: string
  readonly generation: number
  readonly provider?: string
}) => Promise<{
  readonly provider: string
  readonly hits: readonly FlowEngineSearchHitInput[]
}>

export interface UniSearchAuditEvent {
  readonly id: string
  readonly kind: 'offline-query' | 'flowengine-web-query' | 'capture' | 'config'
  readonly query: string
  readonly resultCount: number
  readonly status: 'ok' | 'denied' | 'error'
  readonly reasonCode?: string
  readonly ts: number
}

export interface UniSearchTab {
  readonly id: string
  readonly title: string
  readonly kind: 'offline' | 'web' | 'reader'
  readonly query?: string
  readonly url?: string
}

interface PersistedSearchState {
  index: OfflineSearchIndexItem[]
  tabs: UniSearchTab[]
  activeTabId: string | null
  events: UniSearchAuditEvent[]
  serverUrl: string
  capturedDocIds: string[]
}

export class UniSearchRuntimeError extends Error {
  readonly code: string
  readonly details?: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'UniSearchRuntimeError'
    this.code = code
    this.details = details
  }
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex')
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function sanitizeText(raw: string, maxLen = 240): string {
  const clean = String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi, '[REDACTED]')
    .replace(/\b(?:sk|pk|ghp|gho|pat|mgmt|admin)[_-][A-Za-z0-9_-]{4,}\b/gi, '[REDACTED]')
    .trim()
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean
}

function renderPanelHtml(options: {
  readonly title: string
  readonly workspaceId: string
  readonly serverUrl: string
  readonly flowOnline: boolean
  readonly webAuthorized: boolean
  readonly indexCount: number
  readonly hits?: readonly OfflineSearchHit[]
  readonly events?: readonly UniSearchAuditEvent[]
  readonly tabs?: readonly UniSearchTab[]
  readonly notice?: string
  readonly errorCode?: string
}): string {
  const statusBanner = options.notice
    ? `<div role="alert" style="padding:8px 12px;border:1px solid #d97706;border-radius:6px;margin-bottom:12px;">
        <strong>${escapeHtml(options.errorCode || 'NOTICE')}</strong>: ${escapeHtml(options.notice)}
      </div>`
    : ''

  const hitRows = (options.hits ?? [])
    .map(
      (h) =>
        `<li><strong>${escapeHtml(h.title)}</strong> [${escapeHtml(h.origin)}] p.${h.page} — ${escapeHtml(h.snippet)}</li>`,
    )
    .join('')

  const eventRows = (options.events ?? [])
    .slice(0, 10)
    .map(
      (e) =>
        `<li><code>${escapeHtml(e.kind)}</code> (${escapeHtml(e.status)}${e.reasonCode ? `:${escapeHtml(e.reasonCode)}` : ''}) — ${escapeHtml(e.query)} (${e.resultCount})</li>`,
    )
    .join('')

  const tabRows = (options.tabs ?? [])
    .map((t) => `<li>${escapeHtml(t.title)} (${escapeHtml(t.kind)})</li>`)
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${escapeHtml(options.title)}</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h2>${escapeHtml(options.title)}</h2>
  <p>Workspace: <code>${escapeHtml(options.workspaceId)}</code> | Gateway: <code>${escapeHtml(options.serverUrl)}</code> | FlowEngine: <strong>${options.flowOnline ? 'online' : 'offline'}</strong> | WebAuth: <strong>${options.webAuthorized ? 'authorized' : 'revoked'}</strong> | Offline Index: <strong>${options.indexCount}</strong></p>
  ${statusBanner}
  ${hitRows ? `<h3>检索结果</h3><ul>${hitRows}</ul>` : ''}
  ${tabRows ? `<h3>标签页</h3><ul>${tabRows}</ul>` : ''}
  ${eventRows ? `<h3>受控检索审计</h3><ul>${eventRows}</ul>` : ''}
</body>
</html>`
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const selection = api.hostService<SelectionFacade>('union.selection')
  const documents = api.hostService<DocumentsFacade>('union.documents')
  const vscodeApi = getVscodeApi()

  let sessionBridge: SessionBridgeFacade | null = null
  try {
    sessionBridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
  } catch {
    sessionBridge = null
  }

  let flowTransport: FlowEngineSearchTransport | null = null
  let flowEngineOnline = false
  let webSearchAuthorized = Boolean(sessionBridge)
  let sessionGeneration = 1
  let sessionRevoked = false

  const workspaceStores = new Map<string, PersistedSearchState>()
  const openPanels = new Set<VscodeWebviewPanelLike>()
  let sidebarView: VscodeWebviewViewLike | null = null
  let bottomTabsView: VscodeWebviewViewLike | null = null
  let lastQueryError: { code: string; message: string } | null = null
  let lastHits: readonly OfflineSearchHit[] = []

  const getWorkspaceId = (): string => bus.getActiveWorkspace()?.workspaceId || 'empty-window'

  const ensureSession = (wsId: string): { sessionId: string; generation: number; ok: boolean; status: string } => {
    if (!sessionBridge) {
      return { sessionId: 'no-bridge', generation: sessionGeneration, ok: false, status: 'unauthorized' }
    }
    if (sessionRevoked) {
      return { sessionId: 'revoked', generation: sessionGeneration, ok: false, status: 'revoked' }
    }
    const snap = sessionBridge.openSession({
      moduleId,
      workspaceId: wsId,
      grants: webSearchAuthorized
        ? { 'search.query': ['read', 'network'], 'search.fetch': ['read', 'network'] }
        : {},
    })
    return {
      sessionId: snap.sessionId,
      generation: snap.generation,
      ok: snap.status === 'active' || snap.status === 'degraded' || snap.status === 'idle',
      status: snap.status,
    }
  }

  const readStore = (wsId = getWorkspaceId()): PersistedSearchState => {
    const cached = workspaceStores.get(wsId)
    if (cached) return cached

    const doc = documents.openDocument({ uri: STATE_URI, activate: false })
    const recovered = documents.recoverDraft<{ content?: string }>({
      workspaceId: doc.workspaceId,
      docKey: doc.docKey,
      moduleId: STATE_MODULE_SCOPE,
    })

    let parsed: Partial<PersistedSearchState> = {}
    if (typeof recovered?.payload?.content === 'string') {
      try {
        parsed = JSON.parse(recovered.payload.content) as Partial<PersistedSearchState>
      } catch {
        parsed = {}
      }
    }

    const initialized: PersistedSearchState = {
      index: Array.isArray(parsed.index) ? parsed.index : [],
      tabs: Array.isArray(parsed.tabs) ? parsed.tabs : [],
      activeTabId: typeof parsed.activeTabId === 'string' ? parsed.activeTabId : null,
      events: Array.isArray(parsed.events) ? parsed.events : [],
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : 'auto',
      capturedDocIds: Array.isArray(parsed.capturedDocIds) ? parsed.capturedDocIds : [],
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

  const recordAudit = (
    wsId: string,
    event: Omit<UniSearchAuditEvent, 'id' | 'ts'>,
  ): void => {
    const state = readStore(wsId)
    const entry: UniSearchAuditEvent = {
      id: `sevt_${sha256Hex(`${Date.now()}:${state.events.length}:${event.query}`).slice(0, 12)}`,
      kind: event.kind,
      query: sanitizeText(event.query, 200),
      resultCount: event.resultCount,
      status: event.status,
      ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
      ts: Date.now(),
    }
    state.events = [entry, ...state.events].slice(0, 100)
    persistStore(wsId)
  }

  const indexSnapshot = (input: {
    readonly id?: string
    readonly docId: string
    readonly title: string
    readonly snippet: string
    readonly authors?: readonly string[]
    readonly page?: number
    readonly anchor?: string
    readonly sourcePath?: string
    readonly sourceUrl?: string
    readonly tags?: readonly string[]
    readonly origin?: 'offline-index' | 'flowengine-web'
  }): OfflineSearchIndexItem => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const page = typeof input.page === 'number' && input.page >= 1 ? Math.floor(input.page) : 1
    const snippet = sanitizeText(input.snippet, 2000)
    const anchor = input.anchor?.trim() || `p=${page};char=0-${snippet.length}`
    const digest = sha256Hex(
      JSON.stringify({ docId: input.docId, page, anchor, snippet }),
    )
    const item: OfflineSearchIndexItem = {
      id: input.id?.trim() || `idx:${input.docId}:p${page}`,
      origin: input.origin ?? 'offline-index',
      docId: input.docId.trim(),
      title: sanitizeText(input.title, 200),
      authors: input.authors ? [...input.authors] : ['Synthetic Author'],
      page,
      anchor,
      snippet,
      ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
      ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      digest,
      tags: input.tags ? [...input.tags] : [],
      indexedAt: Date.now(),
    }
    const existingIdx = state.index.findIndex((x) => x.id === item.id)
    if (existingIdx >= 0) {
      state.index[existingIdx] = item
    } else {
      state.index.unshift(item)
    }
    persistStore(wsId)
    return item
  }

  const searchOffline = (
    rawQuery: string,
    opts: { readonly limit?: number; readonly origin?: 'offline-index' | 'flowengine-web' } = {},
  ): readonly OfflineSearchHit[] => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const hits = queryOfflineIndex(state.index, rawQuery, opts)
    lastHits = hits
    lastQueryError = null
    recordAudit(wsId, {
      kind: 'offline-query',
      query: rawQuery,
      resultCount: hits.length,
      status: 'ok',
    })
    return hits
  }

  const searchWebControlled = async (
    request: Record<string, unknown>,
  ): Promise<{ readonly provider: string; readonly hits: readonly OfflineSearchHit[] }> => {
    const wsId = getWorkspaceId()
    const rawQuery = typeof request?.query === 'string' ? request.query : ''
    try {
      assertNoDirectNetworkBypass(request)
    } catch (err) {
      const code = err instanceof ControlledSearchError ? err.code : 'DIRECT_NETWORK_BYPASS_FORBIDDEN'
      const msg = err instanceof Error ? err.message : String(err)
      lastQueryError = { code, message: msg }
      recordAudit(wsId, {
        kind: 'flowengine-web-query',
        query: rawQuery,
        resultCount: 0,
        status: 'denied',
        reasonCode: code,
      })
      throw new UniSearchRuntimeError(code, msg)
    }

    const query = rawQuery.trim()
    if (!query) {
      throw new UniSearchRuntimeError('INVALID_INPUT', '联网检索必须提供非空检索词')
    }

    const limit = typeof request.limit === 'number' ? request.limit : 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new UniSearchRuntimeError('INVALID_INPUT', 'limit 必须为 1..100 之间的整数')
    }

    if (sessionRevoked) {
      const msg = '业务会话已撤权或失效，拒绝执行联网检索（禁止本地直连旁路）'
      lastQueryError = { code: 'SESSION_INVALIDATED', message: msg }
      recordAudit(wsId, {
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'SESSION_INVALIDATED',
      })
      throw new UniSearchRuntimeError('SESSION_INVALIDATED', msg)
    }

    const sess = ensureSession(wsId)
    if (!webSearchAuthorized || !sess.ok) {
      const msg = '缺少 network 权限或有效业务会话授权，拒绝联网检索（离线本地索引仍可用）'
      lastQueryError = { code: 'UNAUTHORIZED', message: msg }
      recordAudit(wsId, {
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'UNAUTHORIZED',
      })
      throw new UniSearchRuntimeError('UNAUTHORIZED', msg)
    }

    if (!flowEngineOnline || !flowTransport) {
      const msg = 'UniFlowEngine 当前离线或未就绪，已阻断联网检索（严禁绕过执行端直接外连）'
      lastQueryError = { code: 'FLOW_ENGINE_OFFLINE', message: msg }
      recordAudit(wsId, {
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'error',
        reasonCode: 'FLOW_ENGINE_OFFLINE',
      })
      throw new UniSearchRuntimeError('FLOW_ENGINE_OFFLINE', msg)
    }

    const capturedGen = sessionGeneration
    const capturedWs = wsId
    const res = await flowTransport({
      query,
      limit,
      workspaceId: capturedWs,
      sessionId: sess.sessionId,
      generation: sess.generation,
      provider: typeof request.provider === 'string' ? request.provider : undefined,
    })

    if (getWorkspaceId() !== capturedWs) {
      const msg = '联网检索期间已切换工作区，已丢弃过时结果'
      lastQueryError = { code: 'STALE_WORKSPACE', message: msg }
      throw new UniSearchRuntimeError('STALE_WORKSPACE', msg)
    }
    if (sessionRevoked || !webSearchAuthorized || sessionGeneration !== capturedGen) {
      const msg = '联网检索期间权限已撤销或会话变更，已丢弃结果'
      lastQueryError = { code: 'SESSION_INVALIDATED', message: msg }
      throw new UniSearchRuntimeError('SESSION_INVALIDATED', msg)
    }

    const hits: OfflineSearchHit[] = res.hits.slice(0, limit).map((raw, idx) => {
      const safeUrl = validateSafeSearchUrl(raw.url)
      const docId = `web-${sha256Hex(safeUrl).slice(0, 16)}`
      const snippet = sanitizeText(raw.snippet || '', 2000)
      const anchor = `p=1;char=0-${snippet.length}`
      const digest = sha256Hex(JSON.stringify({ docId, page: 1, anchor, snippet }))
      return {
        id: raw.id?.trim() || `webhit:${docId}:${idx}`,
        origin: 'flowengine-web',
        docId,
        title: sanitizeText(raw.title || safeUrl, 200),
        authors: raw.authors ? raw.authors.map((a) => sanitizeText(a, 80)) : ['FlowEngine Web'],
        page: 1,
        anchor,
        snippet,
        sourceUrl: safeUrl,
        digest,
        tags: raw.tags ? raw.tags.map((t) => sanitizeText(t, 40)) : ['web'],
        score: 10 - idx * 0.01,
      }
    })

    lastHits = hits
    lastQueryError = null
    recordAudit(wsId, {
      kind: 'flowengine-web-query',
      query,
      resultCount: hits.length,
      status: 'ok',
    })
    return {
      provider: res.provider,
      hits: Object.freeze(hits),
    }
  }

  const captureHit = (hit: OfflineSearchHit, virtualPath?: string): {
    readonly indexItem: OfflineSearchIndexItem
    readonly deduplicated: boolean
  } => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const already = state.capturedDocIds.includes(hit.docId)
    const existingItem = state.index.find((x) => x.docId === hit.docId && x.origin === 'offline-index')
    if (already && existingItem) {
      return { indexItem: existingItem, deduplicated: true }
    }
    const indexItem = indexSnapshot({
      id: `idx:${hit.docId}:p${hit.page}`,
      docId: hit.docId,
      title: hit.title,
      snippet: hit.snippet,
      authors: hit.authors,
      page: hit.page,
      anchor: hit.anchor,
      sourcePath: virtualPath ?? hit.sourcePath ?? `papers/captured/${hit.docId}.pdf`,
      sourceUrl: hit.sourceUrl,
      tags: hit.tags,
      origin: 'offline-index',
    })
    if (!already) {
      state.capturedDocIds.push(hit.docId)
    }
    persistStore(wsId)
    recordAudit(wsId, {
      kind: 'capture',
      query: hit.docId,
      resultCount: 1,
      status: 'ok',
    })
    selection.emitSelection({
      kind: 'custom',
      itemIds: [hit.docId],
      primaryId: indexItem.id,
      metadata: {
        moduleId,
        docId: hit.docId,
        title: hit.title,
        sourcePath: indexItem.sourcePath,
        digest: indexItem.digest,
      },
    })
    return { indexItem, deduplicated: false }
  }

  const renderViews = (): void => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const html = renderPanelHtml({
      title: 'UniSearch · 受控研究检索',
      workspaceId: wsId,
      serverUrl: state.serverUrl,
      flowOnline: flowEngineOnline,
      webAuthorized: webSearchAuthorized && !sessionRevoked,
      indexCount: state.index.length,
      hits: lastHits,
      events: state.events,
      tabs: state.tabs,
      notice: lastQueryError?.message,
      errorCode: lastQueryError?.code,
    })
    if (sidebarView) {
      sidebarView.webview.options = { enableScripts: false }
      sidebarView.webview.html = html
    }
    if (bottomTabsView) {
      bottomTabsView.webview.options = { enableScripts: false }
      bottomTabsView.webview.html = renderPanelHtml({
        title: 'UniSearch · 标签页管理',
        workspaceId: wsId,
        serverUrl: state.serverUrl,
        flowOnline: flowEngineOnline,
        webAuthorized: webSearchAuthorized && !sessionRevoked,
        indexCount: state.index.length,
        tabs: state.tabs,
      })
    }
    for (const p of openPanels) {
      p.webview.html = html
    }
  }

  const wsSub = bus.subscribeWorkspace(api.id, () => {
    lastHits = []
    lastQueryError = null
    renderViews()
  })

  api.onDispose(() => {
    wsSub.dispose()
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore already disposed panels
      }
    }
    openPanels.clear()
    sidebarView = null
    bottomTabsView = null
    if (sessionBridge) {
      sessionBridge.revokeModuleSession(moduleId, getWorkspaceId(), 'local-user', 'module-disposed')
    }
  })

  // ---------- Views ----------
  api.registerContribution('view', 'unisearch.sidebar', (rawView: unknown) => {
    sidebarView = rawView as VscodeWebviewViewLike
    renderViews()
    return { ok: true, viewId: 'unisearch.sidebar', type: 'webview' }
  })

  api.registerContribution('view', 'unisearch.bottomTabs', (rawView: unknown) => {
    bottomTabsView = rawView as VscodeWebviewViewLike
    renderViews()
    return { ok: true, viewId: 'unisearch.bottomTabs', type: 'webview' }
  })

  // ---------- Language (.uswl) ----------
  api.registerContribution('language', 'unisearch-weblinks', (docUri?: unknown) => {
    const uriStr = typeof docUri === 'string' ? docUri : ''
    let importedCount = 0
    if (uriStr.startsWith('file://')) {
      const fsPath = decodeURIComponent(uriStr.slice('file://'.length))
      if (fs.existsSync(fsPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(fsPath, 'utf8')) as {
            name?: string
            links?: Array<{ url?: string; title?: string; tags?: string[] }>
          }
          for (const lk of parsed.links ?? []) {
            if (lk?.url) {
              const safeUrl = validateSafeSearchUrl(lk.url)
              const docId = `uswl-${sha256Hex(safeUrl).slice(0, 12)}`
              indexSnapshot({
                docId,
                title: lk.title || safeUrl,
                snippet: `${parsed.name || 'USWL'} link: ${safeUrl}`,
                sourceUrl: safeUrl,
                sourcePath: fsPath,
                tags: lk.tags,
              })
              importedCount++
            }
          }
        } catch {
          // ignore malformed .uswl
        }
      }
    }
    return { ok: true, moduleId, languageId: 'unisearch-weblinks', uri: uriStr || null, importedCount }
  })

  // ---------- Commands ----------
  const openPanelCommand = (viewMode: 'browser' | 'observer', viewType: string, title: string, arg?: unknown) => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      query?: string
      input?: string
      mode?: 'offline' | 'web'
    }
    const queryInput = (opts.query ?? opts.input ?? '').trim()
    let hits: readonly OfflineSearchHit[] = lastHits
    if (queryInput && opts.mode !== 'web') {
      hits = searchOffline(queryInput)
    }

    const tab: UniSearchTab = {
      id: `tab_${sha256Hex(`${viewMode}:${queryInput}:${state.tabs.length}`).slice(0, 10)}`,
      title: queryInput ? `${viewMode === 'observer' ? 'Observer' : 'Search'}: ${queryInput}` : title,
      kind: opts.mode === 'web' ? 'web' : 'offline',
      ...(queryInput ? { query: queryInput } : {}),
    }
    if (!state.tabs.some((t) => t.id === tab.id)) {
      state.tabs.push(tab)
      state.activeTabId = tab.id
      persistStore(wsId)
    }

    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType,
      title,
      html: renderPanelHtml({
        title,
        workspaceId: wsId,
        serverUrl: state.serverUrl,
        flowOnline: flowEngineOnline,
        webAuthorized: webSearchAuthorized && !sessionRevoked,
        indexCount: state.index.length,
        hits,
        events: state.events,
        tabs: state.tabs,
        notice: lastQueryError?.message,
        errorCode: lastQueryError?.code,
      }),
    })
    openPanels.add(panel)
    panel.onDidDispose(() => {
      openPanels.delete(panel)
    })

    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      view: viewMode,
      offlineIndexCount: state.index.length,
      hits,
      tabId: tab.id,
    }
  }

  api.registerContribution('command', 'unisearch.openBrowser', (arg?: unknown) =>
    openPanelCommand('browser', 'unisearch.browser', 'UniSearch 研究浏览器', arg),
  )

  api.registerContribution('command', 'unisearch.openObserver', (arg?: unknown) =>
    openPanelCommand('observer', 'unisearch.observer', 'UniSearch Agent 检索观察台', arg),
  )

  api.registerContribution('command', 'unisearch.quickSearch', async (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly query?: string
      readonly mode?: 'offline' | 'web'
      readonly limit?: number
      readonly bypassFlowEngine?: unknown
      readonly directFetch?: unknown
      readonly rawFetch?: unknown
      readonly fetchFn?: unknown
      readonly unproxied?: unknown
      readonly directNetwork?: unknown
      readonly externalUrl?: unknown
    }
    let query = typeof arg === 'string' ? arg : (opts.query ?? '')
    if (!query && vscodeApi?.window?.showInputBox) {
      query = (await vscodeApi.window.showInputBox({ prompt: '输入研究关键词或网址' })) ?? ''
    }

    const norm = normalizeOmniboxInput(query)
    if (opts.mode === 'web' || norm.mode === 'url') {
      return searchWebControlled({
        ...opts,
        query: norm.mode === 'url' ? norm.url : query,
      })
    }

    if (!query.trim()) {
      return {
        ok: true,
        moduleId,
        mode: 'offline',
        hits: searchOffline(''),
      }
    }

    const hits = searchOffline(query, { limit: opts.limit })
    renderViews()
    return {
      ok: true,
      moduleId,
      mode: 'offline',
      hits,
    }
  })

  api.registerContribution('command', 'unisearch.refresh', () => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    renderViews()
    return {
      ok: true,
      moduleId,
      workspaceId: wsId,
      indexCount: state.index.length,
      eventsCount: state.events.length,
    }
  })

  api.registerContribution('command', 'unisearch.setServerUrl', async (newUrl?: unknown) => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    let raw = typeof newUrl === 'string' ? newUrl.trim() : ''
    if (!raw && vscodeApi?.window?.showInputBox) {
      raw = (await vscodeApi.window.showInputBox({ prompt: 'UniGateway 地址', value: state.serverUrl })) ?? ''
    }
    if (!raw) {
      return { ok: true, moduleId, serverUrl: state.serverUrl }
    }
    if (raw !== 'auto') {
      validateSafeSearchUrl(raw)
    }
    state.serverUrl = raw
    recordAudit(wsId, {
      kind: 'config',
      query: `serverUrl=${raw}`,
      resultCount: 0,
      status: 'ok',
    })
    persistStore(wsId)
    renderViews()
    return { ok: true, moduleId, serverUrl: state.serverUrl }
  })

  api.registerContribution('command', 'unisearch.checkServer', () => {
    const wsId = getWorkspaceId()
    const state = readStore(wsId)
    const sess = ensureSession(wsId)
    return {
      ok: true,
      moduleId,
      serverUrl: state.serverUrl,
      flowEngineOnline,
      webSearchAuthorized: webSearchAuthorized && !sessionRevoked,
      sessionStatus: sess.status,
      offlineIndexAvailable: true,
      indexCount: state.index.length,
    }
  })

  // ---------- Programmatic / E2E Session Bridge ----------
  api.registerContribution('event', 'unisearch.session', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getSnapshot' }) as Record<string, unknown>
    const wsId = getWorkspaceId()
    const state = readStore(wsId)

    switch (req.action) {
      case 'indexSnapshot': {
        return indexSnapshot(req as Parameters<typeof indexSnapshot>[0])
      }
      case 'searchOffline': {
        return searchOffline(String(req.query ?? ''), {
          limit: typeof req.limit === 'number' ? req.limit : undefined,
        })
      }
      case 'searchWeb': {
        return searchWebControlled(req)
      }
      case 'captureHit': {
        return captureHit(
          req.hit as OfflineSearchHit,
          typeof req.virtualPath === 'string' ? req.virtualPath : undefined,
        )
      }
      case 'setFlowTransport': {
        flowTransport = typeof req.transport === 'function' ? (req.transport as FlowEngineSearchTransport) : null
        flowEngineOnline = Boolean(flowTransport) && req.online !== false
        renderViews()
        return { ok: true, flowEngineOnline }
      }
      case 'setOffline': {
        flowEngineOnline = req.offline !== true && Boolean(flowTransport)
        renderViews()
        return { ok: true, flowEngineOnline }
      }
      case 'revokeWebGrant': {
        webSearchAuthorized = false
        sessionRevoked = true
        sessionGeneration++
        sessionBridge?.revokeModuleSession(moduleId, wsId, 'local-user', 'revoked')
        renderViews()
        return { ok: true, webSearchAuthorized, sessionRevoked }
      }
      case 'grantWebAuth': {
        webSearchAuthorized = true
        sessionRevoked = false
        sessionGeneration++
        renderViews()
        return { ok: true, webSearchAuthorized, sessionRevoked }
      }
      case 'listIndex': {
        return Object.freeze([...state.index])
      }
      case 'listAuditEvents': {
        return Object.freeze([...state.events])
      }
      case 'getSnapshot':
      default: {
        return {
          moduleId,
          workspaceId: wsId,
          serverUrl: state.serverUrl,
          flowEngineOnline,
          webSearchAuthorized: webSearchAuthorized && !sessionRevoked,
          sessionRevoked,
          indexCount: state.index.length,
          eventsCount: state.events.length,
          tabsCount: state.tabs.length,
          lastQueryError,
        }
      }
    }
  })
}
