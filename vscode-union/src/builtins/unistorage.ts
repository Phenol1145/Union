import * as crypto from 'node:crypto'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
    DatasetRuntimeController,
    tryGetVscodeApi,
    getStorageDatasetCoordinator,
    SHARED_DATASET_COMMAND_MAP,
    type DatasetCategory,
    type HostCapabilitiesFacade,
    type HostCommandsFacade,
    type HostUiFacade,
    type HostWebviewPanelLike,
    type HostWebviewViewLike,
} from '../../../vscode-unimaterials/src/datasets/singleHostEngine'
import { UNISTORAGE_EXCLUSIVE_DATASET_ALIAS } from '../../../vscode-unimaterials/src/datasetAliases'
import { buildInspectorHtml } from '../../../vscode-unimaterials/src/inspectorHtml'
import { createDatasetLogicalTree } from './unistorageLogicalTree.js'
import { createDatasetTree } from './unistorageDatasets.js'
import { isAlgorithmEntry, openAlgorithmDataset } from './unistorageAlgorithm.js'
import { createStorageNav, datasetTarget, storageTabs } from './unistorageNav.js'
import { BUILTIN_SYSTEM_TABLES, isSystemTableId } from '../../../vscode-unimaterials/src/systemTablesHelpers'
import { InspectorHub } from '../../../vscode-unimaterials/src/inspectorHub'
import { listStorageMetaKeys, upsertStorageEntryMeta } from '../../../vscode-unimaterials/src/materialsHelpers'
import { createStorageWorkbench, type OpenWorkbenchOptions } from '../../../vscode-unimaterials/src/workbenchPanel'

export const moduleId = 'unistorage'
export const canonicalId = 'union.unistorage'

export async function setup(api: SubpluginApi): Promise<void> {
    type Selection = { viewId: string; scope: string }
    const ui = api.hostService<HostUiFacade & {
        refreshTreeView?(viewId: string): void
        selectedTreeItem?(viewId: string): unknown
        getDatasetView?(): Selection | undefined
        setDatasetView?(value?: Selection): PromiseLike<void>
        bindDatasetDrop?(drop: (source: unknown, target?: unknown) => Promise<unknown>): { dispose(): void }
    }>('union.vscodeUi')
    const code = tryGetVscodeApi()
    const capabilities = api.hostService<HostCapabilitiesFacade>('union.capabilities')
    const commands = api.hostService<HostCommandsFacade>('union.commands')
    const coordinator = getStorageDatasetCoordinator(capabilities)
    const { registry, viewTypes } = ui.getModuleMetadata(moduleId)

    const controller = new DatasetRuntimeController({
        api: api as unknown as Parameters<typeof DatasetRuntimeController.prototype.resolveServerUrl> extends never ? never : ConstructorParameters<typeof DatasetRuntimeController>[0]['api'],
        shortId: 'unistorage',
    })

    const openPanels = new Set<HostWebviewPanelLike>()
    const ownedCommandHandles: Array<{ dispose(): void }> = []
    const sharedAliasHandles = new Map<string, { dispose(): void }>()
    let disposed = false
    let ownedRegistered = false

    const commandHandlers = new Map<string, (...args: unknown[]) => unknown>()

    const ensureOwnedCommandsRegistered = (): boolean => {
        if (disposed) return false
        const mod = capabilities.getModule(api.id)
        if (!mod || mod.state !== 'active') return false
        if (!ownedRegistered) {
            for (const [cmdId, handler] of commandHandlers.entries()) {
                ownedCommandHandles.push(
                    commands.registerCommand({
                        id: cmdId,
                        ownerModuleId: api.id,
                        requiredCapability: 'command.register',
                        handler,
                        fallbackHandler: (reason) => ({
                            ok: false,
                            moduleId,
                            commandId: cmdId,
                            reason,
                            fallback: true,
                        }),
                    }),
                )
            }
            ownedRegistered = true
        }
        controller.ensureKeybindingsRegistered()
        return true
    }

    const registerOwnedCommand = (cmdId: string, handler: (...args: unknown[]) => unknown): void => {
        commandHandlers.set(cmdId, handler)
        api.registerContribution('command', cmdId, handler)
    }

    const extractDatasetArg = (arg: unknown): {
        category?: DatasetCategory
        id?: string
        name?: string
        serverUrl?: string
        autoLoad?: boolean
    } => {
        if (arg && typeof arg === 'object') {
            const rec = arg as Record<string, unknown>
            return {
                category: typeof rec.category === 'string' ? (rec.category as DatasetCategory) : undefined,
                id: typeof rec.id === 'string' ? rec.id : undefined,
                name: typeof rec.name === 'string' ? rec.name : undefined,
                serverUrl: typeof rec.serverUrl === 'string' ? rec.serverUrl : undefined,
                autoLoad: typeof rec.autoLoad === 'boolean' ? rec.autoLoad : undefined,
            }
        }
        return {}
    }

    const inspector = new InspectorHub()
    let workbenchUrl: string | undefined
    const workbench = createStorageWorkbench({
        inspector,
        client: () => controller.getGatewayClient(workbenchUrl),
        createPanel: () => {
            const panel = ui.openSkeletonPanel({
                moduleId,
                viewType: 'unistorage.workbench',
                title: 'UniStorage 三域统一存储工作台',
                html: '',
            })
            const webviewOptions = { enableScripts: true, localResourceRoots: [] }
            panel.webview.options = webviewOptions
            openPanels.add(panel)
            panel.onDidDispose(() => {
                openPanels.delete(panel)
                inspector.clear()
            })
            return panel as unknown as import('vscode').WebviewPanel
        },
    })

    const refreshNav = () => ui.refreshTreeView?.('unistorage.nav')
    const refreshDatasets = () => ui.refreshTreeView?.('unistorage.datasets')
    const clientForTree = () => controller.getGatewayClient()
    const nav = code?.TreeItem && createStorageNav(code, clientForTree)
    const datasets = code?.TreeItem && createDatasetTree(code, clientForTree)
    const openDynamics = async (options: Parameters<typeof controller.openDynamics>[0]) => ({
        ...await controller.openDynamics(options), moduleId, canonicalId: api.id, commandId: 'unistorage.openDynamics',
    })
    const logical = code?.TreeItem && createDatasetLogicalTree(code, clientForTree, refreshDatasets,
        async (dataset, vfs) => {
            const session = await controller.openSession({
                ...dataset, vfs, autoLoad: true, serverUrl: clientForTree().currentServerUrl,
            })
            return { ok: true, sessionId: session.sessionId, snapshot: controller.getSnapshot(session.sessionId) }
        },
        (dataset, vfs) => openDynamics({ ...dataset, vfs, serverUrl: clientForTree().currentServerUrl }))
    if (logical) {
        const drop = ui.bindDatasetDrop?.(async (source,target) =>
            isAlgorithmEntry(source) || isAlgorithmEntry(target) ? {ok:false,reason:'READ_ONLY'} : logical.drop(source,target))
        if (drop) api.registerDisposable(drop)
        api.registerDisposable({ dispose: () => logical.clear() })
    }

    let restoring: Promise<unknown> | undefined
    function restoreDatasetView() {
        if (!logical || restoring) return restoring
        const saved = ui.getDatasetView?.()
        restoring = typeof saved?.viewId === 'string' && saved.viewId && typeof saved.scope === 'string' && saved.scope
            ? logical.select(saved.viewId, saved.scope) : Promise.resolve()
        return restoring
    }
    const isLogicalRow = (arg: unknown) => typeof (arg as { viewId?: unknown })?.viewId === 'string'
    const refreshProjection = () => logical?.active()
        ? logical.run('unistorage.refreshDatasets') : refreshDatasets()
    workbench.setWorkbenchMutationListener(() => {
        refreshNav()
        if (logical?.active()) void refreshProjection()
    })

    const editDataset = async (command: string, arg?: unknown) => {
        const result = await controller.editorCommand(command, datasetTarget(arg))
        if (result.ok && command !== 'unistorage.openDataset') refreshDatasets()
        if (!result.ok && 'reason' in result && result.reason !== 'CANCELLED' && result.reason !== 'EMPTY_DATASET_LIST') {
            void code?.window.showWarningMessage('UniStorage 数据集操作未完成 (' + result.reason + ')。')
        }
        return result
    }
    const specificHandlers: Record<string, (...args: unknown[]) => unknown> = {
        'unistorage.selectDatasetView': async (arg?: unknown) => {
            if (!logical) return { ok: false, reason: 'NO_LOGICAL_VIEW' }
            const { baseViewId, vaultScope } = (arg ?? {}) as { baseViewId?: unknown; vaultScope?: unknown }
            if (baseViewId && (typeof vaultScope !== 'string' || !vaultScope)) {
                void code?.window.showWarningMessage('无法确认资料库，请更新资料库服务并刷新侧栏。')
                return { ok: false, reason: 'MISSING_VAULT_SCOPE' }
            }
            restoring = Promise.resolve()
            const result = await logical.select(typeof arg === 'string' ? arg :
                typeof baseViewId === 'string' ? baseViewId : undefined, typeof vaultScope === 'string' ? vaultScope : undefined)
            if (result.ok) {
                await ui.setDatasetView?.(logical.selected())
                if (baseViewId) await code?.commands.executeCommand('unistorage.datasets.focus')
            } else if (baseViewId && 'reason' in result && result.reason === 'CANCELLED') {
                void code?.window.showWarningMessage('资料库已切换，请刷新侧栏后重新选择。')
            }
            return result
        },
        'unistorage.openWorkbench': async (arg?: unknown) => {
            const opts = (arg && typeof arg === 'object' ? arg : {}) as OpenWorkbenchOptions & { serverUrl?: string }
            workbenchUrl = opts.serverUrl
            await workbench.openUniStorageWorkbench(opts)
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unistorage.openWorkbench' }
        },
        'unimaterials.openWorkbench': async (...args: unknown[]) => {
            return commandHandlers.get('unistorage.openWorkbench')!(...args)
        },
        'unistorage.views.create': async () => {
            const view = await nav?.createView()
            if (!view) return {ok:false, reason:'CANCELLED'}
            refreshNav()
            workbenchUrl = undefined
            await workbench.openUniStorageWorkbench({domain:'views', baseViewId:view.id})
            return {ok:true, moduleId, baseViewId:view.id}
        },
        'unistorage.openSpace': async (arg?: unknown) => {
            const raw = (arg && typeof arg === 'object' ? arg : {}) as OpenWorkbenchOptions & {
                space?: string; options?: OpenWorkbenchOptions
            }
            const selected = raw.options ?? raw
            const key = typeof arg === 'string' ? arg : selected.tab ?? raw.space
            const tab = storageTabs.find(t => t === key) ?? (await code?.window.showQuickPick(
                storageTabs.map(tab => ({label:tab,tab})), {placeHolder:'选择存储域'}))?.tab
            if (!tab) return { ok:false, reason:'CANCELLED' }
            const location = tab === 'materials' ? { materialZone:selected?.materialZone ?? '' }
                : tab === 'workspace' ? {workspaceDir:selected?.workspaceDir ?? '', workspaceFile:selected?.workspaceFile}
                : {productDir:selected?.productDir ?? '', productFile:selected?.productFile}
            workbenchUrl = undefined
            await workbench.openUniStorageWorkbench({tab, domain:'physical', ...location})
            return { ok:true, moduleId, tab }
        },
        'unistorage.openSystemTable': async (arg?: unknown) => {
            const id = typeof arg === 'string' ? arg : (arg as {tableId?: unknown})?.tableId
            const tableId = isSystemTableId(id) ? id : (await code?.window.showQuickPick(
                BUILTIN_SYSTEM_TABLES.map(t => ({label:t.name,tableId:t.id})), {placeHolder:'选择系统表'}))?.tableId
            if (!tableId) return { ok:false, reason:'CANCELLED' }
            workbenchUrl = undefined
            await workbench.openSystemTableInWorkbench(tableId)
            return {ok:true, moduleId, tableId}
        },
        'unistorage.refresh': async () => {
            refreshNav()
            await refreshProjection()
            await workbench.refreshOpenWorkbench()
            return {ok:true, moduleId, commandId:'unistorage.refresh'}
        },
        'unistorage.checkServer': async () => {
            await clientForTree().storage.views.list()
            await specificHandlers['unistorage.refresh']()
            void code?.window.showInformationMessage('UniStorage 已连接资料库。')
            return {ok:true, moduleId}
        },
        'unistorage.setServerUrl': () => code?.commands.executeCommand('workbench.action.openSettings', 'unistorage.serverUrl'),
        'unistorage.focusBottomInspector': () => code?.commands.executeCommand('unistorage.bottomInspector.focus'),
        'unistorage.openDataset': async (arg?: unknown) => {
            if (!isAlgorithmEntry(arg)) return editDataset('unistorage.openDataset', arg)
            const result = await openAlgorithmDataset(arg, ui, clientForTree, openPanels, () => disposed)
            if (!result.ok && !disposed) void code?.window.showWarningMessage('题库已变更，请刷新侧栏后重新打开。')
            return result
        },
        'unistorage.newDataset': (arg?: unknown) => editDataset('unistorage.newDataset', arg),
        'unistorage.renameDatasetItem': (arg?: unknown) => editDataset('unistorage.renameDatasetItem', arg),
        'unistorage.openQueryConsole': async () => {
            const panel = controller.openQueryConsole()
            openPanels.add(panel)
            panel.onDidDispose(() => openPanels.delete(panel))
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unistorage.openQueryConsole' }
        },
        'unistorage.openDynamics': async (arg?: unknown) => {
            if (isLogicalRow(arg) || (arg as { projection?: unknown })?.projection === 'datasets') {
                await restoreDatasetView()
                if (!logical?.active()) return { ok: false, reason: 'NO_LOGICAL_VIEW' }
                return logical.run('unistorage.openDynamics', arg)
            }
            return openDynamics(extractDatasetArg(datasetTarget(arg)))
        },
        'unistorage.saveDatasetItem': (arg?: unknown) => controller.editorCommand('unistorage.saveDatasetItem', arg),
        'unistorage.reloadDatasetItem': (arg?: unknown) => controller.editorCommand('unistorage.reloadDatasetItem', arg),
        'unistorage.refreshDatasets': async () => {
            await refreshProjection()
            await workbench.refreshOpenWorkbench()
            return { ok: true, moduleId, commandId: 'unistorage.refreshDatasets' }
        },
        'unistorage.deleteDatasetItem': async (arg?: unknown) => {
            const opts = extractDatasetArg(datasetTarget(arg))
            if (opts.id) {
                if (code && await code.window.showWarningMessage(
                    '确认删除数据集「' + (opts.name ?? opts.id) + '」？', {modal:true}, '删除') !== '删除') {
                    return {ok:false,reason:'CANCELLED'}
                }
                const client = controller.getGatewayClient(opts.serverUrl)
                const res = await client.call<Record<string, unknown>>('dataset', 'delete', {
                    category: opts.category ?? 'tables',
                    id: opts.id,
                })
                refreshDatasets()
                return {
                    ok: true,
                    moduleId,
                    canonicalId: api.id,
                    commandId: 'unistorage.deleteDatasetItem',
                    ...res,
                }
            }
            void code?.window.showInformationMessage('请先在侧栏中选择要删除的数据集。')
            return {ok:false, moduleId, reason:'NO_DATASET_SELECTED'}
        },
    }

    const useSelection = new Set(['unistorage.selectLogicalMove', 'unistorage.moveLogicalHere',
        'unistorage.renameLogicalEntry', 'unistorage.removeLogicalEntry', 'unistorage.newLogicalFolder'])
    for (const id of [...useSelection, 'unistorage.openLogicalDataset',
        'unistorage.cancelLogicalMove', 'unistorage.restoreLogicalEntry']) {
        specificHandlers[id] = async (arg?: unknown) => {
            await restoreDatasetView()
            if (!logical?.active()) return { ok: false, reason: 'NO_LOGICAL_VIEW' }
            const target = arg ?? (useSelection.has(id) ? ui.selectedTreeItem?.('unistorage.datasets') : undefined)
            if (isAlgorithmEntry(target)) return { ok:false, reason:'READ_ONLY' }
            return logical.run(id, target)
        }
    }
    const physicalCommands = new Set(['unistorage.openDataset', 'unistorage.newDataset',
        'unistorage.renameDatasetItem', 'unistorage.deleteDatasetItem'])
    for (const cmdId of registry.commands) {
        const handler = specificHandlers[cmdId]
        registerOwnedCommand(cmdId, async (...args: unknown[]) => {
            if (!handler) {
                void ui.showNotification('当前单宿主尚未支持此 UniStorage 命令 (' + cmdId + ')。')
                return { ok:false, moduleId, commandId:cmdId, reason:'UNSUPPORTED_COMMAND' }
            }
            try {
                if (cmdId !== 'unistorage.openDataset' && isAlgorithmEntry(args[0])) {
                    return { ok:false, reason:'READ_ONLY' }
                }
                if (physicalCommands.has(cmdId) && (isLogicalRow(args[0]) || logical?.active() &&
                    (cmdId === 'unistorage.deleteDatasetItem' || cmdId === 'unistorage.renameDatasetItem'))) {
                    void code?.window.showWarningMessage('要修改原件，请先切回原件列表。')
                    return { ok: false, reason: 'LOGICAL_VIEW' }
                }
                return await handler(...args)
            } catch (error) {
                if (!code) throw error
                void code.window.showErrorMessage('UniStorage 操作未完成，请检查资料库连接和访问权限 (' + cmdId + ')。')
                return {ok:false, moduleId, commandId:cmdId, reason:'OPERATION_FAILED'}
            }
        })
    }

    // Exclusive runtime alias owned by UniStorage regardless of UniData state
    registerOwnedCommand(UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.aliasCommand, async (...args: unknown[]) => {
        const target = commandHandlers.get(UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.targetCommand)
        if (!target) {
            return { ok: false, moduleId, commandId: UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.aliasCommand, reason: 'TARGET_MISSING' }
        }
        return target(...args)
    })

    // Coordinate the 10 shared `unidataset.*` commands via host capability table (NOT legacy extensions.getExtension)
    const syncSharedAliases = (): void => {
        if (disposed) return
        const unidataOwned = coordinator.isUniDataOwned(capabilities)
        if (unidataOwned) {
            for (const [aliasCmd, handle] of sharedAliasHandles.entries()) {
                try {
                    handle.dispose()
                } catch {
                    // ignore
                }
                sharedAliasHandles.delete(aliasCmd)
            }
            return
        }
        if (!ensureOwnedCommandsRegistered()) return
        for (const [aliasCmd, targetCmd] of Object.entries(SHARED_DATASET_COMMAND_MAP)) {
            if (sharedAliasHandles.has(aliasCmd)) continue
            const handle = commands.registerCommand({
                id: aliasCmd,
                ownerModuleId: api.id,
                requiredCapability: 'command.register',
                handler: async (...args: unknown[]) => {
                    const target = commandHandlers.get(targetCmd)
                    if (!target) {
                        return { ok: false, moduleId, commandId: aliasCmd, reason: 'TARGET_MISSING' }
                    }
                    return target(...args)
                },
                fallbackHandler: (reason) => ({
                    ok: false,
                    moduleId,
                    commandId: aliasCmd,
                    reason,
                    fallback: true,
                }),
            })
            sharedAliasHandles.set(aliasCmd, handle)
        }
    }

    coordinator.syncListeners.add(syncSharedAliases)
    const schedulePostActivateSync = (attemptsLeft = 64): void => {
        queueMicrotask(() => {
            if (disposed) return
            if (ensureOwnedCommandsRegistered()) {
                syncSharedAliases()
                return
            }
            if (attemptsLeft > 0) schedulePostActivateSync(attemptsLeft - 1)
        })
    }
    schedulePostActivateSync()

    // If UniData is disabled when UniStorage sets up, also register ContributionRegistry routers
    // that delegate to UniData if UniData is later re-enabled and activated.
    if (!coordinator.isUniDataOwned(capabilities)) {
        for (const [aliasCmd, targetCmd] of Object.entries(SHARED_DATASET_COMMAND_MAP)) {
            api.registerContribution('command', aliasCmd, async (...args: unknown[]) => {
                const unidataHandler = coordinator.unidataHandlers.get(aliasCmd)
                if (unidataHandler && coordinator.isUniDataOwned(capabilities)) {
                    return unidataHandler(...args)
                }
                const target = commandHandlers.get(targetCmd)
                return target ? target(...args) : { ok: false, moduleId, commandId: aliasCmd }
            })
        }
    }

    // Views
    for (const viewId of registry.views) {
        const vType = viewTypes[viewId] || 'tree'
        if (vType === 'webview' || viewId === 'unistorage.bottomInspector') {
            api.registerContribution('view', viewId, (rawView: unknown) => {
                const webviewView = rawView as HostWebviewViewLike
                webviewView.webview.options = { enableScripts: true }
                const send = () => webviewView.webview.postMessage?.({ type: 'state', state: inspector.getState() })
                const subscription = inspector.onDidChangeState(() => { void send() })
                const receiver = webviewView.webview.onDidReceiveMessage?.(async raw => {
                    if (disposed || !raw || typeof raw !== 'object') return
                    const msg = raw as Record<string, unknown>
                    if (msg.type === 'ready') return send()
                    const entry = inspector.getState().entry
                    if (!entry || entry.physicalId !== msg.physicalId || msg.type !== 'metaUpsert') return
                    inspector.setSaving(true)
                    try {
                        const client = controller.getGatewayClient(workbenchUrl)
                        const saved = await upsertStorageEntryMeta(client, {
                            physicalId: entry.physicalId,
                            entryKind: entry.kind,
                            note: typeof msg.note === 'string' ? msg.note : undefined,
                            tags: Array.isArray(msg.tags) ? msg.tags.map(String) : undefined,
                            rating: typeof msg.rating === 'number' ? msg.rating : undefined,
                            status: typeof msg.status === 'string' ? msg.status : undefined,
                            properties: msg.properties && typeof msg.properties === 'object' && !Array.isArray(msg.properties)
                                ? msg.properties as Parameters<typeof upsertStorageEntryMeta>[1]['properties'] : undefined,
                        })
                        inspector.updateMeta(saved, await listStorageMetaKeys(client))
                        await workbench.handleBottomInspectorMetaSaved(saved)
                    } catch (error) {
                        inspector.setSaving(false, error instanceof Error ? error.message : String(error))
                    }
                })
                const dispose = () => { receiver?.dispose(); subscription.dispose() }
                webviewView.onDidDispose?.(dispose)
                api.registerDisposable({ dispose })
                webviewView.webview.html = buildInspectorHtml(crypto.randomBytes(16).toString('hex'))
                return { ok: true, viewId, type: 'webview' }
            })
        } else {
            api.registerContribution('view', viewId, async (parent?: unknown) => {
                if (viewId !== 'unistorage.datasets') return nav?.children(parent) ?? []
                await restoreDatasetView()
                if (logical?.active()) return datasets?.logicalChildren(logical, parent) ?? []
                return isLogicalRow(parent) ? [] : datasets?.children(parent) ?? []
            })
        }
    }

    // CustomEditor: unistorage.dataset-editor
    for (const viewType of registry.customEditors) {
        api.registerContribution('customEditor', viewType, async (rawPayload: unknown) => {
            const payload = rawPayload as {
                readonly uri: string
                readonly fsPath?: string
                readonly webviewPanel: HostWebviewPanelLike
                readonly serverUrl?: string
                readonly autoLoad?: boolean
            }
            const session = await controller.openCustomEditor({
                uri: payload.uri,
                fsPath: payload.fsPath,
                webviewPanel: payload.webviewPanel,
                serverUrl: payload.serverUrl,
                autoLoad: payload.autoLoad ?? false,
            })
            return {
                ok: true,
                moduleId,
                viewType,
                uri: payload.uri,
                sessionId: session.sessionId,
            }
        })
    }

    // Languages
    for (const langId of registry.languages) {
        api.registerContribution('language', langId, (docUri?: unknown) => ({
            ok: true,
            moduleId,
            languageId: langId,
            uri: typeof docUri === 'string' ? docUri : null,
        }))
    }

    // Session & ownership inspection event bridge
    api.registerContribution('event', 'unistorage.session', async (rawReq?: unknown) => {
        ensureOwnedCommandsRegistered()
        syncSharedAliases()
        const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'ownershipSnapshot' }) as Record<string, unknown>
        // Legacy inspection helpers use dataset.save/delete directly. A logical
        // session must keep going through its bound editor, even after a view switch.
        if (req.action === 'deleteRow' || req.action === 'deleteCell' || req.action === 'deleteDataset') {
            const requiresSession = req.action !== 'deleteDataset' || req.sessionId !== undefined
            if (isLogicalRow(req) || (requiresSession && !controller.isOriginalSession(String(req.sessionId))) ||
                (req.action === 'deleteDataset' && logical?.active())) {
                return { ok: false, reason: 'LOGICAL_VIEW' }
            }
        }
        switch (req.action) {
            case 'syncOwnership':
                syncSharedAliases()
                // fallthrough
            case 'ownershipSnapshot':
                return {
                    moduleId,
                    mode: coordinator.isUniDataOwned(capabilities) ? 'co-enabled' : 'unistorage-only',
                    unidataOwned: coordinator.isUniDataOwned(capabilities),
                    unidataState: capabilities.getModule('union.unidata')?.state ?? 'missing',
                    ownedSharedAliases: [...sharedAliasHandles.keys()],
                    exclusiveAliases: [UNISTORAGE_EXCLUSIVE_DATASET_ALIAS.aliasCommand],
                    declaredCommandsCount: registry.commands.length,
                }
            case 'openTableSession': {
                const session = await controller.openSession({
                    category: (req.category as DatasetCategory) || 'tables',
                    id: String(req.id || 'tab-1'),
                    name: typeof req.name === 'string' ? req.name : undefined,
                    serverUrl: typeof req.serverUrl === 'string' ? req.serverUrl : undefined,
                    autoLoad: req.autoLoad === true,
                })
                return controller.getSnapshot(session.sessionId)
            }
            case 'loadFromGateway':
                return controller.loadFromGateway(
                    String(req.sessionId),
                    typeof req.serverUrl === 'string' ? req.serverUrl : undefined,
                )
            case 'saveToGateway':
                return controller.saveToGateway(
                    String(req.sessionId),
                    typeof req.serverUrl === 'string' ? req.serverUrl : undefined,
                )
            case 'reopenSession': {
                const next = await controller.reopenSession(String(req.sessionId), {
                    serverUrl: typeof req.serverUrl === 'string' ? req.serverUrl : undefined,
                })
                return controller.getSnapshot(next.sessionId)
            }
            case 'dispatchKey':
                return controller.dispatchKey(String(req.sessionId), req.press as Parameters<DatasetRuntimeController['dispatchKey']>[1])
            case 'setCursor':
                controller.setCursor(String(req.sessionId), Number(req.rowIndex ?? 0), Number(req.colIndex ?? 0))
                return controller.getSnapshot(String(req.sessionId))
            case 'setCellValue':
                controller.setCellValue(String(req.sessionId), String(req.rowId), String(req.colId), req.value)
                return controller.getSnapshot(String(req.sessionId))
            case 'setCellType':
                controller.setCellType(
                    String(req.sessionId),
                    String(req.rowId),
                    String(req.colId),
                    req.kind as 'text' | 'formula' | 'code',
                    typeof req.language === 'string' ? req.language : undefined,
                )
                return controller.getSnapshot(String(req.sessionId))
            case 'renderCell':
                return controller.renderCell(String(req.sessionId), String(req.rowId), String(req.colId))
            case 'copyCellRef':
                return controller.copyCellRef(String(req.sessionId), String(req.rowId), String(req.colId))
            case 'copyRevisionCellRef': {
                const base = await controller.copyCellRef(String(req.sessionId), String(req.rowId), String(req.colId))
                if (!base.ok || !base.uri) return base
                const mode = req.mode === 'frozen' ? 'frozen' : 'live'
                const rev = mode === 'frozen' ? Number(req.revision ?? base.revision ?? 1) : undefined
                const suffix = mode === 'frozen' ? `@rev:${rev}` : '@rev:live'
                return {
                    ...base,
                    mode,
                    revision: mode === 'frozen' ? rev : base.revision,
                    revisionUri: `${base.uri}${suffix}`,
                }
            }
            case 'deleteRow': {
                const sessionId = String(req.sessionId)
                const rowId = String(req.rowId)
                const serverUrl = typeof req.serverUrl === 'string' ? req.serverUrl : undefined
                const snap = controller.getSnapshot(sessionId)
                const nextRows = snap.rows.filter((r) => r.id !== rowId)
                if (nextRows.length === snap.rows.length) {
                    return { ok: false, reason: 'ROW_NOT_FOUND', snapshot: snap }
                }
                const client = controller.getGatewayClient(serverUrl)
                await client.call('dataset', 'save', {
                    category: snap.category,
                    id: snap.id,
                    data: {
                        id: snap.id,
                        name: snap.name,
                        columns: snap.columns,
                        rows: nextRows,
                        updatedAt: Date.now(),
                    },
                    includeTensor: true,
                })
                await controller.loadFromGateway(sessionId, serverUrl)
                return { ok: true, snapshot: controller.getSnapshot(sessionId) }
            }
            case 'deleteCell': {
                const sessionId = String(req.sessionId)
                const rowId = String(req.rowId)
                const colId = String(req.colId)
                const serverUrl = typeof req.serverUrl === 'string' ? req.serverUrl : undefined
                const snap = controller.getSnapshot(sessionId)
                let changed = false
                const nextRows = snap.rows.map((r) => {
                    if (r.id !== rowId) return r
                    if (!Object.prototype.hasOwnProperty.call(r.cells, colId)) return r
                    changed = true
                    const nextCells = { ...r.cells }
                    delete nextCells[colId]
                    const nextCellTypes = r.cellTypes ? { ...r.cellTypes } : undefined
                    if (nextCellTypes) delete nextCellTypes[colId]
                    return {
                        ...r,
                        cells: nextCells,
                        ...(nextCellTypes && Object.keys(nextCellTypes).length > 0 ? { cellTypes: nextCellTypes } : {}),
                    }
                })
                if (!changed) {
                    return { ok: false, reason: 'CELL_NOT_FOUND', snapshot: snap }
                }
                const client = controller.getGatewayClient(serverUrl)
                await client.call('dataset', 'save', {
                    category: snap.category,
                    id: snap.id,
                    data: {
                        id: snap.id,
                        name: snap.name,
                        columns: snap.columns,
                        rows: nextRows,
                        updatedAt: Date.now(),
                    },
                    includeTensor: true,
                })
                await controller.loadFromGateway(sessionId, serverUrl)
                return { ok: true, snapshot: controller.getSnapshot(sessionId) }
            }
            case 'deleteDataset': {
                const serverUrl = typeof req.serverUrl === 'string' ? req.serverUrl : undefined
                const client = controller.getGatewayClient(serverUrl)
                const res = await client.call<Record<string, unknown>>('dataset', 'delete', {
                    category: (req.category as DatasetCategory) || 'tables',
                    id: String(req.id),
                })
                return { ok: true, ...res }
            }
            case 'getSnapshot':
                return controller.getSnapshot(String(req.sessionId))
            default:
                return { ok: false, error: `Unknown action: ${String(req.action)}` }
        }
    })

    api.onDispose(() => {
        disposed = true
        coordinator.syncListeners.delete(syncSharedAliases)
        for (const handle of sharedAliasHandles.values()) {
            try {
                handle.dispose()
            } catch {
                // ignore
            }
        }
        sharedAliasHandles.clear()
        for (const handle of ownedCommandHandles.splice(0).reverse()) {
            try {
                handle.dispose()
            } catch {
                // ignore
            }
        }
        for (const panel of openPanels) {
            try {
                panel.dispose()
            } catch {
                // ignore
            }
        }
        openPanels.clear()
        controller.dispose()
    })
}
