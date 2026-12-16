/**
 * UniOffice 活跃编辑器会话中枢（Singleton）
 *
 * 维护当前活跃 OfficeViewer / UnidocEditor 会话状态，
 * 向 Sidebar 控制面板（unidoc.toolbar）与 BottomPanel 缩略条（unidoc.bottomThumbnails）广播更新，
 * 并将控制面板与缩略条的命令/翻页动作转发至活跃编辑器控制器。
 */
import * as vscode from 'vscode'
import {
    OfficeActiveSessionState,
    OfficeToolbarCommand,
    clampThumbnailIndex,
    stepThumbnailIndex
} from '../views/thumbnailModel'

export interface OfficeSessionController {
    readonly sessionId: string
    getState(): OfficeActiveSessionState
    executeCommand(cmd: OfficeToolbarCommand): void | Promise<void>
    jumpToThumbnail(index: number): void | Promise<void>
}

interface SessionRecord {
    controller: OfficeSessionController
    state: OfficeActiveSessionState
}

export class OfficeSessionHub implements vscode.Disposable {
    private static instance: OfficeSessionHub | null = null

    private readonly _onDidChangeSession = new vscode.EventEmitter<OfficeActiveSessionState | null>()
    public readonly onDidChangeSession: vscode.Event<OfficeActiveSessionState | null> = this._onDidChangeSession.event

    private readonly sessions = new Map<string, SessionRecord>()
    private activeSessionId: string | null = null

    private constructor() {}

    public static getInstance(): OfficeSessionHub {
        if (!OfficeSessionHub.instance) {
            OfficeSessionHub.instance = new OfficeSessionHub()
        }
        return OfficeSessionHub.instance
    }

    public registerSession(controller: OfficeSessionController): void {
        const state = controller.getState()
        this.sessions.set(controller.sessionId, { controller, state })
        this.activeSessionId = controller.sessionId
        this._onDidChangeSession.fire(state)
    }

    public unregisterSession(sessionId: string): void {
        if (!this.sessions.has(sessionId)) return
        this.sessions.delete(sessionId)
        if (this.activeSessionId === sessionId) {
            const remaining = Array.from(this.sessions.keys())
            this.activeSessionId = remaining.length > 0 ? remaining[remaining.length - 1] : null
            this._onDidChangeSession.fire(this.getActiveState())
        }
    }

    public setActiveSession(sessionId: string): void {
        const rec = this.sessions.get(sessionId)
        if (!rec) return
        rec.state = rec.controller.getState()
        this.activeSessionId = sessionId
        this._onDidChangeSession.fire(rec.state)
    }

    public updateSessionState(sessionId: string, patch: Partial<OfficeActiveSessionState>): void {
        const rec = this.sessions.get(sessionId)
        if (!rec) return
        const merged: OfficeActiveSessionState = { ...rec.state, ...patch }
        merged.activeThumbnailIndex = clampThumbnailIndex(
            merged.activeThumbnailIndex,
            merged.thumbnails.length
        )
        rec.state = merged
        if (this.activeSessionId === sessionId) {
            this._onDidChangeSession.fire(merged)
        }
    }

    public getActiveState(): OfficeActiveSessionState | null {
        if (!this.activeSessionId) return null
        return this.sessions.get(this.activeSessionId)?.state ?? null
    }

    public async dispatchCommand(cmd: OfficeToolbarCommand): Promise<void> {
        if (!this.activeSessionId) return
        const rec = this.sessions.get(this.activeSessionId)
        if (!rec) return
        await rec.controller.executeCommand(cmd)
    }

    public async jumpActiveThumbnail(index: number): Promise<void> {
        if (!this.activeSessionId) return
        const rec = this.sessions.get(this.activeSessionId)
        if (!rec) return
        const target = clampThumbnailIndex(index, rec.state.thumbnails.length)
        rec.state = { ...rec.state, activeThumbnailIndex: target }
        this._onDidChangeSession.fire(rec.state)
        await rec.controller.jumpToThumbnail(target)
    }

    public async stepActiveThumbnail(delta: -1 | 1): Promise<void> {
        if (!this.activeSessionId) return
        const rec = this.sessions.get(this.activeSessionId)
        if (!rec) return
        const total = rec.state.thumbnails.length
        if (total <= 0) return
        const next = stepThumbnailIndex(rec.state.activeThumbnailIndex, delta, total)
        await this.jumpActiveThumbnail(next)
    }

    public dispose(): void {
        this.sessions.clear()
        this.activeSessionId = null
        this._onDidChangeSession.dispose()
        if (OfficeSessionHub.instance === this) {
            OfficeSessionHub.instance = null
        }
    }
}
