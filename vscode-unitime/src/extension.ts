import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'
import { ActivitiesTreeProvider, ActivityTreeItem } from './activitiesView'
import { disposeTimeGateway, timeGateway } from './gateway'
import {
    COMMON_TIMEZONES,
    flattenActivityTree,
    formatWallClock,
    isValidTimeZone,
    resolveDefaultLeafHint,
} from './helpers'
import { UniTimeStatusBar } from './statusBar'
import { TimeTablesTreeProvider, TimeTableTreeItem } from './timetablesView'
import type { ActivityTreeNode, TimeActivity, TimeTable, WorkbenchSnapshot } from './types'
import { OpenWorkbenchOptions, UniTimeWorkbenchPanel } from './workbenchPanel'

const TIMEZONE_STATE_KEY = 'unitime.timeZone'

function getConfiguredTimeZone(context: vscode.ExtensionContext): string {
    const saved = context.globalState.get<string>(TIMEZONE_STATE_KEY)
    if (typeof saved === 'string') {
        return saved.trim()
    }
    return (vscode.workspace.getConfiguration('unitime').get<string>('timeZone') ?? '').trim()
}

function startOfTodayMs(): number {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    return d.getTime()
}

export function activate(context: vscode.ExtensionContext): void {
    const activitiesProvider = new ActivitiesTreeProvider()
    const timetablesProvider = new TimeTablesTreeProvider()

    let latestSnapshot: WorkbenchSnapshot = {
        connected: false,
        serverUrl: timeGateway().serverUrl,
        serverNow: Date.now(),
        timeZone: getConfiguredTimeZone(context),
        active: null,
        tree: [],
        flat: [],
        timetables: [],
        entries: [],
        stats: { todayTotalSec: 0, allTimeTotalSec: 0, todaySessionCount: 0 },
    }

    let refreshTimer: ReturnType<typeof setTimeout> | null = null

    const resolveVaultRoot = async (): Promise<string | null> => {
        try {
            const info = await timeGateway().vaultInfo()
            const root = (info?.root || info?.vaultRoot || info?.path || '').trim()
            if (root) return root
        } catch {
            // fall back to local workspace folder
        }
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null
    }

    const resolveRootActivity = (activityId: string): { rootId: string; filePath?: string } => {
        const flat = activitiesProvider.getFlat()
        const byId = new Map<string, TimeActivity>()
        for (const item of flat) {
            if (item && item.id) byId.set(item.id, item)
        }
        let curId = activityId
        const visited = new Set<string>()
        while (curId && !visited.has(curId)) {
            visited.add(curId)
            const cur = byId.get(curId)
            if (!cur || !cur.parentId) break
            curId = cur.parentId
        }
        const rootNode: ActivityTreeNode | undefined = activitiesProvider
            .getTree()
            .find((n) => n.id === curId)
        return { rootId: curId || activityId, filePath: rootNode?.filePath }
    }

    const openFileInEditor = async (candidatePath: string, label: string): Promise<void> => {
        if (!fs.existsSync(candidatePath)) {
            void vscode.window.showWarningMessage(`UniTime：未找到 ${label} 源文件（${candidatePath}）。`)
            return
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(candidatePath))
        await vscode.window.showTextDocument(doc, { preview: false })
    }

    const openUtiForActivity = async (activityId: string, explicitFilePath?: string): Promise<void> => {
        const { rootId, filePath } = resolveRootActivity(activityId)
        const rawPath = explicitFilePath || filePath
        if (rawPath && path.isAbsolute(rawPath)) {
            await openFileInEditor(rawPath, '.uti')
            return
        }
        const vaultRoot = await resolveVaultRoot()
        if (!vaultRoot) {
            void vscode.window.showWarningMessage('UniTime：无法解析当前 Vault 根目录，无法打开 .uti 源文件。')
            return
        }
        const targetPath = rawPath
            ? path.resolve(vaultRoot, rawPath)
            : path.join(vaultRoot, 'UniTime', 'issues', `${rootId}.uti`)
        await openFileInEditor(targetPath, '.uti')
    }

    const openUtpForTimetable = async (timetableId: string, explicitFilePath?: string): Promise<void> => {
        const tt = timetablesProvider.getTimeTables().find((t) => t.id === timetableId)
        const rawPath = explicitFilePath || tt?.filePath
        if (rawPath && path.isAbsolute(rawPath)) {
            await openFileInEditor(rawPath, '.utp')
            return
        }
        const vaultRoot = await resolveVaultRoot()
        if (!vaultRoot) {
            void vscode.window.showWarningMessage('UniTime：无法解析当前 Vault 根目录，无法打开 .utp 源文件。')
            return
        }
        const targetPath = rawPath
            ? path.resolve(vaultRoot, rawPath)
            : path.join(vaultRoot, 'UniTime', 'plans', `${timetableId}.utp`)
        await openFileInEditor(targetPath, '.utp')
    }

    const applyTimeZone = async (timeZone: string): Promise<void> => {
        const cleaned = (timeZone || '').trim()
        if (cleaned && !isValidTimeZone(cleaned)) {
            void vscode.window.showWarningMessage(`UniTime：无效的 IANA 时区「${cleaned}」。`)
            return
        }
        statusBar.setTimeZone(cleaned)
        latestSnapshot = { ...latestSnapshot, timeZone: cleaned }
        workbench.pushSnapshot(latestSnapshot)

        await context.globalState.update(TIMEZONE_STATE_KEY, cleaned)

        try {
            await vscode.workspace
                .getConfiguration('unitime')
                .update('timeZone', cleaned, vscode.ConfigurationTarget.Global)
        } catch {
            // Best-effort mirror to settings.json; ignore write restrictions or malformed settings
        }
    }

    const promptCustomTimeZone = async (): Promise<void> => {
        const current = getConfiguredTimeZone(context)
        const input = await vscode.window.showInputBox({
            prompt: '输入 IANA 时区名（留空则恢复为本机系统时区）',
            placeHolder: '例如：Asia/Seoul、Europe/Paris、America/Chicago、UTC',
            value: current,
            validateInput: (val) => {
                const trimmed = val.trim()
                if (!trimmed) return undefined
                return isValidTimeZone(trimmed) ? undefined : `无法识别的 IANA 时区：${trimmed}`
            },
        })
        if (input === undefined) return
        await applyTimeZone(input.trim())
    }

    const selectTimeZoneInteractive = async (): Promise<void> => {
        const current = getConfiguredTimeZone(context)
        const nowMs = Date.now()
        const items: Array<{ label: string; description?: string; detail?: string; value: string }> =
            COMMON_TIMEZONES.map((tz) => {
                const wc = formatWallClock(nowMs, tz.value)
                const isActive = tz.value === current
                return {
                    label: `${isActive ? '$(check) ' : ''}${tz.label}`,
                    description: `${wc.shortTimeStr} · ${wc.offsetLabel}`,
                    detail: tz.value ? `${wc.dateStr} ${wc.weekdayStr}` : `当前系统：${wc.resolvedTimeZone}`,
                    value: tz.value,
                }
            })
        items.push({
            label: '$(edit) 自定义 IANA 时区…',
            description: '手动输入任意 IANA 时区名（如 Asia/Seoul）',
            value: '__custom__',
        })

        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: current ? `当前目标时区：${current}` : '当前目标时区：本地系统时区',
        })
        if (!picked) return
        if (picked.value === '__custom__') {
            await promptCustomTimeZone()
            return
        }
        await applyTimeZone(picked.value)
    }

    const fetchAndSyncAll = async (opts?: {
        selectTimetableId?: string
        reloadDraft?: boolean
    }): Promise<WorkbenchSnapshot> => {
        const gw = timeGateway()
        const serverUrl = gw.serverUrl
        const timeZone = getConfiguredTimeZone(context)
        try {
            const [clockRes, treeRes, ttRes, entriesRes, statsRes] = await Promise.all([
                gw.clockStatus(),
                gw.activitiesTree(),
                gw.timetablesList(),
                gw.entriesList({ sinceTs: startOfTodayMs(), limit: 100 }),
                gw.statsSummary(),
            ])

            latestSnapshot = {
                connected: true,
                serverUrl,
                serverNow: clockRes.serverNow ?? Date.now(),
                timeZone,
                active: clockRes.active ?? null,
                tree: treeRes.tree ?? [],
                flat: treeRes.flat ?? [],
                timetables: ttRes.timetables ?? [],
                entries: entriesRes.entries ?? [],
                stats: {
                    todayTotalSec: statsRes.todayTotalSec ?? 0,
                    allTimeTotalSec: statsRes.allTimeTotalSec ?? 0,
                    todaySessionCount: statsRes.todaySessionCount ?? 0,
                },
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            latestSnapshot = {
                ...latestSnapshot,
                connected: false,
                serverUrl,
                timeZone,
                error: message,
            }
        }

        statusBar.setTimeZone(timeZone)
        statusBar.update(latestSnapshot.active, latestSnapshot.serverNow)
        activitiesProvider.updateData(latestSnapshot.tree, latestSnapshot.flat)
        timetablesProvider.updateData(latestSnapshot.timetables)
        workbench.pushSnapshot(latestSnapshot, opts)
        return latestSnapshot
    }

    const scheduleDebouncedRefresh = (): void => {
        if (refreshTimer) clearTimeout(refreshTimer)
        refreshTimer = setTimeout(() => {
            refreshTimer = null
            void fetchAndSyncAll()
        }, 250)
    }

    const statusBar = new UniTimeStatusBar(
        {
            onNextSegment: async () => {
                try {
                    const res = await timeGateway().clockNextSegment()
                    if (res.finished) {
                        void vscode.window.showInformationMessage('UniTime：计划时间表已全部完成并保存。')
                    }
                } catch (err) {
                    void vscode.window.showErrorMessage(
                        `UniTime 切换分段失败：${err instanceof Error ? err.message : String(err)}`,
                    )
                }
                await fetchAndSyncAll()
            },
            onStopAndSave: async () => {
                try {
                    await timeGateway().clockStop({ discard: false })
                } catch (err) {
                    void vscode.window.showErrorMessage(
                        `UniTime 结束计时失败：${err instanceof Error ? err.message : String(err)}`,
                    )
                }
                await fetchAndSyncAll()
            },
        },
        getConfiguredTimeZone(context),
    )

    const workbench = new UniTimeWorkbenchPanel({
        fetchSnapshot: () => fetchAndSyncAll(),
        afterMutation: async (opts) => {
            await fetchAndSyncAll(opts)
        },
        onSetTimeZone: async (tz) => {
            await applyTimeZone(tz)
        },
        onPromptCustomTimeZone: async () => {
            await promptCustomTimeZone()
        },
        onOpenUtiFile: async (activityId) => {
            await openUtiForActivity(activityId)
        },
        onOpenUtpFile: async (timetableId) => {
            await openUtpForTimetable(timetableId)
        },
    })

    const activitiesTreeView = vscode.window.createTreeView('unitime.activities', {
        treeDataProvider: activitiesProvider,
        showCollapseAll: true,
    })
    const timetablesTreeView = vscode.window.createTreeView('unitime.timetables', {
        treeDataProvider: timetablesProvider,
    })

    // Helper pickers for QuickStart commands
    const pickActivity = async (placeHolder: string): Promise<TimeActivity | undefined> => {
        if (activitiesProvider.getFlat().length === 0) {
            await fetchAndSyncAll()
        }
        const flatTree = flattenActivityTree(activitiesProvider.getTree())
        const flat = activitiesProvider.getFlat()
        if (flatTree.length === 0) {
            void vscode.window.showWarningMessage('UniTime：暂无事项，请先创建事项。')
            return undefined
        }
        const picks = flatTree.map((item) => {
            const hint = resolveDefaultLeafHint(flat, item.id)
            const indent = item.depth > 0 ? `${'  '.repeat(item.depth)}└ ` : ''
            return {
                label: `${indent}${item.name}`,
                description: item.isDefaultBucket ? '(默认落点)' : undefined,
                detail:
                    hint && hint.isRedirected
                        ? `直接计时将自动归入默认子事项：${hint.targetName}`
                        : undefined,
                activity: item as TimeActivity,
            }
        })
        const chosen = await vscode.window.showQuickPick(picks, { placeHolder })
        return chosen?.activity
    }

    const pickTimetable = async (placeHolder: string): Promise<TimeTable | undefined> => {
        if (timetablesProvider.getTimeTables().length === 0) {
            await fetchAndSyncAll()
        }
        const list = timetablesProvider.getTimeTables()
        if (list.length === 0) {
            void vscode.window.showWarningMessage('UniTime：暂无时间表预设。')
            return undefined
        }
        const picks = list.map((tt) => {
            const totalMin = Math.round(
                (tt.segments.reduce((s, seg) => s + (seg.durationSec || 0), 0) *
                    Math.max(1, tt.repeatCount || 1)) /
                    60,
            )
            return {
                label: tt.name,
                description: `${tt.segments.length} 段 · ${totalMin}m`,
                detail: tt.description,
                timetable: tt,
            }
        })
        const chosen = await vscode.window.showQuickPick(picks, { placeHolder })
        return chosen?.timetable
    }

    // ---------- Register Commands ----------

    context.subscriptions.push(
        statusBar,
        activitiesProvider,
        timetablesProvider,
        activitiesTreeView,
        timetablesTreeView,
        workbench,

        vscode.commands.registerCommand('unitime.openWorkbench', async (opts?: OpenWorkbenchOptions) => {
            await workbench.open(opts)
        }),

        vscode.commands.registerCommand('unitime.refresh', async () => {
            await fetchAndSyncAll()
        }),

        vscode.commands.registerCommand('unitime.selectTimeZone', async () => {
            await selectTimeZoneInteractive()
        }),

        vscode.commands.registerCommand('unitime.openUtiFile', async (arg?: ActivityTreeItem | string) => {
            try {
                if (typeof arg === 'string') {
                    await openUtiForActivity(arg)
                    return
                }
                const target = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择要打开 .uti 源文件的事项')
                if (!target) return
                await openUtiForActivity(target.id, (target as ActivityTreeNode).filePath)
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 打开 .uti 文件失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.openUtpFile', async (arg?: TimeTableTreeItem | string) => {
            try {
                if (typeof arg === 'string') {
                    await openUtpForTimetable(arg)
                    return
                }
                const target =
                    arg instanceof TimeTableTreeItem ? arg.timetable : await pickTimetable('选择要打开 .utp 源文件的时间表')
                if (!target) return
                await openUtpForTimetable(target.id, target.filePath)
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 打开 .utp 文件失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.quickStartFree', async (arg?: ActivityTreeItem) => {
            try {
                const activity = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择要自由计时的事项')
                if (!activity) return
                await timeGateway().clockStart({ mode: 'free', activityId: activity.id })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 启动自由计时失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand(
            'unitime.quickStartPlan',
            async (arg?: ActivityTreeItem | TimeTableTreeItem) => {
                try {
                    let activity: TimeActivity | undefined
                    let timetable: TimeTable | undefined

                    if (arg instanceof ActivityTreeItem) {
                        activity = arg.node
                        timetable = await pickTimetable(`为「${activity.name}」选择时间表`)
                    } else if (arg instanceof TimeTableTreeItem) {
                        timetable = arg.timetable
                        activity = await pickActivity(`为时间表「${timetable.name}」选择事项`)
                    } else {
                        activity = await pickActivity('选择计划模式计时的事项')
                        if (!activity) return
                        timetable = await pickTimetable(`为「${activity.name}」选择时间表`)
                    }

                    if (!activity || !timetable) return
                    await timeGateway().clockStart({
                        mode: 'plan',
                        activityId: activity.id,
                        timetableId: timetable.id,
                    })
                    await fetchAndSyncAll()
                } catch (err) {
                    void vscode.window.showErrorMessage(
                        `UniTime 启动计划计时失败：${err instanceof Error ? err.message : String(err)}`,
                    )
                }
            },
        ),

        vscode.commands.registerCommand('unitime.clockAction', async () => {
            const active = statusBar.getActiveClock()
            if (!active) {
                const pick = await vscode.window.showQuickPick(
                    [
                        { label: '$(watch) 打开 UniTime 工作台', action: 'workbench' },
                        { label: '$(play) 开始自由计时', action: 'free' },
                        { label: '$(calendar) 开始计划模式计时', action: 'plan' },
                        { label: '$(globe) 切换目标时区…', action: 'timezone' },
                    ],
                    { placeHolder: 'UniTime：当前空闲' },
                )
                if (!pick) return
                if (pick.action === 'workbench') {
                    await workbench.open({ tab: 'clock' })
                } else if (pick.action === 'free') {
                    await vscode.commands.executeCommand('unitime.quickStartFree')
                } else if (pick.action === 'plan') {
                    await vscode.commands.executeCommand('unitime.quickStartPlan')
                } else if (pick.action === 'timezone') {
                    await selectTimeZoneInteractive()
                }
                return
            }

            const items: Array<{ label: string; action: string }> = [
                active.status === 'running'
                    ? { label: '$(debug-pause) 暂停计时', action: 'pause' }
                    : { label: '$(play) 继续计时', action: 'resume' },
            ]
            if (active.mode === 'plan') {
                items.push({ label: '$(debug-step-over) 进入下一段', action: 'next' })
            }
            items.push(
                { label: '$(primitive-square) 结束并保存', action: 'stop' },
                { label: '$(trash) 放弃本次计时', action: 'discard' },
                { label: '$(globe) 切换目标时区…', action: 'timezone' },
                { label: '$(watch) 打开 UniTime 工作台', action: 'workbench' },
            )

            const chosen = await vscode.window.showQuickPick(items, {
                placeHolder: `UniTime：${active.resolvedActivityName || active.requestedActivityName}`,
            })
            if (!chosen) return

            try {
                if (chosen.action === 'workbench') {
                    await workbench.open({ tab: 'clock' })
                    return
                }
                if (chosen.action === 'timezone') {
                    await selectTimeZoneInteractive()
                    return
                }
                if (chosen.action === 'pause') await timeGateway().clockPause()
                else if (chosen.action === 'resume') await timeGateway().clockResume()
                else if (chosen.action === 'next') await timeGateway().clockNextSegment()
                else if (chosen.action === 'stop') await timeGateway().clockStop({ discard: false })
                else if (chosen.action === 'discard') await timeGateway().clockStop({ discard: true })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 时钟控制失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.activities.createRoot', async () => {
            const name = await vscode.window.showInputBox({
                prompt: '输入新顶层事项的名称',
                placeHolder: '例如：科研 / 工程开发 / 阅读',
            })
            if (!name?.trim()) return
            try {
                await timeGateway().activitiesCreate({ name: name.trim(), parentId: null })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 创建事项失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.activities.createChild', async (arg?: ActivityTreeItem) => {
            const parent = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择父事项')
            if (!parent) return
            const name = await vscode.window.showInputBox({
                prompt: `在「${parent.name}」下新建子事项`,
                placeHolder: '子事项名称',
            })
            if (!name?.trim()) return
            try {
                await timeGateway().activitiesCreate({ name: name.trim(), parentId: parent.id })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 创建子事项失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.activities.rename', async (arg?: ActivityTreeItem) => {
            const target = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择要重命名的事项')
            if (!target) return
            const name = await vscode.window.showInputBox({
                prompt: `重命名事项「${target.name}」`,
                value: target.name,
            })
            if (!name?.trim() || name.trim() === target.name) return
            try {
                await timeGateway().activitiesUpdate({ id: target.id, name: name.trim() })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 重命名失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.activities.setDefaultChild', async (arg?: ActivityTreeItem) => {
            const target = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择要设为默认落点的子事项')
            if (!target || !target.parentId) {
                void vscode.window.showWarningMessage('UniTime：仅子事项可设为父事项默认落点。')
                return
            }
            try {
                await timeGateway().activitiesSetDefaultChild({
                    parentId: target.parentId,
                    childId: target.id,
                })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 设置默认落点失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        vscode.commands.registerCommand('unitime.activities.delete', async (arg?: ActivityTreeItem) => {
            const target = arg instanceof ActivityTreeItem ? arg.node : await pickActivity('选择要删除的事项')
            if (!target) return
            const confirm = await vscode.window.showWarningMessage(
                `确认删除事项「${target.name}」及其所有子事项？`,
                { modal: true },
                '删除',
            )
            if (confirm !== '删除') return
            try {
                await timeGateway().activitiesDelete({ id: target.id })
                await fetchAndSyncAll()
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `UniTime 删除事项失败：${err instanceof Error ? err.message : String(err)}`,
                )
            }
        }),

        // Subscribe to cross-client `time` mutations via WebSocket (zero polling when idle)
        timeGateway().onMutationEvent(() => {
            scheduleDebouncedRefresh()
        }),

        // Reconnect WS & refresh when serverUrl or timeZone configuration changes
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('unitime.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
                timeGateway().reconnectWs()
                void fetchAndSyncAll()
            }
            if (e.affectsConfiguration('unitime.timeZone')) {
                const tz = (vscode.workspace.getConfiguration('unitime').get<string>('timeZone') ?? '').trim()
                if (!tz || isValidTimeZone(tz)) {
                    void context.globalState.update(TIMEZONE_STATE_KEY, tz)
                    statusBar.setTimeZone(tz)
                    latestSnapshot = { ...latestSnapshot, timeZone: tz }
                    workbench.pushSnapshot(latestSnapshot)
                }
            }
        }),

        new vscode.Disposable(() => {
            if (refreshTimer) {
                clearTimeout(refreshTimer)
                refreshTimer = null
            }
        }),
    )

    // Initial hydration (single burst on startup; zero idle polling afterward)
    void fetchAndSyncAll()
}

export function deactivate(): void {
    disposeTimeGateway()
}
