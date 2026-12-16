import * as vscode from 'vscode'
import { timeGateway } from './gateway'
import { renderWorkbenchHtml } from './workbenchHtml'
import type { ClockMode, TimeTableSegment, WorkbenchSnapshot, WorkbenchTab } from './types'

export const WORKBENCH_VIEW_TYPE = 'unitime.workbench'
const WORKBENCH_PAGE_ID = 'unitime.workbench'

export interface OpenWorkbenchOptions {
    tab?: WorkbenchTab
    timetableId?: string
}

export interface WorkbenchHostHooks {
    fetchSnapshot: () => Promise<WorkbenchSnapshot>
    afterMutation: (opts?: { selectTimetableId?: string; reloadDraft?: boolean }) => Promise<void>
    onSetTimeZone: (timeZone: string) => Promise<void>
    onPromptCustomTimeZone: () => Promise<void>
    onOpenUtiFile: (activityId: string) => Promise<void>
    onOpenUtpFile: (timetableId: string) => Promise<void>
}

interface IncomingWebviewMessage {
    type: string
    tab?: WorkbenchTab
    mode?: ClockMode
    activityId?: string
    timetableId?: string
    timeZone?: string
    note?: string
    discard?: boolean
    id?: string
    name?: string
    parentId?: string
    childId?: string
    description?: string
    repeatCount?: number
    segments?: TimeTableSegment[]
}

export class UniTimeWorkbenchPanel implements vscode.Disposable {
    private panel: vscode.WebviewPanel | null = null
    private activeTab: WorkbenchTab = 'clock'

    constructor(private readonly hooks: WorkbenchHostHooks) {}

    public isOpen(): boolean {
        return this.panel !== null
    }

    public async open(options?: OpenWorkbenchOptions): Promise<void> {
        if (options?.tab) {
            this.activeTab = options.tab
        }

        if (this.panel) {
            this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.One)
            const snapshot = await this.hooks.fetchSnapshot()
            this.pushSnapshot(snapshot, {
                selectTab: options?.tab,
                selectTimetableId: options?.timetableId,
            })
            this.registerPage()
            return
        }

        const panel = vscode.window.createWebviewPanel(
            WORKBENCH_VIEW_TYPE,
            'UniTime 工作台',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
            },
        )
        this.panel = panel

        // CRITICAL: Attach message listener BEFORE setting webview.html
        panel.webview.onDidReceiveMessage((msg: IncomingWebviewMessage) => {
            void this.handleMessage(msg)
        })

        panel.onDidDispose(() => {
            if (this.panel === panel) {
                this.panel = null
            }
            this.unregisterPage()
        })

        const snapshot = await this.hooks.fetchSnapshot()
        panel.webview.html = renderWorkbenchHtml({
            snapshot,
            initialTab: this.activeTab,
            selectedTimetableId: options?.timetableId ?? null,
        })

        this.registerPage()
    }

    public pushSnapshot(
        snapshot: WorkbenchSnapshot,
        opts?: { selectTab?: WorkbenchTab; selectTimetableId?: string; reloadDraft?: boolean },
    ): void {
        if (!this.panel) return
        void this.panel.webview.postMessage({
            type: 'snapshot',
            snapshot,
            ...(opts?.selectTab ? { selectTab: opts.selectTab } : {}),
            ...(opts?.selectTimetableId ? { selectTimetableId: opts.selectTimetableId } : {}),
            ...(opts?.reloadDraft ? { reloadDraft: true } : {}),
        })
    }

    private registerPage(): void {
        void timeGateway().registerPage({
            id: WORKBENCH_PAGE_ID,
            plugin: 'unitime',
            viewType: WORKBENCH_VIEW_TYPE,
            command: 'unitime.openWorkbench',
            args: [{ tab: this.activeTab }],
            title: 'UniTime 工作台',
        })
    }

    private unregisterPage(): void {
        void timeGateway().unregisterPage(WORKBENCH_PAGE_ID)
    }

    private async handleMessage(msg: IncomingWebviewMessage): Promise<void> {
        if (!msg || typeof msg.type !== 'string') return
        const gw = timeGateway()

        try {
            switch (msg.type) {
                case 'tabChanged': {
                    if (msg.tab === 'clock' || msg.tab === 'activities' || msg.tab === 'timetables') {
                        this.activeTab = msg.tab
                        this.registerPage()
                    }
                    return
                }
                case 'refresh': {
                    await this.hooks.afterMutation()
                    return
                }
                case 'clock.start': {
                    if (!msg.activityId) return
                    await gw.clockStart({
                        mode: msg.mode === 'plan' ? 'plan' : 'free',
                        activityId: msg.activityId,
                        timetableId: msg.timetableId,
                        note: msg.note,
                    })
                    await this.hooks.afterMutation()
                    return
                }
                case 'clock.pause': {
                    await gw.clockPause()
                    await this.hooks.afterMutation()
                    return
                }
                case 'clock.resume': {
                    await gw.clockResume()
                    await this.hooks.afterMutation()
                    return
                }
                case 'clock.nextSegment': {
                    const res = await gw.clockNextSegment()
                    if (res.finished) {
                        void vscode.window.showInformationMessage('UniTime：计划时间表已全部完成并保存。')
                    }
                    await this.hooks.afterMutation()
                    return
                }
                case 'clock.stop': {
                    await gw.clockStop({ discard: Boolean(msg.discard) })
                    await this.hooks.afterMutation()
                    return
                }
                case 'entries.delete': {
                    if (!msg.id) return
                    await gw.entriesDelete({ id: msg.id })
                    await this.hooks.afterMutation()
                    return
                }
                case 'activities.create': {
                    if (!msg.name) return
                    await gw.activitiesCreate({
                        name: msg.name,
                        parentId: msg.parentId ?? null,
                    })
                    await this.hooks.afterMutation()
                    return
                }
                case 'activities.update': {
                    if (!msg.id) return
                    await gw.activitiesUpdate({
                        id: msg.id,
                        ...(msg.name !== undefined ? { name: msg.name } : {}),
                        ...(msg.description !== undefined ? { description: msg.description } : {}),
                    })
                    await this.hooks.afterMutation()
                    return
                }
                case 'activities.delete': {
                    if (!msg.id) return
                    await gw.activitiesDelete({ id: msg.id })
                    await this.hooks.afterMutation()
                    return
                }
                case 'activities.setDefaultChild': {
                    if (!msg.parentId || !msg.childId) return
                    await gw.activitiesSetDefaultChild({
                        parentId: msg.parentId,
                        childId: msg.childId,
                    })
                    await this.hooks.afterMutation()
                    return
                }
                case 'timetables.upsert': {
                    if (!msg.name || !Array.isArray(msg.segments)) return
                    const res = await gw.timetablesUpsert({
                        ...(msg.id ? { id: msg.id } : {}),
                        name: msg.name,
                        description: msg.description,
                        repeatCount: msg.repeatCount ?? 1,
                        segments: msg.segments,
                    })
                    await this.hooks.afterMutation({
                        selectTimetableId: res.timetable?.id,
                        reloadDraft: true,
                    })
                    return
                }
                case 'timetables.delete': {
                    if (!msg.id) return
                    await gw.timetablesDelete({ id: msg.id })
                    await this.hooks.afterMutation({ reloadDraft: true })
                    return
                }
                case 'timezone.set': {
                    await this.hooks.onSetTimeZone(typeof msg.timeZone === 'string' ? msg.timeZone : '')
                    return
                }
                case 'timezone.promptCustom': {
                    await this.hooks.onPromptCustomTimeZone()
                    return
                }
                case 'file.openUti': {
                    if (!msg.activityId) return
                    await this.hooks.onOpenUtiFile(msg.activityId)
                    return
                }
                case 'file.openUtp': {
                    if (!msg.timetableId) return
                    await this.hooks.onOpenUtpFile(msg.timetableId)
                    return
                }
                default:
                    return
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            void vscode.window.showErrorMessage(`UniTime 操作失败：${message}`)
            await this.hooks.afterMutation()
        }
    }

    public dispose(): void {
        if (this.panel) {
            const p = this.panel
            this.panel = null
            p.dispose()
        }
    }
}
