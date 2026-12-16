import * as path from 'path'
import * as vscode from 'vscode'
import type { ManagerBakeKind, ManagerIssueType, ManagerPriority, ManagerStateGroup } from '@uni/gateway-client'
import {
    CLIENT_ID,
    disposeGatewayClient,
    fetchManagerOverview,
    fetchProjectProfile,
    fetchProjectProfiles,
    fetchWorkspaceStorageCandidates,
    gatewayClient,
    gatewayErrorMessage,
    linkProjectWorkspaceFolder,
    onGatewayEvent,
    resetGatewayClient,
    syncProjectProfile,
    unlinkProjectWorkspaceFolder,
} from './gateway'
import {
    buildFolderMountModeItems,
    buildSubfolderLinkPayload,
    buildWorkspaceFolderCandidates,
    isUniStorageInstalled,
    matchProjectByWorkspaceDir,
    normalizeWorkspaceFolderRefs,
    type FolderMountMode,
    type WorkspaceFolderCandidate,
} from './managerHelpers'
import { UniManagerSidebarProvider } from './sidebarProvider'
import {
    getActiveProjectKey,
    openUniManagerWorkbench,
    refreshOpenWorkbench,
    setActiveProjectKey,
    setWorkbenchMutationListener,
    type OpenWorkbenchOptions,
    type WorkbenchTab,
} from './workbenchPanel'

/**
 * UniManager VSCode Extension (Thin Client)
 *
 * - Zero local business storage: all projects, issues, cycles, modules, milestones,
 *   semantic links, agent dispatches, Plane sync, and product bakes go through
 *   @uni/gateway-client (`manager.*` / `agents.*`).
 * - Subscribes to gateway WS events (`manager.updated`, `vault-switched`, `rpc`) for live updates.
 */

const REFRESH_DEBOUNCE_MS = 250

let sidebarProvider: UniManagerSidebarProvider | null = null
let statusBarItem: vscode.StatusBarItem | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

async function refreshSidebarAndStatus(silent = false): Promise<void> {
    const snapshot = await fetchManagerOverview(getActiveProjectKey())
    if (snapshot.activeProjectKey && snapshot.activeProjectKey !== getActiveProjectKey()) {
        setActiveProjectKey(snapshot.activeProjectKey)
    }
    sidebarProvider?.pushOverview(snapshot)

    if (!statusBarItem) return
    if (snapshot.connected) {
        const projLabel = snapshot.activeProjectKey || 'No Project'
        const cycleLabel = snapshot.activeCycle ? ` · ${snapshot.activeCycle.name}` : ''
        statusBarItem.text = `$(project) ${projLabel}`
        statusBarItem.tooltip = [
            `UniManager: ${projLabel}${cycleLabel}`,
            `${snapshot.issuesCount} issues · ${snapshot.modulesCount} modules · ${snapshot.milestonesCount} milestones`,
            `Server: ${snapshot.serverUrl}`,
        ].join('\n')
        statusBarItem.backgroundColor = undefined
        statusBarItem.command = 'unimanager.openWorkbench'
    } else {
        statusBarItem.text = '$(plug) UniManager offline'
        statusBarItem.tooltip = `Cannot reach ${snapshot.serverUrl}. Click to reconnect.`
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        statusBarItem.command = 'unimanager.checkServer'
        if (!silent) {
            void vscode.window
                .showWarningMessage(
                    `UniManager: Cannot connect to UniEngine Server (${snapshot.serverUrl}).`,
                    'Configure Server URL',
                )
                .then((picked) => {
                    if (picked === 'Configure Server URL') {
                        void vscode.commands.executeCommand('unimanager.setServerUrl')
                    }
                })
        }
    }
}

function scheduleRefreshAll(projectKey?: string): void {
    if (projectKey) {
        setActiveProjectKey(projectKey)
    }
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshSidebarAndStatus(true)
        void refreshOpenWorkbench()
    }, REFRESH_DEBOUNCE_MS)
}

async function autoSenseActiveWorkspaceProject(): Promise<boolean> {
    const openWorkspaceDir = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath
    if (!openWorkspaceDir) return false
    try {
        const client = gatewayClient()
        const [projects, profiles] = await Promise.all([
            client.manager.projectList().catch(() => []),
            fetchProjectProfiles(client),
        ])
        if (projects.length === 0 || profiles.length === 0) return false
        const matched = matchProjectByWorkspaceDir(projects, profiles, openWorkspaceDir)
        if (!matched) return false
        if (matched.projectKey && matched.projectKey !== getActiveProjectKey()) {
            setActiveProjectKey(matched.projectKey)
            void refreshSidebarAndStatus(true)
            void refreshOpenWorkbench(matched.projectKey)
            return true
        }
        return false
    } catch {
        return false
    }
}

function isMutatingRpcMethod(method: unknown): boolean {
    if (typeof method !== 'string' || !method) return false
    const lower = method.toLowerCase()
    if (
        lower === 'health' ||
        lower === 'info' ||
        lower === 'status' ||
        lower === 'ping' ||
        lower.endsWith('list') ||
        lower.endsWith('.list') ||
        lower.endsWith('get') ||
        lower.endsWith('.get') ||
        lower.endsWith('status') ||
        lower.endsWith('.status') ||
        lower.endsWith('summary') ||
        lower.endsWith('burndown') ||
        lower.endsWith('graph') ||
        lower.endsWith('chain')
    ) {
        return false
    }
    return true
}

function startManagerBroadcastWatcher(): vscode.Disposable {
    return onGatewayEvent((ev) => {
        if (ev.type === 'manager.updated') {
            scheduleRefreshAll()
            return
        }
        if (ev.type === 'vault-switched') {
            if (ev.client === CLIENT_ID) return
            scheduleRefreshAll()
            return
        }
        if (ev.type === 'rpc' && ev.ok && ev.client !== CLIENT_ID) {
            if ((ev.ns === 'manager' || ev.ns === 'manager.profiles') && isMutatingRpcMethod(ev.method)) {
                scheduleRefreshAll()
            }
        }
    })
}

// ---------- Command Implementations ----------

async function openWorkbenchCommand(arg?: OpenWorkbenchOptions | WorkbenchTab): Promise<void> {
    if (typeof arg === 'string') {
        await openUniManagerWorkbench({ tab: arg })
        return
    }
    await openUniManagerWorkbench(arg)
}

async function createProjectCommand(): Promise<void> {
    const keyRaw = await vscode.window.showInputBox({
        prompt: 'Project key (1-16 uppercase letters/digits, e.g. UNI)',
        placeHolder: 'UNI',
        validateInput: (val) => {
            const clean = val.trim().toUpperCase()
            if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(clean)) {
                return 'Must start with A-Z and contain 1-16 uppercase letters, digits, or _'
            }
            return undefined
        },
    })
    if (!keyRaw) return
    const key = keyRaw.trim().toUpperCase()
    const name = await vscode.window.showInputBox({
        prompt: `Project display name for ${key}`,
        placeHolder: 'UniEngine Core',
    })
    if (!name || !name.trim()) return
    const description = await vscode.window.showInputBox({
        prompt: 'Project description (optional)',
        placeHolder: 'Plane-compatible project tracking',
    })
    try {
        const created = await gatewayClient().manager.projectCreate({
            key,
            name: name.trim(),
            description: description?.trim() || '',
        })
        setActiveProjectKey(created.key)
        scheduleRefreshAll(created.key)
        void vscode.window.showInformationMessage(`UniManager: Created project ${created.key} (${created.name}).`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniManager: Failed to create project - ${gatewayErrorMessage(err)}`)
    }
}

async function createIssueCommand(arg?: { projectKey?: string }): Promise<void> {
    const client = gatewayClient()
    let projectKey = arg?.projectKey || getActiveProjectKey()
    try {
        if (!projectKey) {
            const projects = await client.manager.projectList()
            if (projects.length === 0) {
                void vscode.window.showWarningMessage('UniManager: Create a project first before creating an issue.')
                return
            }
            if (projects.length === 1) {
                projectKey = projects[0]!.key
            } else {
                const picked = await vscode.window.showQuickPick(
                    projects.map((p) => ({ label: p.key, description: p.name, key: p.key })),
                    { placeHolder: 'Select project for new issue' },
                )
                if (!picked) return
                projectKey = picked.key
            }
        }
        const title = await vscode.window.showInputBox({
            prompt: `Issue title (${projectKey})`,
            placeHolder: 'Implement feature...',
        })
        if (!title || !title.trim()) return

        const priorityPick = await vscode.window.showQuickPick(
            [
                { label: 'medium', description: 'Medium priority' },
                { label: 'high', description: 'High priority' },
                { label: 'urgent', description: 'Urgent priority' },
                { label: 'low', description: 'Low priority' },
                { label: 'none', description: 'No priority' },
            ],
            { placeHolder: 'Select priority' },
        )
        const priority = (priorityPick?.label || 'medium') as ManagerPriority
        const issue = await client.manager.issueCreate({
            projectIdOrKey: projectKey,
            title: title.trim(),
            priority,
        })
        setActiveProjectKey(projectKey)
        scheduleRefreshAll(projectKey)
        void vscode.window.showInformationMessage(`UniManager: Created ${issue.identifier} - ${issue.title}.`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniManager: Failed to create issue - ${gatewayErrorMessage(err)}`)
    }
}

async function bakeProductCommand(arg?: { projectKey?: string; kind?: ManagerBakeKind }): Promise<void> {
    const client = gatewayClient()
    let projectKey = arg?.projectKey || getActiveProjectKey()
    try {
        if (!projectKey) {
            const projects = await client.manager.projectList()
            if (projects.length === 0) {
                void vscode.window.showWarningMessage('UniManager: No project available to bake.')
                return
            }
            projectKey = projects[0]!.key
        }
        let kind: ManagerBakeKind | undefined = arg?.kind
        if (!kind) {
            const picked = await vscode.window.showQuickPick(
                [
                    { label: 'report', description: 'Status Report (Markdown + HTML)' },
                    { label: 'burndown', description: 'Burndown Snapshot' },
                    { label: 'release-notes', description: 'Release Notes' },
                ],
                { placeHolder: `Bake product artifact for ${projectKey}` },
            )
            if (!picked) return
            kind = picked.label as ManagerBakeKind
        }
        const res = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `UniManager: Baking ${kind} for ${projectKey}...` },
            () => client.manager.bake({ projectIdOrKey: projectKey, kind }),
        )
        const files = res.files.map((f) => f.outRelPath).join(', ')
        void vscode.window.showInformationMessage(`UniManager: Baked ${res.kind} -> ${files}`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniManager: Bake failed - ${gatewayErrorMessage(err)}`)
    }
}

async function setServerUrlCommand(): Promise<void> {
    const current = vscode.workspace.getConfiguration('unimanager').get<string>('serverUrl') ?? 'auto'
    const value = await vscode.window.showInputBox({
        prompt: 'UniEngine Server URL (POST /rpc + WS /ws)',
        value: current,
        placeHolder: 'auto or http://127.0.0.1:47290',
        validateInput: (val) => {
            const trimmed = val.trim()
            if (!trimmed || trimmed === 'auto') return undefined
            if (!/^https?:\/\/.+/i.test(trimmed)) return 'Format: http://host:port or auto'
            return undefined
        },
    })
    if (!value || value.trim() === current) return
    await vscode.workspace.getConfiguration('unimanager').update('serverUrl', value.trim(), vscode.ConfigurationTarget.Global)
}

async function resolveTargetProject(
    arg?: { projectId?: string; projectKey?: string },
): Promise<{ id: string; key: string; name: string } | null> {
    const client = gatewayClient()
    const projects = await client.manager.projectList().catch(() => [])
    if (projects.length === 0) return null
    if (arg?.projectId) {
        const byId = projects.find((p) => p.id === arg.projectId)
        if (byId) return byId
    }
    const wantedKey = arg?.projectKey || getActiveProjectKey()
    if (wantedKey) {
        const byKey = projects.find((p) => p.key === wantedKey)
        if (byKey) return byKey
    }
    return projects[0] ?? null
}

async function openProfileFileCommand(arg?: { projectId?: string; projectKey?: string }): Promise<void> {
    try {
        const project = await resolveTargetProject(arg)
        if (!project) {
            void vscode.window.showWarningMessage('UniManager: 请先创建或选择一个项目。')
            return
        }
        await syncProjectProfile({ projectId: project.id }).catch(() => null)
        const { filePath } = await fetchProjectProfile({ projectId: project.id, identifier: project.key })
        if (!filePath) {
            void vscode.window.showWarningMessage(`UniManager: 未找到项目 ${project.key} 的 .umpp 档案路径。`)
            return
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath))
        await vscode.window.showTextDocument(doc, { preview: false })
    } catch (err) {
        void vscode.window.showWarningMessage(`UniManager: 打开 .umpp 档案失败 - ${gatewayErrorMessage(err)}`)
    }
}

async function syncProfileFileAction(arg?: { projectId?: string; projectKey?: string }): Promise<void> {
    const project = await resolveTargetProject(arg)
    if (!project) {
        void vscode.window.showWarningMessage('UniManager: 请先创建或选择一个项目。')
        return
    }
    await syncProjectProfile({ projectId: project.id })
    scheduleRefreshAll(project.key)
    void vscode.window.showInformationMessage(`UniManager: 已同步项目档案 ${project.key}.umpp。`)
}

async function revealWorkspaceFolder(arg: { absPath?: string; physicalId?: string; label?: string }): Promise<void> {
    const absPath = typeof arg.absPath === 'string' ? arg.absPath.trim() : ''
    if (!absPath) {
        void vscode.window.showInformationMessage(`UniManager: 文件夹 ${arg.label || arg.physicalId || ''} 暂无本地路径。`)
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
}

async function linkWorkspaceFolderCommand(arg?: { projectId?: string; projectKey?: string }): Promise<void> {
    try {
        const project = await resolveTargetProject(arg)
        if (!project) {
            void vscode.window.showWarningMessage('UniManager: 请先创建或选择一个项目。')
            return
        }

        const hasUniStorage = isUniStorageInstalled((id) => vscode.extensions.getExtension(id))
        const modeItems = buildFolderMountModeItems(hasUniStorage)
        let selectedMode: FolderMountMode

        if (modeItems.length === 1) {
            selectedMode = modeItems[0]!.mode
        } else {
            const modePick = await vscode.window.showQuickPick(modeItems, {
                placeHolder: `为项目 ${project.key} 选择文件夹挂载方式`,
            })
            if (!modePick) return
            selectedMode = modePick.mode
        }

        if (selectedMode === 'external') {
            const chosen = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: '挂载此外部文件夹',
            })
            if (!chosen || chosen.length === 0) return

            const absPath = chosen[0]!.fsPath
            const label = path.basename(absPath) || absPath
            await linkProjectWorkspaceFolder({
                projectId: project.id,
                physicalId: 'external://' + absPath,
                absPath,
                label,
            })
            scheduleRefreshAll(project.key)
            void vscode.window.showInformationMessage(`UniManager: 已挂载外部文件夹 ${label} 到 ${project.key}。`)
            return
        }

        const [{ mounts, zones }, profileRes] = await Promise.all([
            fetchWorkspaceStorageCandidates(),
            fetchProjectProfile({ projectId: project.id, identifier: project.key }),
        ])
        const existingIds = normalizeWorkspaceFolderRefs(profileRes.profile?.workspaceFolders).map((f) => f.physicalId)
        const candidates = buildWorkspaceFolderCandidates(mounts, zones, existingIds)

        type FolderPickItem = vscode.QuickPickItem & {
            kindType: 'candidate' | 'browse'
            candidate?: WorkspaceFolderCandidate
        }

        const items: FolderPickItem[] = candidates.map((c) => ({
            kindType: 'candidate',
            candidate: c,
            label: c.label,
            description: [
                c.kind === 'mount' ? 'Mount' : 'Zone',
                c.relPath || '',
                c.alreadyLinked ? '已关联' : '',
            ]
                .filter(Boolean)
                .join(' · '),
            detail: c.absPath || c.physicalId,
        }))

        items.push({
            kindType: 'browse',
            label: '$(folder-opened) 浏览子文件夹...',
            description: '从 UniStorage Workspace 目录中选择子文件夹',
        })

        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: `为项目 ${project.key} 引用 UniStorage Workspace 文件夹`,
            matchOnDescription: true,
            matchOnDetail: true,
        })
        if (!picked) return

        if (picked.kindType === 'candidate' && picked.candidate) {
            const c = picked.candidate
            await linkProjectWorkspaceFolder({
                projectId: project.id,
                physicalId: c.physicalId,
                absPath: c.absPath,
                label: c.label,
                mountId: c.mountId,
                relPath: c.relPath,
            })
            scheduleRefreshAll(project.key)
            void vscode.window.showInformationMessage(`UniManager: 已关联文件夹 ${c.label} 到 ${project.key}。`)
            return
        }

        // Browse subfolder inside a Workspace mount/zone
        const withPath = candidates.filter((c) => Boolean(c.absPath))
        let baseCandidate: WorkspaceFolderCandidate | undefined = withPath[0]
        if (withPath.length > 1) {
            const basePick = await vscode.window.showQuickPick(
                withPath.map((c) => ({
                    label: c.label,
                    description: c.kind === 'mount' ? 'Mount' : 'Zone',
                    detail: c.absPath,
                    candidate: c,
                })),
                { placeHolder: '选择要浏览的 Workspace 根目录' },
            )
            if (!basePick) return
            baseCandidate = basePick.candidate
        }

        const chosen = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri: baseCandidate?.absPath ? vscode.Uri.file(baseCandidate.absPath) : undefined,
            openLabel: '引用此文件夹',
        })
        if (!chosen || chosen.length === 0) return

        const selectedAbsPath = chosen[0]!.fsPath
        const payload = buildSubfolderLinkPayload(
            baseCandidate ?? { physicalId: `workspace:${selectedAbsPath}` },
            selectedAbsPath,
        )
        await linkProjectWorkspaceFolder({
            projectId: project.id,
            ...payload,
        })
        scheduleRefreshAll(project.key)
        void vscode.window.showInformationMessage(`UniManager: 已关联文件夹 ${payload.label} 到 ${project.key}。`)
    } catch (err) {
        void vscode.window.showWarningMessage(`UniManager: 引用 Workspace 文件夹失败 - ${gatewayErrorMessage(err)}`)
    }
}

// ---------- Activation Entry ----------

export function activate(context: vscode.ExtensionContext): void {
    sidebarProvider = new UniManagerSidebarProvider(async (msg) => {
        const type = typeof msg.type === 'string' ? msg.type : ''
        const client = gatewayClient()
        try {
            switch (type) {
                case 'ready':
                case 'refresh': {
                    await refreshSidebarAndStatus(true)
                    break
                }
                case 'selectProject': {
                    const key = typeof msg.projectKey === 'string' ? msg.projectKey.trim() : ''
                    if (key) {
                        scheduleRefreshAll(key)
                    }
                    break
                }
                case 'createProject': {
                    const key = typeof msg.key === 'string' ? msg.key.trim().toUpperCase() : ''
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    const description = typeof msg.description === 'string' ? msg.description.trim() : ''
                    if (!key || !name) return
                    const created = await client.manager.projectCreate({ key, name, description })
                    scheduleRefreshAll(created.key)
                    break
                }
                case 'createIssue': {
                    let projectKey =
                        (typeof msg.projectKey === 'string' && msg.projectKey.trim()) || getActiveProjectKey()
                    const title = typeof msg.title === 'string' ? msg.title.trim() : ''
                    if (!title) return
                    if (!projectKey) {
                        const projects = await client.manager.projectList().catch(() => [])
                        projectKey = projects[0]?.key || ''
                    }
                    if (!projectKey) {
                        void vscode.window.showWarningMessage('UniManager: 请先创建一个项目后再新建任务。')
                        return
                    }
                    const priority = typeof msg.priority === 'string' ? (msg.priority as ManagerPriority) : 'medium'
                    const issueType =
                        typeof msg.issueType === 'string' && msg.issueType.trim()
                            ? (msg.issueType.trim() as ManagerIssueType)
                            : undefined
                    const moduleId =
                        typeof msg.moduleId === 'string' && msg.moduleId.trim()
                            ? msg.moduleId.trim()
                            : undefined
                    const stateGroup =
                        typeof msg.stateGroup === 'string' && msg.stateGroup.trim()
                            ? (msg.stateGroup.trim() as ManagerStateGroup)
                            : 'unstarted'
                    const stateName =
                        typeof msg.stateName === 'string' && msg.stateName.trim()
                            ? msg.stateName.trim()
                            : 'Todo'
                    await client.manager.issueCreate({
                        projectIdOrKey: projectKey,
                        title,
                        priority,
                        issueType,
                        moduleId,
                        stateGroup,
                        stateName,
                    })
                    scheduleRefreshAll(projectKey)
                    break
                }
                case 'openWorkbench': {
                    const tab = (msg.tab === 'kanban' || msg.tab === 'list' || msg.tab === 'cycles' || msg.tab === 'roadmap')
                        ? msg.tab
                        : 'kanban'
                    await openUniManagerWorkbench({
                        tab,
                        projectKey: typeof msg.projectKey === 'string' && msg.projectKey ? msg.projectKey : undefined,
                    })
                    break
                }
                case 'bakeProduct': {
                    await bakeProductCommand({
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : undefined,
                        kind: typeof msg.kind === 'string' ? (msg.kind as ManagerBakeKind) : 'report',
                    })
                    break
                }
                case 'openProfileFile': {
                    await openProfileFileCommand({
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : undefined,
                    })
                    break
                }
                case 'syncProfileFile': {
                    await syncProfileFileAction({
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : undefined,
                    })
                    break
                }
                case 'linkWorkspaceFolder': {
                    await linkWorkspaceFolderCommand({
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : undefined,
                    })
                    break
                }
                case 'unlinkWorkspaceFolder': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) return
                    const project = await resolveTargetProject({
                        projectId: typeof msg.projectId === 'string' ? msg.projectId : undefined,
                        projectKey: typeof msg.projectKey === 'string' ? msg.projectKey : undefined,
                    })
                    if (!project) return
                    await unlinkProjectWorkspaceFolder({ projectId: project.id, physicalId })
                    scheduleRefreshAll(project.key)
                    break
                }
                case 'openWorkspaceFolder': {
                    await revealWorkspaceFolder({
                        absPath: typeof msg.absPath === 'string' ? msg.absPath : undefined,
                        physicalId: typeof msg.physicalId === 'string' ? msg.physicalId : undefined,
                        label: typeof msg.label === 'string' ? msg.label : undefined,
                    })
                    break
                }
            }
        } catch (err) {
            void vscode.window.showWarningMessage(`UniManager: ${gatewayErrorMessage(err)}`)
        }
    })

    const sidebarView = vscode.window.registerWebviewViewProvider(
        UniManagerSidebarProvider.viewType,
        sidebarProvider,
        { webviewOptions: { retainContextWhenHidden: true } },
    )

    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 86)
    statusBarItem.name = 'UniManager Server'
    statusBarItem.text = '$(project) UniManager'
    statusBarItem.command = 'unimanager.openWorkbench'
    statusBarItem.show()

    const broadcastWatcher = startManagerBroadcastWatcher()
    setWorkbenchMutationListener((key) => scheduleRefreshAll(key))

    context.subscriptions.push(
        sidebarView,
        statusBarItem,
        broadcastWatcher,
        vscode.commands.registerCommand('unimanager.openWorkbench', (arg?: OpenWorkbenchOptions | WorkbenchTab) =>
            void openWorkbenchCommand(arg),
        ),
        vscode.commands.registerCommand('unimanager.refresh', () => scheduleRefreshAll()),
        vscode.commands.registerCommand('unimanager.createProject', () => void createProjectCommand()),
        vscode.commands.registerCommand('unimanager.createIssue', (arg?: { projectKey?: string }) =>
            void createIssueCommand(arg),
        ),
        vscode.commands.registerCommand('unimanager.bakeProduct', (arg?: { projectKey?: string; kind?: ManagerBakeKind }) =>
            void bakeProductCommand(arg),
        ),
        vscode.commands.registerCommand('unimanager.openProfileFile', (arg?: { projectId?: string; projectKey?: string }) =>
            void openProfileFileCommand(arg),
        ),
        vscode.commands.registerCommand('unimanager.linkWorkspaceFolder', (arg?: { projectId?: string; projectKey?: string }) =>
            void linkWorkspaceFolderCommand(arg),
        ),
        vscode.commands.registerCommand('unimanager.setServerUrl', () => void setServerUrlCommand()),
        vscode.commands.registerCommand('unimanager.checkServer', () => void refreshSidebarAndStatus(false)),
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unimanager.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                resetGatewayClient()
                scheduleRefreshAll()
            }
        }),
        ...(typeof vscode.workspace.onDidChangeWorkspaceFolders === 'function'
            ? [
                  vscode.workspace.onDidChangeWorkspaceFolders(() => {
                      void autoSenseActiveWorkspaceProject()
                  }),
              ]
            : []),
        new vscode.Disposable(() => {
            if (refreshTimer) clearTimeout(refreshTimer)
            refreshTimer = null
        }),
    )

    void autoSenseActiveWorkspaceProject().then((switched) => {
        if (!switched) {
            void refreshSidebarAndStatus(true)
        }
    })
}

export function deactivate(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    disposeGatewayClient()
}
