import * as crypto from 'crypto'
import * as vscode from 'vscode'
import { createLabTasks } from '@uni/gateway-client'
import type {
    LabChangeSeriesReport,
    LabKernelSpec,
    LabKernelUpsertInput,
    LabNotebookDocument,
    LabTraceFilter,
    PtcLanguage,
    PtcSessionSummary,
    PtcVariableInfo,
} from '@uni/gateway-client'
import { gatewayClient, gatewayErrorMessage } from './gateway'
import {
    pinnedCell,
    buildTraceFilter,
    createEmptyNotebook,
    normalizeNotebookDocument,
    normalizeNotebookRelPath,
    type RawTraceFilterInput,
} from './labHelpers'
import { buildWorkbenchHtml } from './workbenchHtml'

export type WorkbenchTab = 'traces' | 'analytics' | 'notebook'

export interface OpenWorkbenchOptions {
    tab?: WorkbenchTab
    relPath?: string
    sessionId?: string
    kernelId?: string
}

const WORKBENCH_VIEW_TYPE = 'unilab.workbench'

let activePanel: vscode.WebviewPanel | null = null
let activeTab: WorkbenchTab = 'traces'
let activeFilter: LabTraceFilter = buildTraceFilter({})
let activeRelPath = ''
let activeNotebook: LabNotebookDocument | null = null
const cellJobs = new Map<string, string>()
let activeSessionId = 'unilab-default'
let activeKernelId = 'python-default'
let activeChangeSeriesDays: 7 | 14 | 30 = 14
let autoRefreshEnabled = true
let onMutatedCallback: (() => void) | null = null

export function setWorkbenchMutationListener(cb: () => void): void {
    onMutatedCallback = cb
}

export function isWorkbenchAutoRefreshEnabled(): boolean {
    return autoRefreshEnabled
}

async function loadStatePayload(panel: vscode.WebviewPanel, tabToApply?: WorkbenchTab): Promise<void> {
    const client = gatewayClient()
    try {
        await client.ping()
        const [tracesRes, analytics, changeSeries, notebooks, sessionsRes, kernelsRes] = await Promise.all([
            client.lab.listTraces(activeFilter).catch(() => ({ traces: [], total: 0 })),
            client.lab.analytics(activeFilter).catch(() => null),
            client.lab.analytics.changeSeries({ days: activeChangeSeriesDays }).catch(() => null as LabChangeSeriesReport | null),
            client.lab.listNotebooks().catch(() => []),
            client.ptc.listSessions().catch(() => ({ sessions: [] as PtcSessionSummary[], activeSessionIds: [] as string[] })),
            client.lab.kernels.list().catch(() => ({ kernels: [] as LabKernelSpec[] })),
        ])

        if (kernelsRes.kernels.length > 0 && !kernelsRes.kernels.some((k) => k.id === activeKernelId)) {
            activeKernelId = kernelsRes.kernels[0]!.id
        }

        if (activeRelPath && !activeNotebook) {
            try {
                activeNotebook = normalizeNotebookDocument(await client.lab.openNotebook({ relPath: activeRelPath }))
            } catch {
                activeNotebook = null
            }
        } else if (!activeRelPath && notebooks.length > 0 && !activeNotebook) {
            activeRelPath = notebooks[0]!.relPath
            try {
                activeNotebook = normalizeNotebookDocument(await client.lab.openNotebook({ relPath: activeRelPath }))
            } catch {
                activeNotebook = null
            }
        }

        const varsRes = await client.ptc
            .inspectVars({ sessionId: activeSessionId })
            .catch(() => ({ sessionId: activeSessionId, variables: [] as PtcVariableInfo[] }))

        await panel.webview.postMessage({
            type: 'state',
            connected: true,
            serverUrl: client.currentServerUrl,
            tab: tabToApply,
            traces: tracesRes.traces,
            totalTraces: tracesRes.total,
            analytics,
            changeSeries,
            changeSeriesDays: activeChangeSeriesDays,
            notebooks,
            relPath: activeRelPath,
            notebook: activeNotebook,
            sessions: sessionsRes.sessions,
            activeSessionId,
            kernels: kernelsRes.kernels,
            activeKernelId,
            variables: varsRes.variables,
        })
    } catch (err) {
        await panel.webview.postMessage({
            type: 'state',
            connected: false,
            serverUrl: client.currentServerUrl,
            tab: tabToApply,
            traces: [],
            totalTraces: 0,
            analytics: null,
            changeSeries: null,
            changeSeriesDays: activeChangeSeriesDays,
            notebooks: [],
            sessions: [],
            activeSessionId,
            kernels: [],
            activeKernelId,
            variables: [],
            error: gatewayErrorMessage(err),
        })
    }
}

export async function refreshOpenWorkbench(onlyTracesAndAnalytics = false): Promise<void> {
    if (!activePanel) return
    if (!onlyTracesAndAnalytics) {
        await loadStatePayload(activePanel)
        return
    }
    const client = gatewayClient()
    try {
        const [tracesRes, analytics, changeSeries] = await Promise.all([
            client.lab.listTraces(activeFilter),
            client.lab.analytics(activeFilter),
            client.lab.analytics.changeSeries({ days: activeChangeSeriesDays }).catch(() => null),
        ])
        await activePanel.webview.postMessage({
            type: 'traces',
            traces: tracesRes.traces,
            total: tracesRes.total,
        })
        await activePanel.webview.postMessage({
            type: 'analytics',
            report: analytics,
            changeSeries,
            changeSeriesDays: activeChangeSeriesDays,
        })
    } catch {
        // ignore transient refresh failure
    }
}

function registerWorkbenchPage(): void {
    const args: OpenWorkbenchOptions = { tab: activeTab }
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unilab.workbench',
            plugin: 'unilab',
            viewType: WORKBENCH_VIEW_TYPE,
            command: 'unilab.openWorkbench',
            args: [args],
            title: 'UniLab Workbench',
        })
        .catch(() => {})
}

function unregisterWorkbenchPage(): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unilab.workbench',
        })
        .catch(() => {})
}

export async function openUniLabWorkbench(options?: OpenWorkbenchOptions): Promise<void> {
    if (options?.tab) {
        activeTab = options.tab
    }
    if (options?.sessionId) {
        activeSessionId = options.sessionId
    }
    if (options?.kernelId) {
        activeKernelId = options.kernelId
    }
    if (options?.relPath) {
        activeRelPath = options.relPath
        try {
            activeNotebook = normalizeNotebookDocument(
                await gatewayClient().lab.openNotebook({ relPath: options.relPath }),
            )
        } catch {
            activeNotebook = null
        }
    }

    if (activePanel) {
        activePanel.reveal(activePanel.viewColumn ?? vscode.ViewColumn.One)
        registerWorkbenchPage()
        await loadStatePayload(activePanel, options?.tab ?? activeTab)
        return
    }

    const panel = vscode.window.createWebviewPanel(
        WORKBENCH_VIEW_TYPE,
        'UniLab Workbench',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    activePanel = panel
    registerWorkbenchPage()

    panel.onDidDispose(() => {
        if (activePanel === panel) {
            activePanel = null
            unregisterWorkbenchPage()
        }
    })

    panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        const client = gatewayClient()
        try {
            switch (type) {
                case 'ready': {
                    await loadStatePayload(panel, activeTab)
                    break
                }
                case 'refresh': {
                    await loadStatePayload(panel)
                    break
                }
                case 'tabChanged': {
                    const t = msg.tab
                    if (t === 'traces' || t === 'analytics' || t === 'notebook') {
                        activeTab = t
                        registerWorkbenchPage()
                    }
                    break
                }
                case 'setAutoRefresh': {
                    autoRefreshEnabled = Boolean(msg.enabled)
                    break
                }
                case 'loadTraces': {
                    activeFilter = buildTraceFilter((msg.filter as RawTraceFilterInput) ?? {})
                    const res = await client.lab.listTraces(activeFilter)
                    await panel.webview.postMessage({ type: 'traces', traces: res.traces, total: res.total })
                    break
                }
                case 'clearTraces': {
                    const picked = await vscode.window.showWarningMessage(
                        'Clear filtered UniLab tool-call traces on UniGateway?',
                        { modal: true },
                        'Clear Traces',
                    )
                    if (picked !== 'Clear Traces') break
                    activeFilter = buildTraceFilter((msg.filter as RawTraceFilterInput) ?? {})
                    const res = await client.lab.clearTraces(activeFilter)
                    onMutatedCallback?.()
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Cleared ${res.deleted} trace(s).`,
                    })
                    break
                }
                case 'exportTracesNotebook': {
                    activeFilter = buildTraceFilter((msg.filter as RawTraceFilterInput) ?? {})
                    const res = await client.lab.exportTracesAsNotebook({
                        source: activeFilter.source,
                        agentName: activeFilter.agentName,
                        target: 'workspace',
                    })
                    onMutatedCallback?.()
                    const notebooks = await client.lab.listNotebooks().catch(() => [])
                    activeRelPath = res.outRelPath
                    activeNotebook = normalizeNotebookDocument(
                        await client.lab.openNotebook({ relPath: res.outRelPath }),
                    )
                    await panel.webview.postMessage({
                        type: 'notebookOpened',
                        relPath: res.outRelPath,
                        notebook: activeNotebook,
                        notebooks,
                    })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Exported ${res.traceCount} trace(s) to ${String(res.outRelPath).split(/[\\/]/).pop()}`,
                    })
                    break
                }
                case 'loadAnalytics': {
                    activeFilter = buildTraceFilter((msg.filter as RawTraceFilterInput) ?? {})
                    const [report, changeSeries] = await Promise.all([
                        client.lab.analytics(activeFilter),
                        client.lab.analytics.changeSeries({ days: activeChangeSeriesDays }).catch(() => null),
                    ])
                    await panel.webview.postMessage({
                        type: 'analytics',
                        report,
                        changeSeries,
                        changeSeriesDays: activeChangeSeriesDays,
                    })
                    break
                }
                case 'loadChangeSeries': {
                    const rawDays = Number(msg.days)
                    activeChangeSeriesDays = rawDays === 7 || rawDays === 30 ? rawDays : 14
                    const changeSeries = await client.lab.analytics.changeSeries({ days: activeChangeSeriesDays })
                    await panel.webview.postMessage({
                        type: 'changeSeries',
                        changeSeries,
                        changeSeriesDays: activeChangeSeriesDays,
                    })
                    break
                }
                case 'selectKernel': {
                    if (typeof msg.kernelId === 'string' && msg.kernelId.trim()) {
                        activeKernelId = msg.kernelId.trim()
                    }
                    break
                }
                case 'upsertKernel': {
                    const rawKernel = msg.kernel as (LabKernelUpsertInput & { enabled?: boolean }) | undefined
                    if (!rawKernel || typeof rawKernel !== 'object') break
                    const enabledFlag = rawKernel.enabled === false ? false : true
                    const mergedEnv: Record<string, string> = {
                        ...(rawKernel.env ?? {}),
                        __UNILAB_ENABLED__: enabledFlag ? 'true' : 'false',
                    }
                    const payload: LabKernelUpsertInput & { enabled?: boolean } = {
                        ...rawKernel,
                        enabled: enabledFlag,
                        env: mergedEnv,
                    }
                    const saved = await client.lab.kernels.upsert(payload)
                    activeKernelId = saved.kernel.id
                    const { kernels } = await client.lab.kernels.list()
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'kernels',
                        kernels,
                        activeKernelId,
                        notice: `Kernel saved: ${saved.kernel.name}`,
                    })
                    break
                }
                case 'deleteKernel': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) break
                    await client.lab.kernels.delete({ id })
                    const { kernels } = await client.lab.kernels.list()
                    if (activeKernelId === id) {
                        activeKernelId = kernels[0]?.id ?? 'python-default'
                    }
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'kernels',
                        kernels,
                        activeKernelId,
                        notice: `Kernel deleted: ${id}`,
                    })
                    break
                }
                case 'openNotebook': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : ''
                    if (!relPath) break
                    activeRelPath = relPath
                    activeNotebook = normalizeNotebookDocument(await client.lab.openNotebook({ relPath }))
                    const notebooks = await client.lab.listNotebooks().catch(() => [])
                    await panel.webview.postMessage({
                        type: 'notebookOpened',
                        relPath,
                        notebook: activeNotebook,
                        notebooks,
                    })
                    break
                }
                case 'createNotebook': {
                    const relPath = normalizeNotebookRelPath(typeof msg.relPath === 'string' ? msg.relPath : '')
                    const lang = (msg.language === 'node' || msg.language === 'bash' ? msg.language : 'python') as PtcLanguage
                    const nb = createEmptyNotebook(relPath.replace(/\.ipynb$/i, ''), lang)
                    const saved = await client.lab.saveNotebook({ relPath, notebook: nb })
                    activeRelPath = saved.relPath
                    activeNotebook = normalizeNotebookDocument(saved.notebook)
                    const notebooks = await client.lab.listNotebooks().catch(() => [])
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'notebookOpened',
                        relPath: saved.relPath,
                        notebook: activeNotebook,
                        notebooks,
                    })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Created ${String(saved.relPath).split(/[\\/]/).pop()}`,
                    })
                    break
                }
                case 'saveNotebook': {
                    const rawNb = msg.notebook as LabNotebookDocument | undefined
                    if (!rawNb) break
                    let relPath = typeof msg.relPath === 'string' && msg.relPath.trim() ? msg.relPath.trim() : activeRelPath
                    if (!relPath) {
                        const input = await vscode.window.showInputBox({
                            prompt: 'Enter notebook relative path (.ipynb)',
                            value: 'notebooks/unilab.ipynb',
                        })
                        if (!input) break
                        relPath = normalizeNotebookRelPath(input)
                    }
                    const saved = await client.lab.saveNotebook({
                        relPath,
                        notebook: normalizeNotebookDocument(rawNb),
                    })
                    activeRelPath = saved.relPath
                    activeNotebook = normalizeNotebookDocument(saved.notebook)
                    const notebooks = await client.lab.listNotebooks().catch(() => [])
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'notebookSaved',
                        relPath: saved.relPath,
                        notebook: activeNotebook,
                        notebooks,
                    })
                    break
                }
                case 'cancelCell':
                case 'checkCell':
                case 'executeCell': {
                    const index = Number(msg.cellIndex)
                    if (!Number.isSafeInteger(index) || index < 0 || msg.relPath !== activeRelPath) {
                        throw new Error('Reload this notebook before running.')
                    }
                    const cell = activeNotebook?.cells[index]
                    const ref = pinnedCell(cell)
                    const {projectId, tensorId, elementId, revision} = ref
                    const key = JSON.stringify([activeRelPath, projectId, tensorId, elementId, revision])
                    const tasks = createLabTasks({call: ({ns, method, params}) => client.call(ns, method, params)})
                    let operationId = cellJobs.get(key)
                    if (!operationId && type === 'checkCell') {
                        operationId = (await vscode.window.showInputBox({prompt:'Reconnect using the operation ID'}))?.trim()
                    }
                    if (type === 'executeCell' && !operationId) {
                        const selected = await client.call<{valueJson:string}>('abstract.tensor', 'resolve',
                            {tensorId, elementId, revision})
                        const medium = JSON.parse(selected.valueJson)
                        if (medium?.type !== 'text' || medium.value !== cell?.source) {
                            throw new Error('This code differs from the approved revision. Relink it before running.')
                        }
                        operationId = cellJobs.get(key) ?? crypto.randomUUID()
                        cellJobs.set(key, operationId)
                    }
                    if (!operationId) throw new Error('No cell operation is attached.')
                    const job = type === 'executeCell' ? await tasks.submit({...ref, operationId}) :
                        type === 'cancelCell' ? await tasks.cancel(operationId) : await tasks.status(operationId)
                    let text = job.status + (job.reason ? ' (' + job.reason + ')' : '') + ' · ' + operationId
                    if (job.status === 'committed') {
                        const result = await tasks.result({operationId, projectId})
                        if (result.status !== 'committed' || result.tensorId !== tensorId ||
                            result.elementId !== elementId || result.revision !== revision) {
                            throw new Error('No committed result matches this revision.')
                        }
                        text += ' · ' + result.stdout + result.stderr
                        cellJobs.set(key, operationId)
                    }
                    await panel.webview.postMessage({type:'notice', text, isError:job.status==='rejected'})
                    break
                }
                case 'inspectVars': {
                    const sessionId = typeof msg.sessionId === 'string' && msg.sessionId ? msg.sessionId : activeSessionId
                    activeSessionId = sessionId
                    const [sessionsRes, varsRes] = await Promise.all([
                        client.ptc.listSessions().catch(() => ({ sessions: [] as PtcSessionSummary[], activeSessionIds: [] as string[] })),
                        client.ptc.inspectVars({ sessionId }),
                    ])
                    await panel.webview.postMessage({
                        type: 'variables',
                        sessionId: varsRes.sessionId || sessionId,
                        variables: varsRes.variables,
                        sessions: sessionsRes.sessions,
                    })
                    break
                }
                case 'resetSession': {
                    const sessionId = typeof msg.sessionId === 'string' && msg.sessionId ? msg.sessionId : activeSessionId
                    await client.ptc.resetSession({ sessionId })
                    const [sessionsRes, varsRes] = await Promise.all([
                        client.ptc.listSessions().catch(() => ({ sessions: [] as PtcSessionSummary[], activeSessionIds: [] as string[] })),
                        client.ptc.inspectVars({ sessionId }).catch(() => ({ sessionId, variables: [] as PtcVariableInfo[] })),
                    ])
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'variables',
                        sessionId,
                        variables: varsRes.variables,
                        sessions: sessionsRes.sessions,
                    })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Session reset: ${sessionId}`,
                    })
                    break
                }
                case 'closeSession': {
                    const sessionId = typeof msg.sessionId === 'string' && msg.sessionId ? msg.sessionId : activeSessionId
                    await client.ptc.closeSession({ sessionId })
                    const sessionsRes = await client.ptc.listSessions().catch(() => ({ sessions: [] as PtcSessionSummary[], activeSessionIds: [] as string[] }))
                    if (sessionsRes.sessions.length > 0 && sessionId === activeSessionId) {
                        activeSessionId = sessionsRes.sessions[0]!.sessionId
                    }
                    onMutatedCallback?.()
                    await panel.webview.postMessage({
                        type: 'variables',
                        sessionId: activeSessionId,
                        variables: [],
                        sessions: sessionsRes.sessions,
                    })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `Session closed: ${sessionId}`,
                    })
                    break
                }
            }
        } catch (err) {
            await panel.webview.postMessage({
                type: 'notice',
                text: gatewayErrorMessage(err),
                isError: true,
            })
        }
    })

    const nonce = crypto.randomBytes(16).toString('hex')
    panel.webview.html = buildWorkbenchHtml(nonce, panel.webview.cspSource)
}
