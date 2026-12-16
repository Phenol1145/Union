import * as crypto from 'crypto'
import * as vscode from 'vscode'
import {
    GatewayClientError,
    GatewayRemoteClient,
    type GatewayServerEvent,
    type ManagerCycle,
    type ManagerHealthResult,
    type ManagerIssue,
    type ManagerMilestone,
    type ManagerModule,
    type ManagerPlaneStatusResult,
    type ManagerProject,
} from '@uni/gateway-client'
import {
    aggregateProjectClosures,
    normalizeWorkspaceFolderRefs,
    type ProjectClosureResourceEntry,
    type ProjectClosureSummary,
    type UniManagerProjectProfile,
    type UniManagerWorkspaceFolderRef,
    type UniStorageWorkspaceMount,
    type UniStorageWorkspaceZone,
} from './managerHelpers'

export type {
    ProjectClosureResourceEntry,
    ProjectClosureSummary,
    UniManagerProjectProfile,
    UniManagerWorkspaceFolderRef,
    UniStorageWorkspaceMount,
    UniStorageWorkspaceZone,
}

/**
 * UniEngine Gateway client wiring for UniManager (thin-client core).
 *
 * - Config fallback: `unimanager.serverUrl` -> `unimap.serverUrl` -> `'auto'`
 * - All manager.* and agents.* operations go through GatewayRemoteClient
 */

export const CLIENT_ID = `vscode-unimanager-${crypto.randomUUID().slice(0, 8)}`

export function serverUrlFromConfig(): string {
    const config = vscode.workspace.getConfiguration('unimanager')
    const inspected = config.inspect<string>('serverUrl')
    const explicitOwn = (
        inspected?.workspaceFolderValue ??
        inspected?.workspaceValue ??
        inspected?.globalValue ??
        ''
    ).trim()
    if (explicitOwn && explicitOwn !== 'auto') return explicitOwn

    const own = (config.get<string>('serverUrl') ?? '').trim()
    if (own && own !== 'auto') return own

    const shared = (vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ?? '').trim()
    if (shared && shared !== 'auto') return shared

    return (
        (config.get<string>('serverUrl') ||
            vscode.workspace.getConfiguration('unimap').get<string>('serverUrl') ||
            'auto')
            .trim() || 'auto'
    )
}

type EventHandler = (ev: GatewayServerEvent) => void

interface EventSubscription {
    handler: EventHandler
    unsub: (() => void) | null
}

let client: GatewayRemoteClient | null = null
const eventSubscriptions = new Set<EventSubscription>()

export function gatewayClient(): GatewayRemoteClient {
    if (!client) {
        client = new GatewayRemoteClient({
            serverUrl: serverUrlFromConfig(),
            client: CLIENT_ID,
        })
    }
    return client
}

export function resetGatewayClient(): GatewayRemoteClient {
    client?.dispose()
    client = null
    const fresh = gatewayClient()
    for (const sub of Array.from(eventSubscriptions)) {
        sub.unsub = fresh.onEvent(sub.handler)
    }
    return fresh
}

export function disposeGatewayClient(): void {
    for (const sub of Array.from(eventSubscriptions)) {
        try {
            sub.unsub?.()
        } catch {
            // ignore dispose errors
        }
        sub.unsub = null
    }
    eventSubscriptions.clear()
    client?.dispose()
    client = null
}

export function onGatewayEvent(handler: EventHandler): vscode.Disposable {
    const sub: EventSubscription = { handler, unsub: null }
    eventSubscriptions.add(sub)
    sub.unsub = gatewayClient().onEvent(handler)
    return new vscode.Disposable(() => {
        sub.unsub?.()
        eventSubscriptions.delete(sub)
    })
}

export interface UniAgentOption {
    ref: string
    label: string
    kind: 'slot' | 'type'
    status?: string
}

export async function fetchAgentAssigneeOptions(
    c: GatewayRemoteClient = gatewayClient(),
): Promise<UniAgentOption[]> {
    const options: UniAgentOption[] = []
    const seen = new Set<string>()

    const [slotsRes, typesRes] = await Promise.all([
        c.agents.metaListSlots().catch(() => ({ slots: [] })),
        c.agents.listTypes().catch(() => ({ types: [] })),
    ])

    for (const item of slotsRes.slots || []) {
        const slot = item?.slot
        if (!slot || !slot.slotId) continue
        const ref = `agent:${slot.slotId}`
        if (seen.has(ref)) continue
        seen.add(ref)
        options.push({
            ref,
            label: `${slot.name || slot.slotId} [${slot.status}]`,
            kind: 'slot',
            status: slot.status,
        })
    }

    for (const t of typesRes.types || []) {
        if (!t || !t.typeName) continue
        const ref = `agent:${t.typeName}`
        if (seen.has(ref)) continue
        seen.add(ref)
        options.push({
            ref,
            label: `${t.displayName || t.typeName} (type)`,
            kind: 'type',
        })
    }

    return options
}

export interface ManagerOverviewSnapshot {
    connected: boolean
    serverUrl: string
    health: ManagerHealthResult | null
    planeStatus: ManagerPlaneStatusResult | null
    projects: ManagerProject[]
    activeProjectId: string
    activeProjectKey: string
    activeProfile: UniManagerProjectProfile | null
    activeProfilePath: string | null
    workspaceFolders: UniManagerWorkspaceFolderRef[]
    activeCycle: ManagerCycle | null
    activeCyclePoints: { total: number; completed: number }
    issuesCount: number
    modulesCount: number
    milestonesCount: number
    error?: string
}

export async function fetchProjectProfiles(
    c: GatewayRemoteClient = gatewayClient(),
): Promise<UniManagerProjectProfile[]> {
    try {
        const res = await c.call<{ profiles?: UniManagerProjectProfile[] }>('manager', 'profiles.list', {})
        return Array.isArray(res?.profiles) ? res.profiles : []
    } catch {
        return []
    }
}

export async function fetchProjectProfile(
    params: { projectId?: string; identifier?: string },
    c: GatewayRemoteClient = gatewayClient(),
): Promise<{ profile: UniManagerProjectProfile | null; filePath: string | null }> {
    try {
        const res = await c.call<{ profile?: UniManagerProjectProfile | null; filePath?: string | null }>(
            'manager',
            'profiles.get',
            params,
        )
        return {
            profile: res?.profile ?? null,
            filePath: typeof res?.filePath === 'string' && res.filePath.trim() ? res.filePath.trim() : null,
        }
    } catch {
        return { profile: null, filePath: null }
    }
}

export async function syncProjectProfile(
    params: { projectId?: string } = {},
    c: GatewayRemoteClient = gatewayClient(),
): Promise<{ synced: boolean | number; filePath?: string }> {
    const res = await c.call<{ synced?: boolean | number; filePath?: string }>('manager', 'profiles.sync', params)
    return {
        synced: res?.synced ?? true,
        ...(typeof res?.filePath === 'string' ? { filePath: res.filePath } : {}),
    }
}

export async function linkProjectWorkspaceFolder(
    params: {
        projectId: string
        physicalId: string
        absPath?: string
        label?: string
        mountId?: string
        relPath?: string
    },
    c: GatewayRemoteClient = gatewayClient(),
): Promise<{ profile: UniManagerProjectProfile | null; workspaceFolders: UniManagerWorkspaceFolderRef[] }> {
    const res = await c.call<{
        profile?: UniManagerProjectProfile | null
        workspaceFolders?: UniManagerWorkspaceFolderRef[]
    }>('manager', 'profiles.linkFolder', params)
    const folders = normalizeWorkspaceFolderRefs(res?.workspaceFolders ?? res?.profile?.workspaceFolders)
    return {
        profile: res?.profile ?? null,
        workspaceFolders: folders,
    }
}

export async function unlinkProjectWorkspaceFolder(
    params: { projectId: string; physicalId: string },
    c: GatewayRemoteClient = gatewayClient(),
): Promise<{ profile: UniManagerProjectProfile | null; workspaceFolders: UniManagerWorkspaceFolderRef[] }> {
    const res = await c.call<{
        profile?: UniManagerProjectProfile | null
        workspaceFolders?: UniManagerWorkspaceFolderRef[]
    }>('manager', 'profiles.unlinkFolder', params)
    const folders = normalizeWorkspaceFolderRefs(res?.workspaceFolders ?? res?.profile?.workspaceFolders)
    return {
        profile: res?.profile ?? null,
        workspaceFolders: folders,
    }
}

export async function fetchWorkspaceStorageCandidates(
    c: GatewayRemoteClient = gatewayClient(),
): Promise<{ mounts: UniStorageWorkspaceMount[]; zones: UniStorageWorkspaceZone[] }> {
    const [mountsRes, zonesRes] = await Promise.all([
        c
            .call<{ mounts?: UniStorageWorkspaceMount[] }>('storage', 'mounts.list', { role: 'workspace' })
            .catch(() => ({ mounts: [] as UniStorageWorkspaceMount[] })),
        c
            .call<{ zones?: UniStorageWorkspaceZone[] }>('storage', 'zones.list', { space: 'workspace' })
            .catch(() => ({ zones: [] as UniStorageWorkspaceZone[] })),
    ])
    return {
        mounts: Array.isArray(mountsRes?.mounts) ? mountsRes.mounts : [],
        zones: Array.isArray(zonesRes?.zones) ? zonesRes.zones : [],
    }
}

export async function fetchProjectClosures(
    projectDirs: readonly string[],
    c: GatewayRemoteClient = gatewayClient(),
): Promise<ProjectClosureSummary[]> {
    const deduped: string[] = []
    const seen = new Set<string>()
    for (const raw of projectDirs || []) {
        if (typeof raw !== 'string') continue
        const trimmed = raw.trim().replace(/[\\/]+$/, '')
        if (!trimmed) continue
        const key = trimmed.replace(/\\/g, '/')
        if (seen.has(key)) continue
        seen.add(key)
        deduped.push(trimmed)
    }
    if (deduped.length === 0) return []

    const inspections = await Promise.all(
        deduped.map(async (projectDir) => {
            const payload = await c
                .call<unknown>('storage.closure', 'inspect', { projectDir })
                .catch(() => null)
            return { projectDir, payload }
        }),
    )

    return aggregateProjectClosures(inspections)
}

export async function initProjectClosureViaGateway(
    projectDir: string,
    plugin = 'unimap',
    c: GatewayRemoteClient = gatewayClient(),
): Promise<unknown> {
    const cleanDir = projectDir.trim()
    const cleanPlugin = (plugin || 'unimap').trim() || 'unimap'
    return c.call<unknown>('storage.closure', 'init', {
        projectDir: cleanDir,
        plugin: cleanPlugin,
    })
}

export async function fetchManagerOverview(
    preferredProjectKey?: string,
): Promise<ManagerOverviewSnapshot> {
    const c = gatewayClient()
    try {
        await c.ping()
        const [health, projects] = await Promise.all([
            c.manager.health().catch(() => null),
            c.manager.projectList().catch(() => [] as ManagerProject[]),
        ])
        const activeProject =
            (preferredProjectKey ? projects.find((p) => p.key === preferredProjectKey) : undefined) ??
            projects[0] ??
            null
        const activeProjectId = activeProject?.id ?? ''
        const activeProjectKey = activeProject?.key ?? ''

        let activeCycle: ManagerCycle | null = null
        let activeCyclePoints = { total: 0, completed: 0 }
        let issuesCount = 0
        let modulesCount = 0
        let milestonesCount = 0
        let activeProfile: UniManagerProjectProfile | null = null
        let activeProfilePath: string | null = null
        let workspaceFolders: UniManagerWorkspaceFolderRef[] = []

        if (activeProject) {
            const [issues, cycles, modules, milestones, profileRes] = await Promise.all([
                c.manager.issueList({ projectKey: activeProject.key }).catch(() => [] as ManagerIssue[]),
                c.manager.cycleList({ projectKey: activeProject.key }).catch(() => [] as ManagerCycle[]),
                c.manager.moduleList({ projectKey: activeProject.key }).catch(() => [] as ManagerModule[]),
                c.manager.milestoneList({ projectKey: activeProject.key }).catch(() => [] as ManagerMilestone[]),
                fetchProjectProfile({ projectId: activeProject.id, identifier: activeProject.key }, c),
            ])
            issuesCount = issues.length
            modulesCount = modules.length
            milestonesCount = milestones.length
            activeProfile = profileRes.profile
            activeProfilePath = profileRes.filePath
            workspaceFolders = normalizeWorkspaceFolderRefs(profileRes.profile?.workspaceFolders)
            activeCycle = cycles.find((cy) => cy.status === 'active') ?? cycles[0] ?? null
            if (activeCycle) {
                const cycleIssues = issues.filter((it) => it.cycleId === activeCycle!.id)
                for (const it of cycleIssues) {
                    const pts = typeof it.estimatePoints === 'number' && Number.isFinite(it.estimatePoints) ? it.estimatePoints : 0
                    activeCyclePoints.total += pts
                    if (it.stateGroup === 'completed') {
                        activeCyclePoints.completed += pts
                    }
                }
            }
        }

        return {
            connected: true,
            serverUrl: c.currentServerUrl,
            health,
            planeStatus: health?.plane ?? null,
            projects,
            activeProjectId,
            activeProjectKey,
            activeProfile,
            activeProfilePath,
            workspaceFolders,
            activeCycle,
            activeCyclePoints,
            issuesCount,
            modulesCount,
            milestonesCount,
        }
    } catch (err) {
        return {
            connected: false,
            serverUrl: c.currentServerUrl,
            health: null,
            planeStatus: null,
            projects: [],
            activeProjectId: '',
            activeProjectKey: preferredProjectKey || '',
            activeProfile: null,
            activeProfilePath: null,
            workspaceFolders: [],
            activeCycle: null,
            activeCyclePoints: { total: 0, completed: 0 },
            issuesCount: 0,
            modulesCount: 0,
            milestonesCount: 0,
            error: gatewayErrorMessage(err),
        }
    }
}

export function gatewayErrorMessage(err: unknown): string {
    if (err instanceof GatewayClientError) {
        if (err.code === 'NETWORK_ERROR') {
            return `${err.message}. Ensure UniEngine Server is running (uni server start, or configure unimanager.serverUrl).`
        }
        return err.message
    }
    return err instanceof Error ? err.message : String(err)
}
