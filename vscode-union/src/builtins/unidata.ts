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
} from '../../../vscode-unimaterials/src/datasets/singleHostEngine'

export const moduleId = 'unidata'
export const canonicalId = 'union.unidata'

export async function setup(api: SubpluginApi): Promise<void> {
    const ui = api.hostService<HostUiFacade>('union.vscodeUi')
    const capabilities = api.hostService<HostCapabilitiesFacade>('union.capabilities')
    const commands = api.hostService<HostCommandsFacade>('union.commands')
    const coordinator = getStorageDatasetCoordinator(capabilities)

    // Notify UniStorage (if already active) BEFORE registering shared unidataset.* commands
    // so UniStorage yields them immediately and zero duplicate registration occurs.
    coordinator.markUniDataActivating()

    const { registry } = ui.getModuleMetadata(moduleId)
    const controller = new DatasetRuntimeController({
        api: api as unknown as ConstructorParameters<typeof DatasetRuntimeController>[0]['api'],
        shortId: 'unidata',
    })

    const openPanels = new Set<HostWebviewPanelLike>()
    const ownedCommandHandles: Array<{ dispose(): void }> = []
    const pendingCommands = new Map<string, (...args: unknown[]) => unknown>()
    let disposed = false
    let ownedRegistered = false

    const ensureOwnedCommandsRegistered = (): boolean => {
        if (disposed) return false
        const mod = capabilities.getModule(api.id)
        if (!mod || mod.state !== 'active') return false
        if (!ownedRegistered) {
            for (const [cmdId, handler] of pendingCommands.entries()) {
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

    const isUniStorageAvailable = (): boolean => {
        const mod = capabilities.getModule('union.unistorage')
        return Boolean(mod && mod.state !== 'disabled')
    }

    const specificHandlers: Record<string, (...args: unknown[]) => unknown> = {
        'unidataset.openDataset': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            if (opts.id) {
                const session = await controller.openSession({
                    category: opts.category ?? 'tables',
                    id: opts.id,
                    name: opts.name ?? opts.id,
                    serverUrl: opts.serverUrl,
                    autoLoad: opts.autoLoad ?? true,
                })
                return {
                    ok: true,
                    moduleId,
                    canonicalId: api.id,
                    commandId: 'unidataset.openDataset',
                    sessionId: session.sessionId,
                    snapshot: controller.getSnapshot(session.sessionId),
                }
            }
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unidataset.openDataset', opened: false }
        },
        'unidataset.createDatasetItem': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            if (opts.id) {
                const session = await controller.openSession({
                    category: opts.category ?? 'tables',
                    id: opts.id,
                    name: opts.name ?? opts.id,
                    serverUrl: opts.serverUrl,
                    autoLoad: opts.autoLoad ?? false,
                })
                return {
                    ok: true,
                    moduleId,
                    canonicalId: api.id,
                    commandId: 'unidataset.createDatasetItem',
                    sessionId: session.sessionId,
                }
            }
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unidataset.createDatasetItem' }
        },
        'unidataset.openQueryConsole': async () => {
            const panel = controller.openAuxPanel('queryConsole')
            openPanels.add(panel)
            panel.onDidDispose(() => openPanels.delete(panel))
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unidataset.openQueryConsole' }
        },
        'unidataset.openDynamics': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            const panel = controller.openAuxPanel('dynamics', opts.id, opts.name)
            openPanels.add(panel)
            panel.onDidDispose(() => openPanels.delete(panel))
            return { ok: true, moduleId, canonicalId: api.id, commandId: 'unidataset.openDynamics' }
        },
        'unidataset.saveDatasetItem': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            const active = controller.getActiveSession()
            if (!active) {
                return { ok: false, moduleId, commandId: 'unidataset.saveDatasetItem', reason: 'NO_ACTIVE_SESSION' }
            }
            const saved = await controller.saveToGateway(active.sessionId, opts.serverUrl)
            return { ok: true, moduleId, commandId: 'unidataset.saveDatasetItem', binding: saved.binding }
        },
        'unidataset.reloadDatasetItem': async (arg?: unknown) => {
            const opts = extractDatasetArg(arg)
            const active = controller.getActiveSession()
            if (!active) {
                return { ok: false, moduleId, commandId: 'unidataset.reloadDatasetItem', reason: 'NO_ACTIVE_SESSION' }
            }
            const data = await controller.loadFromGateway(active.sessionId, opts.serverUrl)
            return { ok: true, moduleId, commandId: 'unidataset.reloadDatasetItem', data }
        },
        'unidataset.deleteDatasetItem': async (arg?: unknown) => {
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
                    commandId: 'unidataset.deleteDatasetItem',
                    ...res,
                }
            }
            return {
                ok: true,
                moduleId,
                canonicalId: api.id,
                commandId: 'unidataset.deleteDatasetItem',
            }
        },
        'unidataset.migrateToUniMaterials': async () => {
            if (!isUniStorageAvailable()) {
                return {
                    ok: true,
                    moduleId,
                    commandId: 'unidataset.migrateToUniMaterials',
                    fallback: true,
                    reason: 'UNISTORAGE_DISABLED',
                }
            }
            return {
                ok: true,
                moduleId,
                commandId: 'unidataset.migrateToUniMaterials',
                unistorageAvailable: true,
            }
        },
        'unidataset.syncZotero': async () => ({
            ok: true,
            moduleId,
            commandId: 'unidataset.syncZotero',
            unistorageAvailable: isUniStorageAvailable(),
            forwardedTarget: isUniStorageAvailable() ? 'unistorage.openWorkbench' : null,
        }),
        'unidataset.importFolderAsVault': async () => ({
            ok: true,
            moduleId,
            commandId: 'unidataset.importFolderAsVault',
            unistorageAvailable: isUniStorageAvailable(),
            forwardedTarget: isUniStorageAvailable() ? 'unistorage.openWorkbench' : null,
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

        if (Object.prototype.hasOwnProperty.call(SHARED_DATASET_COMMAND_MAP, cmdId)) {
            coordinator.unidataHandlers.set(cmdId, handler)
        }

        try {
            api.registerContribution('command', cmdId, handler)
        } catch (err) {
            // If UniStorage previously registered a ContributionRegistry router for this shared command
            // while UniData was disabled, the router delegates to `coordinator.unidataHandlers.get(cmdId)`.
            if (!(err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'DUPLICATE_REGISTRATION' && Object.prototype.hasOwnProperty.call(SHARED_DATASET_COMMAND_MAP, cmdId))) {
                throw err
            }
        }

        pendingCommands.set(cmdId, handler)
    }

    const schedulePostActivateSync = (attemptsLeft = 64): void => {
        queueMicrotask(() => {
            if (disposed) return
            if (ensureOwnedCommandsRegistered()) return
            if (attemptsLeft > 0) schedulePostActivateSync(attemptsLeft - 1)
        })
    }
    schedulePostActivateSync()

    // View: unidataset.datasets
    for (const viewId of registry.views) {
        api.registerContribution('view', viewId, () => [
            { id: 'unidataset.datasets:tables', label: 'TableDB (多维结构化数据表)', description: 'tables' },
            { id: 'unidataset.datasets:graphs', label: 'GraphDB (有向箭图与动力学网络)', description: 'graphs' },
        ])
    }

    // CustomEditor: unidataset.dataset-editor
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

    // Session & ownership inspection event bridge
    api.registerContribution('event', 'unidata.session', async (rawReq?: unknown) => {
        ensureOwnedCommandsRegistered()
        const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'ownershipSnapshot' }) as Record<string, unknown>
        switch (req.action) {
            case 'ownershipSnapshot':
                return {
                    moduleId,
                    unistorageAvailable: isUniStorageAvailable(),
                    ownedCommands: [...registry.commands],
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
        for (const panel of openPanels) {
            try {
                panel.dispose()
            } catch {
                // ignore
            }
        }
        openPanels.clear()
        controller.dispose()
        // Dispose UniData's union.commands handles FIRST so UniStorage can reclaim shared aliases cleanly
        for (const handle of ownedCommandHandles.splice(0).reverse()) {
            try {
                handle.dispose()
            } catch {
                // ignore
            }
        }
        coordinator.markUniDataDisposed()
    })
}
