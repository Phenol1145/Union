import { randomUUID } from 'node:crypto'
import type { WorkspaceDocumentBus } from './contextBus.js'
import {
  FrontendServiceError,
  type FenceCheckOptions,
  type FenceDecision,
  type FenceRejectionReason,
  type FenceToken,
} from './types.js'

interface TrackedToken {
  readonly token: FenceToken
  readonly controller: AbortController
  settled: boolean
}

export interface IssueFenceOptions {
  readonly moduleId: string
  readonly docKey?: string
  readonly panelId?: string
}

export type FencedExecutionResult<T> =
  | Readonly<{ readonly ok: true; readonly value: T; readonly requestId: string }>
  | Readonly<{
      readonly ok: false
      readonly stale: boolean
      readonly reason: FenceRejectionReason | 'WORK_FAILED'
      readonly message: string
      readonly requestId: string
      readonly error?: unknown
    }>

export class WebviewOperationFence {
  readonly #bus: WorkspaceDocumentBus
  readonly #isModuleActive: (moduleId: string) => boolean
  readonly #inflight = new Map<string, TrackedToken>()

  constructor(
    bus: WorkspaceDocumentBus,
    isModuleActive: (moduleId: string) => boolean = () => true,
  ) {
    this.#bus = bus
    this.#isModuleActive = isModuleActive
  }

  get inflightCount(): number {
    return this.#inflight.size
  }

  inflightCountForModule(moduleId: string): number {
    let count = 0
    for (const item of this.#inflight.values()) {
      if (item.token.moduleId === moduleId && !item.settled) count++
    }
    return count
  }

  issueToken(options: IssueFenceOptions): FenceToken {
    if (!options.moduleId) {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'fence',
        path: 'issueToken.moduleId',
        message: '请求围栏必须指定 moduleId',
      })
    }
    if (!this.#isModuleActive(options.moduleId)) {
      throw new FrontendServiceError('OWNER_INACTIVE', {
        moduleId: options.moduleId,
        phase: 'fence',
        path: 'issueToken',
        message: '模块未激活或已停用，禁止签发异步操作令牌',
      })
    }

    const ws = this.#bus.activeWorkspace
    const activeDoc = this.#bus.activeDocument
    const targetDoc = options.docKey
      ? this.#bus.getDocument(options.docKey)
      : activeDoc
    const panel = options.panelId ? this.#bus.getPanel(options.panelId) : undefined
    const focus = this.#bus.activeFocus
    const selection = this.#bus.activeSelection
    const controller = new AbortController()

    const token: FenceToken = Object.freeze({
      requestId: randomUUID(),
      moduleId: options.moduleId,
      workspaceId: ws.workspaceId,
      workspaceEpoch: ws.epoch,
      ...(targetDoc ? { docKey: targetDoc.docKey, docVersion: targetDoc.version } : options.docKey ? { docKey: options.docKey } : {}),
      activeEpoch: this.#bus.activeEpoch,
      ...(panel ? { panelId: panel.panelId, panelGeneration: panel.generation } : options.panelId ? { panelId: options.panelId } : {}),
      focusTarget: focus.target,
      focusEpoch: focus.focusEpoch,
      selectionEpoch: selection.selectionEpoch,
      signal: controller.signal,
      createdAt: Date.now(),
    })

    this.#inflight.set(token.requestId, { token, controller, settled: false })
    return token
  }

  cancel(requestId: string, reason = '用户已取消操作'): boolean {
    const tracked = this.#inflight.get(requestId)
    if (!tracked || tracked.settled) return false
    tracked.settled = true
    if (!tracked.controller.signal.aborted) {
      tracked.controller.abort(new FrontendServiceError('CANCELLED', {
        moduleId: tracked.token.moduleId,
        phase: 'fence',
        path: `cancel.${requestId}`,
        message: reason,
      }))
    }
    this.#inflight.delete(requestId)
    return true
  }

  cancelByPanel(panelId: string, reason = '面板已关闭或重置'): number {
    let count = 0
    for (const [id, item] of [...this.#inflight.entries()]) {
      if (item.token.panelId === panelId) {
        if (this.cancel(id, reason)) count++
      }
    }
    return count
  }

  cancelByModule(moduleId: string, reason = '模块已停用'): number {
    let count = 0
    for (const [id, item] of [...this.#inflight.entries()]) {
      if (item.token.moduleId === moduleId) {
        if (this.cancel(id, reason)) count++
      }
    }
    return count
  }

  validateToken(token: FenceToken, options: FenceCheckOptions = {}): FenceDecision {
    if (token.signal.aborted) {
      return { accepted: false, reason: 'CANCELLED', message: '操作已取消，丢弃迟到响应' }
    }
    if (!this.#isModuleActive(token.moduleId)) {
      return { accepted: false, reason: 'OWNER_INACTIVE', message: '发起模块已停用，拒绝写入结果' }
    }

    const ws = this.#bus.activeWorkspace
    if (ws.workspaceId !== token.workspaceId || ws.epoch !== token.workspaceEpoch) {
      return { accepted: false, reason: 'STALE_WORKSPACE', message: '工作区已切换，丢弃旧工作区响应' }
    }

    if (options.requireActiveDocument !== false && token.docKey !== undefined) {
      const activeDoc = this.#bus.activeDocument
      if (!activeDoc || activeDoc.docKey !== token.docKey) {
        return { accepted: false, reason: 'STALE_DOCUMENT', message: '活动文档已切换，丢弃旧文档响应' }
      }
      if (this.#bus.activeEpoch !== token.activeEpoch) {
        return {
          accepted: false,
          reason: 'STALE_EPOCH',
          message: '文档经历往返切换 (A -> B -> A)，旧访问轮次响应已失效',
        }
      }
    }

    if (token.docKey !== undefined) {
      const currentDoc = this.#bus.getDocument(token.docKey)
      if (!currentDoc) {
        return { accepted: false, reason: 'STALE_DOCUMENT', message: '目标文档已关闭，丢弃响应' }
      }
      if (token.docVersion !== undefined && currentDoc.version !== token.docVersion) {
        return { accepted: false, reason: 'STALE_VERSION', message: '文档版本已前进，丢弃过期异步响应' }
      }
    }

    if (token.panelId !== undefined) {
      const panel = this.#bus.getPanel(token.panelId)
      if (!panel || panel.disposed) {
        return { accepted: false, reason: 'DISPOSED', message: '目标 Webview 面板已销毁' }
      }
      if (token.panelGeneration !== undefined && panel.generation !== token.panelGeneration) {
        return { accepted: false, reason: 'STALE_PANEL', message: '面板已恢复或重建，旧代次响应已失效' }
      }
      if (options.requireVisiblePanel && !panel.visible) {
        return { accepted: false, reason: 'STALE_PANEL', message: '目标面板当前不可见' }
      }
      if (options.requireActivePanel && !panel.active) {
        return { accepted: false, reason: 'STALE_FOCUS', message: '目标面板已失去焦点' }
      }
    }

    if (options.requireSameFocus) {
      const focus = this.#bus.activeFocus
      if (focus.focusEpoch !== token.focusEpoch || focus.target !== token.focusTarget) {
        return { accepted: false, reason: 'STALE_FOCUS', message: '焦点已转移，拦截迟到焦点操作' }
      }
    }

    if (options.requireSameSelection) {
      if (this.#bus.activeSelection.selectionEpoch !== token.selectionEpoch) {
        return { accepted: false, reason: 'STALE_EPOCH', message: '选区已变化，旧选区响应已失效' }
      }
    }

    return { accepted: true }
  }

  async guardAsync<T, R = T>(
    token: FenceToken,
    work: (signal: AbortSignal) => Promise<T>,
    commit: (value: T) => R | Promise<R>,
    options: FenceCheckOptions = {},
  ): Promise<FencedExecutionResult<R>> {
    const tracked = this.#inflight.get(token.requestId)
    try {
      const preCheck = this.validateToken(token, options)
      if (!preCheck.accepted) {
        return {
          ok: false,
          stale: true,
          reason: preCheck.reason!,
          message: preCheck.message!,
          requestId: token.requestId,
        }
      }

      const workResult = await work(token.signal)
      const postCheck = this.validateToken(token, options)
      if (!postCheck.accepted) {
        return {
          ok: false,
          stale: true,
          reason: postCheck.reason!,
          message: postCheck.message!,
          requestId: token.requestId,
        }
      }

      const committed = await commit(workResult)
      return {
        ok: true,
        value: committed,
        requestId: token.requestId,
      }
    } catch (error) {
      if (token.signal.aborted) {
        return {
          ok: false,
          stale: true,
          reason: 'CANCELLED',
          message: '操作已取消，未写入任何状态',
          requestId: token.requestId,
          error,
        }
      }
      return {
        ok: false,
        stale: false,
        reason: 'WORK_FAILED',
        message: error instanceof Error ? error.message : String(error),
        requestId: token.requestId,
        error,
      }
    } finally {
      if (tracked) {
        tracked.settled = true
        this.#inflight.delete(token.requestId)
      }
    }
  }
}
