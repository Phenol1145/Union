import * as crypto from 'crypto'
import * as vscode from 'vscode'
import type {
    ManagerBakeKind,
    ManagerBlockingChainResult,
    ManagerBurndownReport,
    ManagerComment,
    ManagerCycle,
    ManagerCycleStatus,
    ManagerIssue,
    ManagerIssueType,
    ManagerLinksGraphResult,
    ManagerMilestone,
    ManagerMilestoneStatus,
    ManagerModule,
    ManagerModuleStatus,
    ManagerModuleSummary,
    ManagerPlaneStatusResult,
    ManagerPriority,
    ManagerProject,
    ManagerStateGroup,
} from '@uni/gateway-client'
import {
    fetchAgentAssigneeOptions,
    fetchProjectClosures,
    fetchProjectProfile,
    gatewayClient,
    gatewayErrorMessage,
    initProjectClosureViaGateway,
    syncProjectProfile,
    unlinkProjectWorkspaceFolder,
    type ProjectClosureSummary,
    type UniAgentOption,
    type UniManagerProjectProfile,
    type UniManagerWorkspaceFolderRef,
} from './gateway'
import {
    buildBulkUpdatePatch,
    matchProjectByWorkspaceDir,
    normalizeWorkspaceFolderRefs,
    type RawBulkPatchInput,
} from './managerHelpers'
import { buildWorkbenchHtml } from './workbenchHtml'

export type WorkbenchTab = 'kanban' | 'list' | 'cycles' | 'roadmap'

export interface OpenWorkbenchOptions {
    tab?: WorkbenchTab
    projectKey?: string
    issueIdentifier?: string
}

const WORKBENCH_VIEW_TYPE = 'unimanager.workbench'

let activePanel: vscode.WebviewPanel | null = null
let activeTab: WorkbenchTab = 'kanban'
let activeProjectKey = ''
let activeCycleId = ''
let activeIssueIdentifier = ''
let onMutatedCallback: ((projectKey?: string) => void) | null = null

export function setWorkbenchMutationListener(cb: (projectKey?: string) => void): void {
    onMutatedCallback = cb
}

export function getActiveProjectKey(): string {
    return activeProjectKey
}

export function setActiveProjectKey(projectKey: string): void {
    activeProjectKey = projectKey
}

async function loadIssueDetailPayload(
    issueIdOrIdentifier: string,
): Promise<{
    issue: ManagerIssue | null
    comments: ManagerComment[]
    graph: ManagerLinksGraphResult | null
    blocking: ManagerBlockingChainResult | null
}> {
    const c = gatewayClient()
    const [issue, comments, graph, blocking] = await Promise.all([
        c.manager.issueGet({ idOrIdentifier: issueIdOrIdentifier }).catch(() => null),
        c.manager.commentList({ issueIdOrIdentifier }).catch(() => [] as ManagerComment[]),
        c.manager.linkGraph({ idOrPtr: `manager://issue/${issueIdOrIdentifier}` }).catch(() => null),
        c.manager.blockingChain({ issueIdOrPtr: `manager://issue/${issueIdOrIdentifier}` }).catch(() => null),
    ])
    return { issue, comments, graph, blocking }
}

async function loadStatePayload(panel: vscode.WebviewPanel, tabToApply?: WorkbenchTab): Promise<void> {
    const client = gatewayClient()
    try {
        await client.ping()
        const [projects, health, planeStatus, agentOptions] = await Promise.all([
            client.manager.projectList().catch(() => [] as ManagerProject[]),
            client.manager.health().catch(() => null),
            client.manager.planeStatus().catch(() => null as ManagerPlaneStatusResult | null),
            fetchAgentAssigneeOptions(client).catch(() => [] as UniAgentOption[]),
        ])

        const selectedProject =
            (activeProjectKey ? projects.find((p) => p.key === activeProjectKey) : undefined) ??
            projects[0] ??
            null
        const activeProjectId = selectedProject?.id ?? ''
        activeProjectKey = selectedProject?.key ?? ''

        let issues: ManagerIssue[] = []
        let cycles: ManagerCycle[] = []
        let modules: ManagerModule[] = []
        let milestones: ManagerMilestone[] = []
        let burndown: ManagerBurndownReport | null = null
        let activeProfile: UniManagerProjectProfile | null = null
        let activeProfilePath: string | null = null
        let workspaceFolders: UniManagerWorkspaceFolderRef[] = []
        let projectClosures: ProjectClosureSummary[] = []
        const moduleSummaries: Record<string, ManagerModuleSummary> = {}

        if (selectedProject) {
            const [issuesRes, cyclesRes, modulesRes, milestonesRes, profileRes] = await Promise.all([
                client.manager.issueList({ projectKey: selectedProject.key }).catch(() => [] as ManagerIssue[]),
                client.manager.cycleList({ projectKey: selectedProject.key }).catch(() => [] as ManagerCycle[]),
                client.manager.moduleList({ projectKey: selectedProject.key }).catch(() => [] as ManagerModule[]),
                client.manager.milestoneList({ projectKey: selectedProject.key }).catch(() => [] as ManagerMilestone[]),
                fetchProjectProfile({ projectId: selectedProject.id, identifier: selectedProject.key }, client),
            ])
            issues = issuesRes
            cycles = cyclesRes
            modules = modulesRes
            milestones = milestonesRes
            activeProfile = profileRes.profile
            activeProfilePath = profileRes.filePath
            workspaceFolders = normalizeWorkspaceFolderRefs(profileRes.profile?.workspaceFolders)

            const closureDirs: string[] = workspaceFolders
                .map((f) => f.absPath || '')
                .filter(Boolean)
            const openWsDir = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath
            if (openWsDir && activeProfile) {
                const matchedWs = matchProjectByWorkspaceDir([selectedProject], [activeProfile], openWsDir)
                if (matchedWs) {
                    closureDirs.push(openWsDir)
                }
            }

            const targetCycle =
                (activeCycleId ? cycles.find((c) => c.id === activeCycleId) : undefined) ??
                cycles.find((c) => c.status === 'active') ??
                cycles[0] ??
                null
            activeCycleId = targetCycle?.id ?? ''

            const [burndownRes, closuresRes] = await Promise.all([
                targetCycle
                    ? client.manager.cycleBurndown({ cycleId: targetCycle.id }).catch(() => null)
                    : Promise.resolve(null),
                fetchProjectClosures(closureDirs, client).catch(() => [] as ProjectClosureSummary[]),
                Promise.all(
                    modules.map(async (m) => {
                        const summary = await client.manager.moduleSummary({ moduleId: m.id }).catch(() => null)
                        if (summary) moduleSummaries[m.id] = summary
                    }),
                ),
            ])
            burndown = burndownRes
            projectClosures = closuresRes
        }

        let selectedIssueDetail: Awaited<ReturnType<typeof loadIssueDetailPayload>> | null = null
        if (activeIssueIdentifier && issues.some((it) => it.identifier === activeIssueIdentifier)) {
            selectedIssueDetail = await loadIssueDetailPayload(activeIssueIdentifier)
        } else {
            activeIssueIdentifier = ''
        }

        await panel.webview.postMessage({
            type: 'state',
            connected: true,
            serverUrl: client.currentServerUrl,
            tab: tabToApply,
            health,
            planeStatus,
            projects,
            activeProjectId,
            activeProjectKey,
            activeProfile,
            activeProfilePath,
            workspaceFolders,
            projectClosures,
            issues,
            cycles,
            activeCycleId,
            burndown,
            modules,
            moduleSummaries,
            milestones,
            agentOptions,
            selectedIssueDetail,
        })
    } catch (err) {
        await panel.webview.postMessage({
            type: 'state',
            connected: false,
            serverUrl: client.currentServerUrl,
            tab: tabToApply,
            projects: [],
            activeProjectId: '',
            activeProjectKey,
            activeProfile: null,
            activeProfilePath: null,
            workspaceFolders: [],
            projectClosures: [],
            issues: [],
            cycles: [],
            activeCycleId: '',
            burndown: null,
            modules: [],
            moduleSummaries: {},
            milestones: [],
            agentOptions: [],
            selectedIssueDetail: null,
            error: gatewayErrorMessage(err),
        })
    }
}

export async function refreshOpenWorkbench(projectKey?: string): Promise<void> {
    if (projectKey) {
        activeProjectKey = projectKey
    }
    if (!activePanel) return
    await loadStatePayload(activePanel)
}

function registerWorkbenchPage(): void {
    const args: OpenWorkbenchOptions = {
        tab: activeTab,
        ...(activeProjectKey ? { projectKey: activeProjectKey } : {}),
    }
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unimanager.workbench',
            plugin: 'unimanager',
            viewType: WORKBENCH_VIEW_TYPE,
            command: 'unimanager.openWorkbench',
            args: [args],
            title: 'UniManager Workbench',
        })
        .catch(() => {})
}

function unregisterWorkbenchPage(): void {
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unimanager.workbench',
        })
        .catch(() => {})
}

export async function openUniManagerWorkbench(options?: OpenWorkbenchOptions): Promise<void> {
    if (options?.tab) activeTab = options.tab
    if (options?.projectKey) activeProjectKey = options.projectKey
    if (options?.issueIdentifier) activeIssueIdentifier = options.issueIdentifier

    if (activePanel) {
        activePanel.reveal(activePanel.viewColumn ?? vscode.ViewColumn.One)
        registerWorkbenchPage()
        await loadStatePayload(activePanel, options?.tab ?? activeTab)
        return
    }

    const panel = vscode.window.createWebviewPanel(
        WORKBENCH_VIEW_TYPE,
        'UniManager Workbench',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    activePanel = panel
    registerWorkbenchPage()
    const nonce = crypto.randomBytes(16).toString('hex')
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
                    if (t === 'kanban' || t === 'list' || t === 'cycles' || t === 'roadmap') {
                        activeTab = t
                        registerWorkbenchPage()
                    }
                    break
                }
                case 'selectProject': {
                    const key = typeof msg.projectKey === 'string' ? msg.projectKey.trim() : ''
                    if (key) {
                        activeProjectKey = key
                        activeCycleId = ''
                        activeIssueIdentifier = ''
                        registerWorkbenchPage()
                        onMutatedCallback?.(activeProjectKey)
                        await loadStatePayload(panel)
                    }
                    break
                }
                case 'createProject': {
                    const key = typeof msg.key === 'string' ? msg.key.trim().toUpperCase() : ''
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    const description = typeof msg.description === 'string' ? msg.description.trim() : ''
                    if (!key || !name) return
                    const created = await client.manager.projectCreate({ key, name, description })
                    activeProjectKey = created.key
                    activeCycleId = ''
                    activeIssueIdentifier = ''
                    registerWorkbenchPage()
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Created project ${created.key}` })
                    break
                }
                case 'createIssue': {
                    let projectIdOrKey =
                        (typeof msg.projectKey === 'string' && msg.projectKey.trim()) || activeProjectKey
                    const title = typeof msg.title === 'string' ? msg.title.trim() : ''
                    if (!title) return
                    if (!projectIdOrKey) {
                        const projects = await client.manager.projectList().catch(() => [] as ManagerProject[])
                        projectIdOrKey = projects[0]?.key || ''
                    }
                    if (!projectIdOrKey) {
                        await panel.webview.postMessage({
                            type: 'error',
                            message: '请先创建一个项目后再新建任务',
                        })
                        return
                    }
                    activeProjectKey = projectIdOrKey
                    const issue = await client.manager.issueCreate({
                        projectIdOrKey,
                        title,
                        descriptionMd: typeof msg.descriptionMd === 'string' ? msg.descriptionMd : undefined,
                        stateGroup: typeof msg.stateGroup === 'string' ? (msg.stateGroup as ManagerStateGroup) : undefined,
                        stateName: typeof msg.stateName === 'string' ? msg.stateName : undefined,
                        priority: typeof msg.priority === 'string' ? (msg.priority as ManagerPriority) : undefined,
                        issueType: typeof msg.issueType === 'string' && msg.issueType ? (msg.issueType as ManagerIssueType) : undefined,
                        cycleId: typeof msg.cycleId === 'string' && msg.cycleId ? msg.cycleId : undefined,
                        moduleId: typeof msg.moduleId === 'string' && msg.moduleId ? msg.moduleId : undefined,
                        milestoneId: typeof msg.milestoneId === 'string' && msg.milestoneId ? msg.milestoneId : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Created issue ${issue.identifier}` })
                    break
                }
                case 'updateIssue': {
                    const idOrIdentifier = typeof msg.idOrIdentifier === 'string' ? msg.idOrIdentifier.trim() : ''
                    if (!idOrIdentifier) return
                    const patch = (msg.patch && typeof msg.patch === 'object') ? (msg.patch as Record<string, unknown>) : {}
                    const updated = await client.manager.issueUpdate({
                        idOrIdentifier,
                        title: typeof patch.title === 'string' ? patch.title : undefined,
                        descriptionMd: typeof patch.descriptionMd === 'string' ? patch.descriptionMd : undefined,
                        stateGroup: typeof patch.stateGroup === 'string' ? (patch.stateGroup as ManagerStateGroup) : undefined,
                        stateName: typeof patch.stateName === 'string' ? patch.stateName : undefined,
                        priority: typeof patch.priority === 'string' ? (patch.priority as ManagerPriority) : undefined,
                        issueType: typeof patch.issueType === 'string' && patch.issueType ? (patch.issueType as ManagerIssueType) : undefined,
                        labels: Array.isArray(patch.labels) ? patch.labels.map(String) : undefined,
                        assigneeRefs: Array.isArray(patch.assigneeRefs) ? patch.assigneeRefs.map(String) : undefined,
                        estimatePoints: patch.estimatePoints === null ? null : typeof patch.estimatePoints === 'number' ? patch.estimatePoints : undefined,
                        startDate: patch.startDate === null ? null : typeof patch.startDate === 'string' ? patch.startDate : undefined,
                        dueDate: patch.dueDate === null ? null : typeof patch.dueDate === 'string' ? patch.dueDate : undefined,
                        parentIssueId: patch.parentIssueId === null ? null : typeof patch.parentIssueId === 'string' ? patch.parentIssueId : undefined,
                        cycleId: patch.cycleId === null ? null : typeof patch.cycleId === 'string' ? patch.cycleId : undefined,
                        moduleId: patch.moduleId === null ? null : typeof patch.moduleId === 'string' ? patch.moduleId : undefined,
                        milestoneId: patch.milestoneId === null ? null : typeof patch.milestoneId === 'string' ? patch.milestoneId : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Updated ${updated.identifier}` })
                    break
                }
                case 'deleteIssue': {
                    const idOrIdentifier = typeof msg.idOrIdentifier === 'string' ? msg.idOrIdentifier.trim() : ''
                    if (!idOrIdentifier) return
                    await client.manager.issueDelete({ idOrIdentifier })
                    if (activeIssueIdentifier === idOrIdentifier) activeIssueIdentifier = ''
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Deleted ${idOrIdentifier}` })
                    break
                }
                case 'bulkUpdateIssues': {
                    const ids = Array.isArray(msg.issueIdsOrIdentifiers) ? msg.issueIdsOrIdentifiers.map(String).filter(Boolean) : []
                    if (ids.length === 0) return
                    const patch = buildBulkUpdatePatch((msg.patch || {}) as RawBulkPatchInput)
                    const res = await client.manager.issueBulkUpdate({
                        issueIdsOrIdentifiers: ids,
                        patch,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Bulk updated ${res.updatedCount} issue(s)` })
                    break
                }
                case 'loadIssueDetail': {
                    const idOrIdentifier = typeof msg.idOrIdentifier === 'string' ? msg.idOrIdentifier.trim() : ''
                    if (!idOrIdentifier) return
                    activeIssueIdentifier = idOrIdentifier
                    const detail = await loadIssueDetailPayload(idOrIdentifier)
                    await panel.webview.postMessage({ type: 'issueDetail', detail })
                    break
                }
                case 'closeIssueDetail': {
                    activeIssueIdentifier = ''
                    break
                }
                case 'addComment': {
                    const idOrIdentifier = typeof msg.issueIdOrIdentifier === 'string' ? msg.issueIdOrIdentifier.trim() : ''
                    const bodyMd = typeof msg.bodyMd === 'string' ? msg.bodyMd.trim() : ''
                    if (!idOrIdentifier || !bodyMd) return
                    await client.manager.commentAdd({
                        issueIdOrIdentifier: idOrIdentifier,
                        authorRef: typeof msg.authorRef === 'string' && msg.authorRef.trim() ? msg.authorRef.trim() : 'human:vscode',
                        bodyMd,
                    })
                    const detail = await loadIssueDetailPayload(idOrIdentifier)
                    await panel.webview.postMessage({ type: 'issueDetail', detail })
                    break
                }
                case 'addLink': {
                    const src = typeof msg.srcIdOrAlias === 'string' ? msg.srcIdOrAlias.trim() : ''
                    const dst = typeof msg.dstIdOrAlias === 'string' ? msg.dstIdOrAlias.trim() : ''
                    const relType = typeof msg.relType === 'string' ? msg.relType.trim() : 'BLOCKS'
                    const detailTarget = typeof msg.issueIdOrIdentifier === 'string' ? msg.issueIdOrIdentifier.trim() : ''
                    if (!src || !dst) return
                    await client.manager.linkAdd({
                        srcIdOrAlias: src.startsWith('manager://') || src.startsWith('ptr:') ? src : `manager://issue/${src}`,
                        dstIdOrAlias: dst.startsWith('manager://') || dst.startsWith('ptr:') ? dst : `manager://issue/${dst}`,
                        relType,
                    })
                    if (detailTarget) {
                        const detail = await loadIssueDetailPayload(detailTarget)
                        await panel.webview.postMessage({ type: 'issueDetail', detail })
                    }
                    await panel.webview.postMessage({ type: 'notice', message: `Link added (${relType})` })
                    break
                }
                case 'removeLink': {
                    const linkId = typeof msg.linkId === 'string' ? msg.linkId.trim() : ''
                    const detailTarget = typeof msg.issueIdOrIdentifier === 'string' ? msg.issueIdOrIdentifier.trim() : ''
                    if (!linkId) return
                    await client.manager.linkRemove({ linkId })
                    if (detailTarget) {
                        const detail = await loadIssueDetailPayload(detailTarget)
                        await panel.webview.postMessage({ type: 'issueDetail', detail })
                    }
                    await panel.webview.postMessage({ type: 'notice', message: 'Link removed' })
                    break
                }
                case 'dispatchAgent': {
                    const issueIdOrIdentifier = typeof msg.issueIdOrIdentifier === 'string' ? msg.issueIdOrIdentifier.trim() : ''
                    if (!issueIdOrIdentifier) return
                    const res = await client.manager.agentDispatch({
                        issueIdOrIdentifier,
                        agentRef: typeof msg.agentRef === 'string' && msg.agentRef.trim() ? msg.agentRef.trim() : undefined,
                        instructions: typeof msg.instructions === 'string' && msg.instructions.trim() ? msg.instructions.trim() : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    const detail = await loadIssueDetailPayload(issueIdOrIdentifier)
                    await panel.webview.postMessage({ type: 'issueDetail', detail })
                    await panel.webview.postMessage({
                        type: 'notice',
                        message: `Dispatched ${issueIdOrIdentifier} to UniAgents (${res.outcome || (res.dispatched ? 'dispatched' : 'queued')})`,
                    })
                    break
                }
                case 'createCycle': {
                    const projectIdOrKey = activeProjectKey
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    const startDate = typeof msg.startDate === 'string' ? msg.startDate.trim() : ''
                    const endDate = typeof msg.endDate === 'string' ? msg.endDate.trim() : ''
                    if (!projectIdOrKey || !name || !startDate || !endDate) return
                    const cy = await client.manager.cycleCreate({
                        projectIdOrKey,
                        name,
                        goal: typeof msg.goal === 'string' ? msg.goal.trim() : undefined,
                        startDate,
                        endDate,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerCycleStatus) : undefined,
                    })
                    activeCycleId = cy.id
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Created cycle ${cy.name}` })
                    break
                }
                case 'updateCycle': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) return
                    const cy = await client.manager.cycleUpdate({
                        id,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerCycleStatus) : undefined,
                    })
                    activeCycleId = cy.id
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Updated cycle ${cy.name} -> ${cy.status}` })
                    break
                }
                case 'selectCycle': {
                    const cycleId = typeof msg.cycleId === 'string' ? msg.cycleId.trim() : ''
                    if (!cycleId) return
                    activeCycleId = cycleId
                    const burndown = await client.manager.cycleBurndown({ cycleId })
                    await panel.webview.postMessage({ type: 'burndown', cycleId, burndown })
                    break
                }
                case 'loadBlockingChain': {
                    const target = typeof msg.issueIdOrIdentifier === 'string' ? msg.issueIdOrIdentifier.trim() : ''
                    if (!target) return
                    const chain = await client.manager.blockingChain({
                        issueIdOrPtr: target.startsWith('manager://') || target.startsWith('ptr:') ? target : `manager://issue/${target}`,
                    })
                    await panel.webview.postMessage({ type: 'blockingChain', target, chain })
                    break
                }
                case 'createModule': {
                    const projectIdOrKey = activeProjectKey
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    if (!projectIdOrKey || !name) return
                    const mod = await client.manager.moduleCreate({
                        projectIdOrKey,
                        name,
                        description: typeof msg.description === 'string' ? msg.description.trim() : undefined,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerModuleStatus) : undefined,
                        startDate: typeof msg.startDate === 'string' && msg.startDate ? msg.startDate : null,
                        targetDate: typeof msg.targetDate === 'string' && msg.targetDate ? msg.targetDate : null,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Created module ${mod.name}` })
                    break
                }
                case 'updateModule': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) return
                    const mod = await client.manager.moduleUpdate({
                        id,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerModuleStatus) : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Module ${mod.name} -> ${mod.status}` })
                    break
                }
                case 'createMilestone': {
                    const projectIdOrKey = activeProjectKey
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    if (!projectIdOrKey || !name) return
                    const ms = await client.manager.milestoneCreate({
                        projectIdOrKey,
                        name,
                        targetDate: typeof msg.targetDate === 'string' && msg.targetDate ? msg.targetDate : null,
                        gateCriteria: typeof msg.gateCriteria === 'string' ? msg.gateCriteria.trim() : undefined,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerMilestoneStatus) : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Created milestone ${ms.name}` })
                    break
                }
                case 'updateMilestone': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) return
                    const ms = await client.manager.milestoneUpdate({
                        id,
                        status: typeof msg.status === 'string' ? (msg.status as ManagerMilestoneStatus) : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `Milestone ${ms.name} -> ${ms.status}` })
                    break
                }
                case 'bakeProduct': {
                    const projectIdOrKey = activeProjectKey
                    const kind = (typeof msg.kind === 'string' ? msg.kind : 'report') as ManagerBakeKind
                    if (!projectIdOrKey) return
                    const res = await client.manager.bake({
                        projectIdOrKey,
                        kind,
                        cycleId: typeof msg.cycleId === 'string' && msg.cycleId ? msg.cycleId : undefined,
                    })
                    const fullPaths = res.files.map((f) => f.outRelPath)
                    const names = fullPaths.map((f) => f.split(/[\\/]/).pop() || f).join(', ')
                    await panel.webview.postMessage({
                        type: 'bakeResult',
                        result: res,
                        message: `Baked ${res.kind}: ${names}`,
                        paths: fullPaths,
                    })
                    break
                }
                case 'planeConfigure': {
                    const baseUrl = typeof msg.baseUrl === 'string' ? msg.baseUrl.trim() : ''
                    const workspaceSlug = typeof msg.workspaceSlug === 'string' ? msg.workspaceSlug.trim() : ''
                    const apiToken = typeof msg.apiToken === 'string' ? msg.apiToken.trim() : ''
                    if (!baseUrl || !workspaceSlug || !apiToken) return
                    const status = await client.manager.planeConfigure({
                        baseUrl,
                        workspaceSlug,
                        apiToken,
                        webhookSecret: typeof msg.webhookSecret === 'string' && msg.webhookSecret.trim() ? msg.webhookSecret.trim() : undefined,
                        defaultProjectId: typeof msg.defaultProjectId === 'string' && msg.defaultProjectId.trim() ? msg.defaultProjectId.trim() : undefined,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'planeStatus', status, message: 'Plane bridge saved' })
                    break
                }
                case 'planeStatus': {
                    const status = await client.manager.planeStatus({ checkRemote: true })
                    await panel.webview.postMessage({ type: 'planeStatus', status })
                    break
                }
                case 'planeSync': {
                    const direction = (msg.direction === 'pull' || msg.direction === 'push' || msg.direction === 'bidi')
                        ? msg.direction
                        : 'bidi'
                    const res = await client.manager.planeSync({
                        projectKey: activeProjectKey || undefined,
                        direction,
                    })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({
                        type: 'planeSyncResult',
                        result: res,
                        message: `Plane sync (${res.direction}): ${res.pulledCount} pulled, ${res.pushedCount} pushed, ${res.conflicts.length} conflicts`,
                    })
                    break
                }
                case 'openProfileFile': {
                    await vscode.commands.executeCommand('unimanager.openProfileFile', {
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : activeProjectKey,
                    })
                    break
                }
                case 'syncProfileFile': {
                    const projectId = typeof msg.projectId === 'string' && msg.projectId.trim() ? msg.projectId.trim() : undefined
                    await syncProjectProfile(projectId ? { projectId } : {})
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: `已同步项目档案 ${activeProjectKey || ''}.umpp` })
                    break
                }
                case 'linkWorkspaceFolder': {
                    await vscode.commands.executeCommand('unimanager.linkWorkspaceFolder', {
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : activeProjectKey,
                    })
                    break
                }
                case 'unlinkWorkspaceFolder': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    const projectId = typeof msg.projectId === 'string' ? msg.projectId.trim() : ''
                    if (!physicalId || !projectId) return
                    await unlinkProjectWorkspaceFolder({ projectId, physicalId })
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({ type: 'notice', message: '已取消文件夹关联' })
                    break
                }
                case 'openWorkspaceFolder': {
                    const absPath = typeof msg.absPath === 'string' ? msg.absPath.trim() : ''
                    if (!absPath) {
                        await panel.webview.postMessage({ type: 'notice', message: '该文件夹暂无本地路径' })
                        return
                    }
                    const uri = vscode.Uri.file(absPath)
                    const inWorkspace = (vscode.workspace.workspaceFolders || []).some((wf) =>
                        absPath.startsWith(wf.uri.fsPath),
                    )
                    if (inWorkspace) {
                        await vscode.commands.executeCommand('revealInExplorer', uri)
                    } else {
                        await vscode.commands.executeCommand('revealFileInOS', uri)
                    }
                    break
                }
                case 'openClosureFile': {
                    const absPath = typeof msg.absPath === 'string' ? msg.absPath.trim() : ''
                    if (!absPath) {
                        await panel.webview.postMessage({ type: 'notice', message: '该闭包制品暂无本地路径' })
                        return
                    }
                    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath))
                    break
                }
                case 'initProjectClosure': {
                    const plugin =
                        typeof msg.plugin === 'string' && msg.plugin.trim() ? msg.plugin.trim() : 'unimap'
                    let projectDir = typeof msg.projectDir === 'string' ? msg.projectDir.trim() : ''
                    if (!projectDir && activeProjectKey) {
                        const profileRes = await fetchProjectProfile({ identifier: activeProjectKey }, client)
                        const linked = normalizeWorkspaceFolderRefs(profileRes.profile?.workspaceFolders)
                        projectDir = linked.find((f) => Boolean(f.absPath))?.absPath || ''
                    }
                    if (!projectDir) {
                        projectDir = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || ''
                    }
                    if (!projectDir) {
                        await panel.webview.postMessage({
                            type: 'error',
                            message: '请先为项目关联至少一个本地文件夹，或在 VSCode 中打开项目目录',
                        })
                        return
                    }
                    await initProjectClosureViaGateway(projectDir, plugin, client)
                    onMutatedCallback?.(activeProjectKey)
                    await loadStatePayload(panel)
                    await panel.webview.postMessage({
                        type: 'notice',
                        message: `已初始化 .union/${plugin}.usv 项目闭包`,
                    })
                    break
                }
            }
        } catch (err) {
            await panel.webview.postMessage({
                type: 'error',
                message: gatewayErrorMessage(err),
            })
        }
    })

    panel.webview.html = buildWorkbenchHtml(nonce, panel.webview.cspSource)
}
