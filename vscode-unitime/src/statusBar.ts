import * as vscode from 'vscode'
import { computeLiveClockDisplay, formatWallClock, shortTimeZoneLabel } from './helpers'
import type { ActiveClockView } from './types'

export interface StatusBarCallbacks {
    onNextSegment: () => Promise<void>
    onStopAndSave: () => Promise<void>
}

export class UniTimeStatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem
    private active: ActiveClockView | null = null
    private timeZone = ''
    private serverOffsetMs = 0
    private ticker: ReturnType<typeof setInterval> | null = null
    private idleTicker: ReturnType<typeof setInterval> | null = null
    private prevSegmentComplete = false
    private notifiedSegmentKey: string | null = null

    constructor(private readonly callbacks: StatusBarCallbacks, initialTimeZone = '') {
        this.timeZone = (initialTimeZone || '').trim()
        this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100)
        this.item.command = 'unitime.clockAction'
        this.renderIdle()
        this.startIdleTicker()
        this.item.show()
    }

    public getActiveClock(): ActiveClockView | null {
        return this.active
    }

    public getTimeZone(): string {
        return this.timeZone
    }

    public setTimeZone(timeZone: string): void {
        this.timeZone = (timeZone || '').trim()
        if (!this.active) {
            this.renderIdle()
        } else {
            this.renderActive(false)
        }
    }

    /**
     * Update active clock state from a gateway snapshot.
     * Starts local 1s in-memory ticker ONLY while running; uses 15s local wall-clock ticker when idle.
     */
    public update(active: ActiveClockView | null, serverNow?: number): void {
        if (typeof serverNow === 'number' && Number.isFinite(serverNow)) {
            this.serverOffsetMs = serverNow - Date.now()
        }

        const prevKey = this.active ? this.segmentKey(this.active) : null
        const nextKey = active ? this.segmentKey(active) : null
        if (prevKey !== nextKey) {
            this.prevSegmentComplete = Boolean(active?.isSegmentComplete)
            if (nextKey !== this.notifiedSegmentKey) {
                this.notifiedSegmentKey = null
            }
        }

        this.active = active

        if (!active) {
            this.stopTicker()
            this.prevSegmentComplete = false
            this.notifiedSegmentKey = null
            this.renderIdle()
            this.startIdleTicker()
            return
        }

        this.stopIdleTicker()

        if (active.status === 'paused') {
            this.stopTicker()
            this.renderActive(false)
            return
        }

        // Running: render immediately and ensure local 1s in-memory ticker (zero RPCs)
        this.renderActive(false)
        this.startTicker()
    }

    private segmentKey(a: ActiveClockView): string {
        return `${a.startedAt}:${a.slotIndex}:${a.segmentStartedAt}:${a.currentSegment?.id ?? ''}`
    }

    private startTicker(): void {
        if (this.ticker) return
        this.ticker = setInterval(() => {
            if (!this.active || this.active.status !== 'running') {
                this.stopTicker()
                return
            }
            this.renderActive(true)
        }, 1000)
    }

    private stopTicker(): void {
        if (this.ticker) {
            clearInterval(this.ticker)
            this.ticker = null
        }
    }

    private startIdleTicker(): void {
        if (this.idleTicker) return
        this.idleTicker = setInterval(() => {
            if (this.active) {
                this.stopIdleTicker()
                return
            }
            this.renderIdle()
        }, 15_000)
    }

    private stopIdleTicker(): void {
        if (this.idleTicker) {
            clearInterval(this.idleTicker)
            this.idleTicker = null
        }
    }

    private renderIdle(): void {
        const nowMs = Date.now() + this.serverOffsetMs
        const wc = formatWallClock(nowMs, this.timeZone)
        const tzSuffix = wc.isCustom ? ` ${shortTimeZoneLabel(wc.resolvedTimeZone)}` : ''
        this.item.text = `$(clock) ${wc.shortTimeStr}${tzSuffix}`
        this.item.tooltip = [
            `UniTime：空闲`,
            `${wc.dateStr} ${wc.weekdayStr} ${wc.timeStr}`,
            `时区：${wc.resolvedTimeZone} (${wc.offsetLabel})`,
            `点击开始计时、切换时区或打开工作台`,
        ].join('\n')
        this.item.backgroundColor = undefined
    }

    private renderActive(allowNotifyTransition: boolean): void {
        const active = this.active
        if (!active) {
            this.renderIdle()
            return
        }

        const nowMs = Date.now() + this.serverOffsetMs
        const display = computeLiveClockDisplay(active, nowMs)
        const wc = formatWallClock(nowMs, this.timeZone)
        const wallLine = `当前时间：${wc.dateStr} ${wc.weekdayStr} ${wc.timeStr} (${wc.resolvedTimeZone} ${wc.offsetLabel})`
        const name = active.resolvedActivityName || active.requestedActivityName || '未命名事项'
        const modeLabel = active.mode === 'plan' ? '计划' : '自由'
        const segTitle = active.currentSegment?.title ? ` · ${active.currentSegment.title}` : ''

        if (active.status === 'paused') {
            this.item.text = `$(debug-pause) ${name} ${display.displayText}`
            this.item.tooltip = `UniTime（已暂停 · ${modeLabel}${segTitle}）— 点击继续或控制时钟\n${wallLine}`
            this.item.backgroundColor = undefined
            return
        }

        if (active.mode === 'plan' && display.isSegmentComplete) {
            this.item.text = `$(bell-dot) ${name} ${display.displayText}`
            this.item.tooltip = `UniTime（分段已到期 · ${active.timetableName ?? '计划'}${segTitle}）— 点击进入下一段或结束\n${wallLine}`
            this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')

            const key = this.segmentKey(active)
            if (allowNotifyTransition && !this.prevSegmentComplete && this.notifiedSegmentKey !== key) {
                this.notifiedSegmentKey = key
                void this.notifySegmentComplete(active)
            }
            this.prevSegmentComplete = true
            return
        }

        const icon = active.mode === 'plan' ? '$(watch)' : '$(play-circle)'
        this.item.text = `${icon} ${name} ${display.displayText}`
        this.item.tooltip = `UniTime（计时中 · ${modeLabel}${segTitle}）— 点击控制时钟\n${wallLine}`
        this.item.backgroundColor = undefined
        this.prevSegmentComplete = display.isSegmentComplete
    }

    private async notifySegmentComplete(active: ActiveClockView): Promise<void> {
        const segLabel = active.currentSegment?.title || `第 ${(active.slotIndex ?? 0) + 1} 段`
        const activityLabel = active.resolvedActivityName || active.requestedActivityName
        const choice = await vscode.window.showInformationMessage(
            `UniTime：「${segLabel}」（${activityLabel}）已到达预定时间。`,
            '进入下一段',
            '结束并保存',
        )
        if (choice === '进入下一段') {
            await this.callbacks.onNextSegment()
        } else if (choice === '结束并保存') {
            await this.callbacks.onStopAndSave()
        }
    }

    public dispose(): void {
        this.stopTicker()
        this.stopIdleTicker()
        this.item.dispose()
    }
}
