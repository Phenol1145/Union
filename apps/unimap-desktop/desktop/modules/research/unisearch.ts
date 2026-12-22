import {
  sanitizeWorkbenchText,
  sha256Hex,
  type BusinessSessionViewSnapshot,
} from '@/services/workbenchSession'
import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import { assertSafeVirtualPath } from '../../adapters/security'
import { ResearchWorkspaceStore, buildSyntheticPages } from './store'
import {
  ResearchWorkbenchError,
  type FlowEngineSearchTransport,
  type FlowEngineSearchTransportHit,
  type PaperDocument,
  type UniSearchAuditEvent,
  type UniSearchHit,
  type UniSearchIndexItem,
} from './types'

const MAX_QUERY_LEN = 256
const MAX_LIMIT = 100
const FORBIDDEN_BYPASS_KEYS = [
  'bypassFlowEngine',
  'directFetch',
  'rawFetch',
  'fetchFn',
  'externalUrl',
  'unproxied',
  'directNetwork',
] as const

export interface BusinessSessionAuthority {
  getGeneration(): number
  getViewSnapshot(): BusinessSessionViewSnapshot
  hasPermission?(permission: 'read' | 'write' | 'network' | 'execute'): boolean
}

export interface UniSearchServiceOptions {
  readonly store: ResearchWorkspaceStore
  readonly flowTransport?: FlowEngineSearchTransport | null
  readonly sessionAuthority?: BusinessSessionAuthority | null
  readonly onCapturePaper?: (paper: PaperDocument) => void
}

export interface ControlledWebSearchOptions {
  readonly query: string
  readonly limit?: number
  readonly provider?: string
  readonly signal?: AbortSignal
  readonly hasGatewayCapability?: boolean
  readonly [key: string]: unknown
}

export class UniSearchService {
  private readonly store: ResearchWorkspaceStore
  private flowTransport: FlowEngineSearchTransport | null
  private sessionAuthority: BusinessSessionAuthority | null
  private readonly onCapturePaper?: (paper: PaperDocument) => void

  constructor(options: UniSearchServiceOptions) {
    this.store = options.store
    this.flowTransport = options.flowTransport ?? null
    this.sessionAuthority = options.sessionAuthority ?? null
    this.onCapturePaper = options.onCapturePaper
  }

  public setFlowTransport(transport: FlowEngineSearchTransport | null): void {
    this.flowTransport = transport
  }

  public setSessionAuthority(authority: BusinessSessionAuthority | null): void {
    this.sessionAuthority = authority
  }

  public listIndex(): readonly UniSearchIndexItem[] {
    return Object.freeze([...this.store.read().searchIndex])
  }

  public listAuditEvents(): readonly UniSearchAuditEvent[] {
    return Object.freeze([...this.store.read().searchEvents])
  }

  public indexItem(item: UniSearchIndexItem): void {
    const state = this.store.read()
    const idx = state.searchIndex.findIndex(x => x.id === item.id)
    if (idx >= 0) {
      state.searchIndex[idx] = item
    } else {
      state.searchIndex.unshift(item)
    }
    this.store.commit()
  }

  public removeIndexByDocId(docId: string): number {
    const state = this.store.read()
    const before = state.searchIndex.length
    state.searchIndex = state.searchIndex.filter(x => x.docId !== docId)
    const removed = before - state.searchIndex.length
    if (removed > 0) this.store.commit()
    return removed
  }

  private recordAudit(event: Omit<UniSearchAuditEvent, 'id' | 'ts'>): void {
    const state = this.store.read()
    const entry: UniSearchAuditEvent = {
      id: `sevt_${sha256Hex(`${Date.now()}:${state.searchEvents.length}:${event.query}`).slice(0, 16)}`,
      kind: event.kind,
      query: sanitizeWorkbenchText(event.query, [], [], 256),
      resultCount: event.resultCount,
      status: event.status,
      ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
      ts: Date.now(),
    }
    state.searchEvents = [entry, ...state.searchEvents].slice(0, 100)
    this.store.commit()
  }

  private normalizeQuery(raw: string): string {
    if (typeof raw !== 'string') {
      throw new ResearchWorkbenchError('INVALID_INPUT', '检索词必须为字符串')
    }
    const trimmed = raw.trim()
    if (trimmed.length > MAX_QUERY_LEN) {
      throw new ResearchWorkbenchError('INVALID_INPUT', `检索词长度不能超过 ${MAX_QUERY_LEN} 个字符`)
    }
    return trimmed
  }

  private normalizeLimit(raw?: number): number {
    if (raw === undefined) return 50
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
      throw new ResearchWorkbenchError('INVALID_INPUT', `limit 必须为 1..${MAX_LIMIT} 之间的整数`)
    }
    return raw
  }

  /**
   * 离线本地索引检索：不依赖网络与 FlowEngine，可在断网/未授权/降级状态下稳定工作。
   */
  public searchOffline(
    rawQuery: string,
    options: { limit?: number; origin?: 'offline-index' | 'flowengine-web' } = {},
  ): readonly UniSearchHit[] {
    const query = this.normalizeQuery(rawQuery)
    const limit = this.normalizeLimit(options.limit)
    const needle = query.toLowerCase()
    const state = this.store.read()

    const matches: UniSearchHit[] = []
    for (const item of state.searchIndex) {
      if (options.origin && item.origin !== options.origin) continue
      const titleHit = item.title.toLowerCase().includes(needle)
      const snippetHit = item.snippet.toLowerCase().includes(needle)
      const tagHit = item.tags.some(t => t.toLowerCase().includes(needle))
      const authorHit = item.authors.some(a => a.toLowerCase().includes(needle))
      if (!needle || titleHit || snippetHit || tagHit || authorHit) {
        const score = (titleHit ? 3 : 0) + (snippetHit ? 2 : 0) + (tagHit ? 1 : 0) + (authorHit ? 1 : 0)
        matches.push({
          id: item.id,
          origin: item.origin,
          docId: item.docId,
          title: item.title,
          authors: item.authors,
          page: item.page,
          anchor: item.anchor,
          snippet: item.snippet,
          ...(item.sourcePath ? { sourcePath: item.sourcePath } : {}),
          ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
          digest: item.digest,
          tags: item.tags,
          score,
        })
      }
    }

    matches.sort((a, b) => b.score - a.score || a.page - b.page || a.id.localeCompare(b.id))
    const limited = matches.slice(0, limit)
    this.recordAudit({
      kind: 'offline-query',
      query,
      resultCount: limited.length,
      status: 'ok',
    })
    return Object.freeze(limited)
  }

  /**
   * 受控 FlowEngine 联网检索：
   * - 严禁绕过 FlowEngine 进行浏览器直连 fetch；
   * - 必须同时校验 gateway.client 能力、有效业务会话（未撤权/未登出/未切工作区）、network 权限与 FlowEngine 在线状态。
   */
  public async searchWebControlled(
    options: ControlledWebSearchOptions,
  ): Promise<{ readonly provider: string; readonly hits: readonly UniSearchHit[] }> {
    if (!options || typeof options !== 'object') {
      throw new ResearchWorkbenchError('INVALID_INPUT', '联网检索参数无效')
    }

    for (const key of FORBIDDEN_BYPASS_KEYS) {
      if (key in options && options[key] !== undefined && options[key] !== false) {
        this.recordAudit({
          kind: 'flowengine-web-query',
          query: String(options.query ?? ''),
          resultCount: 0,
          status: 'denied',
          reasonCode: 'DIRECT_NETWORK_BYPASS_FORBIDDEN',
        })
        throw new ResearchWorkbenchError(
          'DIRECT_NETWORK_BYPASS_FORBIDDEN',
          `安全边界禁止未经 FlowEngine 的直连网络请求参数 (${key})`,
          { forbiddenKey: key },
        )
      }
    }

    const query = this.normalizeQuery(options.query)
    if (!query) {
      throw new ResearchWorkbenchError('INVALID_INPUT', '联网检索必须提供非空检索词')
    }
    const limit = this.normalizeLimit(options.limit)

    if (options.hasGatewayCapability === false) {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'CAPABILITY_DENIED',
      })
      throw new ResearchWorkbenchError(
        'CAPABILITY_DENIED',
        '当前策略未授予 gateway.client 能力，仅允许离线本地索引检索',
      )
    }

    const authority = this.sessionAuthority
    if (!authority) {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'UNAUTHORIZED',
      })
      throw new ResearchWorkbenchError(
        'UNAUTHORIZED',
        '缺少受控业务会话授权，拒绝执行联网检索（禁止浏览器直连绕过）',
      )
    }

    const snap = authority.getViewSnapshot()
    const initialGen = authority.getGeneration()
    const initialWs = this.store.getWorkspaceId()

    if (snap.status === 'revoked' || snap.status === 'logged_out' || snap.status === 'switched') {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'SESSION_INVALIDATED',
      })
      throw new ResearchWorkbenchError(
        'SESSION_INVALIDATED',
        `业务会话已失效 (${snap.status})，请重新授权后通过 FlowEngine 检索`,
        { sessionStatus: snap.status },
      )
    }

    if (snap.status !== 'connected' && snap.status !== 'degraded') {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'UNAUTHORIZED',
      })
      throw new ResearchWorkbenchError(
        'UNAUTHORIZED',
        `业务会话未连接 (${snap.status})，拒绝联网检索`,
        { sessionStatus: snap.status },
      )
    }

    if (!snap.hasToken) {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'UNAUTHORIZED',
      })
      throw new ResearchWorkbenchError(
        'UNAUTHORIZED',
        '缺少有效的 business-session 令牌，拒绝联网检索',
      )
    }

    const hasNetworkGrant = authority.hasPermission
      ? authority.hasPermission('network')
      : snap.grantedOperations.includes('network') || snap.grantedOperations.length === 0
    if (!hasNetworkGrant) {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'denied',
        reasonCode: 'FORBIDDEN',
      })
      throw new ResearchWorkbenchError(
        'FORBIDDEN',
        '当前业务会话未获授 network 权限，拒绝通过 FlowEngine 联网检索',
      )
    }

    const flowHealth = snap.engines.uniflowengine
    if (!flowHealth.available || flowHealth.status !== 'healthy' || !this.flowTransport) {
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'error',
        reasonCode: 'FLOW_ENGINE_OFFLINE',
      })
      throw new ResearchWorkbenchError(
        'FLOW_ENGINE_OFFLINE',
        'UniFlowEngine 当前离线或未就绪，已阻断联网检索（不触发本地直连旁路）',
        { flowEngineStatus: flowHealth.status, reason: flowHealth.reason ?? 'transport-unavailable' },
      )
    }

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const result = await this.flowTransport({
        query,
        limit,
        workspaceId: initialWs,
        generation: initialGen,
        provider: options.provider,
        signal: controller.signal,
      })

      if (this.store.getWorkspaceId() !== initialWs) {
        throw new ResearchWorkbenchError(
          'WORKSPACE_SWITCHED',
          '联网检索期间已切换工作区，已丢弃过时结果',
        )
      }
      if (authority.getGeneration() !== initialGen) {
        throw new ResearchWorkbenchError(
          'SESSION_INVALIDATED',
          '联网检索期间业务会话已变更或撤销，已丢弃过时结果',
        )
      }

      const hits: UniSearchHit[] = result.hits.slice(0, limit).map((raw, idx) =>
        this.normalizeWebHit(raw, idx),
      )

      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: hits.length,
        status: 'ok',
      })
      return {
        provider: result.provider,
        hits: Object.freeze(hits),
      }
    } catch (err) {
      if (err instanceof ResearchWorkbenchError) {
        this.recordAudit({
          kind: 'flowengine-web-query',
          query,
          resultCount: 0,
          status: 'error',
          reasonCode: err.code,
        })
        throw err
      }
      const msg = sanitizeWorkbenchText(err instanceof Error ? err.message : String(err))
      this.recordAudit({
        kind: 'flowengine-web-query',
        query,
        resultCount: 0,
        status: 'error',
        reasonCode: 'FLOW_ENGINE_OFFLINE',
      })
      throw new ResearchWorkbenchError('FLOW_ENGINE_OFFLINE', `FlowEngine 联网检索失败: ${msg}`)
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  private normalizeWebHit(raw: FlowEngineSearchTransportHit, idx: number): UniSearchHit {
    let safeUrl: string
    try {
      const parsed = new URL(raw.url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('invalid protocol')
      }
      if (parsed.username || parsed.password) {
        throw new Error('credentials in url')
      }
      safeUrl = parsed.toString()
    } catch {
      throw new ResearchWorkbenchError('INVALID_INPUT', 'FlowEngine 返回了无效或包含凭据的结果 URL')
    }
    const docId = `web-${sha256Hex(safeUrl).slice(0, 16)}`
    const title = sanitizeWorkbenchText(raw.title || safeUrl, [], [], 200)
    const snippet = sanitizeWorkbenchText(raw.snippet || '', [], [], 2000)
    const anchor = `p=1;char=0-${snippet.length}`
    const pageDigest = sha256Hex(JSON.stringify({ docId, page: 1, text: snippet }))
    const digest = sha256Hex(JSON.stringify({ docId, page: 1, anchor, selectedText: snippet, pageDigest }))
    return {
      id: raw.id?.trim() || `webhit:${docId}:${idx}`,
      origin: 'flowengine-web',
      docId,
      title,
      authors: raw.authors ? raw.authors.map(a => sanitizeWorkbenchText(a, [], [], 80)) : ['FlowEngine Web'],
      page: 1,
      anchor,
      snippet,
      sourceUrl: safeUrl,
      digest,
      tags: raw.tags ? raw.tags.map(t => sanitizeWorkbenchText(t, [], [], 40)) : ['web'],
      score: 10 - idx * 0.01,
    }
  }

  /**
   * 将检索命中显式采集成工作区离线 PDF/摘录并写入本地索引（幂等）。
   */
  public captureHitToWorkspace(
    hit: UniSearchHit,
    virtualPath?: string,
  ): { readonly paper: PaperDocument; readonly indexItem: UniSearchIndexItem; readonly deduplicated: boolean } {
    const state = this.store.read()
    const existingPaper = state.papers.find(p => p.docId === hit.docId && p.status === 'available')
    const targetPath = assertSafeVirtualPath(
      virtualPath ?? hit.sourcePath ?? `papers/captured/${hit.docId}.pdf`,
      'capturePath',
    )

    if (existingPaper) {
      const existingIdx = state.searchIndex.find(x => x.docId === hit.docId)
      if (existingIdx) {
        return { paper: existingPaper, indexItem: existingIdx, deduplicated: true }
      }
    }

    const nowMs = Date.now()
    const pages = buildSyntheticPages(hit.docId, [{ page: hit.page, text: hit.snippet }])
    const paper: PaperDocument = existingPaper ?? {
      docId: hit.docId,
      title: hit.title,
      authors: hit.authors,
      sourcePath: targetPath,
      status: 'available',
      pages,
      docDigest: sha256Hex(JSON.stringify(pages)),
      tags: hit.tags,
      createdAt: nowMs,
      updatedAt: nowMs,
    }
    if (!existingPaper) {
      state.papers.unshift(paper)
      this.onCapturePaper?.(paper)
    }

    const indexItem: UniSearchIndexItem = {
      id: `idx:${paper.docId}:p${hit.page}`,
      origin: 'offline-index',
      docId: paper.docId,
      title: paper.title,
      authors: paper.authors,
      page: hit.page,
      anchor: hit.anchor,
      snippet: hit.snippet,
      sourcePath: paper.sourcePath,
      ...(hit.sourceUrl ? { sourceUrl: hit.sourceUrl } : {}),
      digest: hit.digest,
      tags: paper.tags,
      indexedAt: nowMs,
    }
    this.indexItem(indexItem)
    this.recordAudit({
      kind: 'capture',
      query: paper.docId,
      resultCount: 1,
      status: 'ok',
    })
    return { paper, indexItem, deduplicated: false }
  }
}

export function createUniSearchSubplugin(service: UniSearchService): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const windowSvc = api.hostService<{
        openPanel(panelId: string): void
        notify(level: 'info' | 'warning' | 'error', message: string): void
      }>('union.workbench.window')

      const hasGateway = api.grantedOptionalCapabilities.includes('gateway.client')

      api.registerContribution('command', 'unisearch.open', () => ({
        moduleId: 'unisearch',
        offlineIndexCount: service.listIndex().length,
        webSearchAvailable: hasGateway,
      }))

      api.registerContribution(
        'command',
        'unisearch.searchOffline',
        (query: unknown, limit?: unknown) =>
          service.searchOffline(String(query ?? ''), {
            limit: typeof limit === 'number' ? limit : undefined,
          }),
      )

      api.registerContribution(
        'command',
        'unisearch.searchWeb',
        (request: unknown) => {
          const req = (request && typeof request === 'object' ? request : {}) as ControlledWebSearchOptions
          return service.searchWebControlled({
            ...req,
            hasGatewayCapability: hasGateway,
          })
        },
      )

      api.registerContribution(
        'command',
        'unisearch.capture',
        (hit: unknown, virtualPath?: unknown) =>
          service.captureHitToWorkspace(
            hit as UniSearchHit,
            typeof virtualPath === 'string' ? virtualPath : undefined,
          ),
      )

      api.registerContribution('view', 'unisearch.main', () => ({
        moduleId: 'unisearch',
        indexCount: service.listIndex().length,
        webSearchCapable: hasGateway,
      }))

      api.onDispose(() => {
        void windowSvc
      })
    },
  }
}
