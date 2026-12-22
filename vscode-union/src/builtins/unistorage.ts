import * as crypto from 'node:crypto'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
    DatasetRuntimeController,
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
import { BUILTIN_SYSTEM_TABLES } from '../../../vscode-unimaterials/src/systemTablesHelpers'
import { InspectorHub } from '../../../vscode-unimaterials/src/inspectorHub'
import { listStorageMetaKeys, upsertStorageEntryMeta } from '../../../vscode-unimaterials/src/materialsHelpers'
import { createStorageWorkbench, type OpenWorkbenchOptions } from '../../../vscode-unimaterials/src/workbenchPanel'

export const moduleId = 'unistorage'
export const canonicalId = 'union.unistorage'

export async function setup(api: SubpluginApi): Promise<void> {
    const ui = api.hostService<HostUiFacade>('union.vscodeUi')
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

    const specificHandlers: Record<string, (...args: unknown[]) => unknown> = {
        'unistorage.openWorkbench': async (arg?: unknown) => {
            const opts = (arg && typeof arg === 'object' ? arg : {}) as OpenWorkbenchOptions & { serverUrl?: string }
            workbenchUrl = opts.serverUrl
            await workbench.openUniStorageWorkbench(opts)
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unistorage.openWorkbench' }
        },
        'unimaterials.openWorkbench': async (...args: unknown[]) => {
            return commandHandlers.get('unistorage.openWorkbench')!(...args)
        },
        'unistorage.openDataset': (arg?: unknown) => controller.editorCommand('unistorage.openDataset', arg),
        'unistorage.newDataset': (arg?: unknown) => controller.editorCommand('unistorage.newDataset', arg),
        'unistorage.renameDatasetItem': (arg?: unknown) => controller.editorCommand('unistorage.renameDatasetItem', arg),
        'unistorage.openQueryConsole': async () => {
            const panel = controller.openAuxPanel('queryConsole')
            openPanels.add(panel)
            panel.onDidDispose(() => openPanels.delete(panel))
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unistorage.openQueryConsole' }
        },
        'unistorage.openDynamics': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            const panel = controller.openAuxPanel('dynamics', opts.id, opts.name)
            openPanels.add(panel)
            panel.onDidDispose(() => openPanels.delete(panel))
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unistorage.openDynamics' }
        },
        'unistorage.saveDatasetItem': (arg?: unknown) => controller.editorCommand('unistorage.saveDatasetItem', arg),
        'unistorage.reloadDatasetItem': (arg?: unknown) => controller.editorCommand('unistorage.reloadDatasetItem', arg),
        'unistorage.refreshDatasets': async () => {
            await workbench.refreshOpenWorkbench()
            return { ok: true, moduleId, commandId: 'unistorage.refreshDatasets' }
        },
        'unistorage.deleteDatasetItem': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            if (opts.id) {
                const client = controller.getGatewayClient(opts.serverUrl)
                const res = await client.call<Record<string, unknown>>('dataset', 'delete', {
                    category: opts.category ?? 'tables',
                    id: opts.id,
                })
                return {
                    ok: true,
                    moduleId,
                    canonicalId: api.id,
                    commandId: 'unistorage.deleteDatasetItem',
                    ...res,
                }
            }
            return {
                ok: true,
                moduleId,
                canonicalId: api.id,
                commandId: 'unistorage.deleteDatasetItem',
            }
        },
        'unistorage.exportTableToUniOffice': async () => ({
            ok: true,
            moduleId,
            canonicalId: api.id,
            commandId: 'unistorage.exportTableToUniOffice',
        }),
    }

    for (const cmdId of registry.commands) {
        const handler = specificHandlers[cmdId] ?? (async (...args: unknown[]) => ({
            ok: true,
            moduleId,
            canonicalId: api.id,
            commandId: cmdId,
            argsCount: args.length,
        }))
        registerOwnedCommand(cmdId, handler)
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
        } else if (viewId === 'unistorage.datasets') {
            api.registerContribution('view', viewId, () => [
                {
                    id: 'unistorage.datasets:systemTables',
                    label: '系统表 (Read-Only + Append)',
                    description: `${BUILTIN_SYSTEM_TABLES.length} tables`,
                },
                { id: 'unistorage.datasets:tables', label: 'TableDB (多维结构化数据表)', description: '.ustd' },
                { id: 'unistorage.datasets:graphs', label: 'GraphDB (有向箭图与动力学网络)', description: '.usgd' },
            ])
        } else {
            api.registerContribution('view', viewId, () => [
                { id: 'unistorage.nav:bases', label: '逻辑视图 (UniMaterials)', description: '*.usv' },
                { id: 'unistorage.nav:materials', label: 'Materials', description: 'M_dir' },
                { id: 'unistorage.nav:workspace', label: 'Workspace', description: 'W' },
                { id: 'unistorage.nav:product', label: 'Product', description: 'P' },
            ])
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
