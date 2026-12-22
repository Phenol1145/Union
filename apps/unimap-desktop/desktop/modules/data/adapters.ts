import type {
  SubpluginApi,
  SubpluginModule,
  WorkbenchBusinessEntryDescriptor,
} from '../../adapters/types'
import type { DataBatchWorkbenchController } from './state'
import { DATA_BATCH_MODULE_IDS, type DataBatchModuleId, type UniditFieldType } from './types'

interface WindowHostSvc {
  notify(level: 'info' | 'warning' | 'error', message: string): void
  openPanel(panelId: string): void
  openDocumentTab(kind: 'mindmap' | 'table' | 'literature', docId: string, title: string): unknown
}

interface SelectionHostSvc {
  emitSelection(sel: {
    readonly moduleId: string
    readonly kind: string
    readonly itemIds: readonly string[]
    readonly primaryId?: string
  }): void
}

interface DocumentsHostSvc {
  openDocument(input: {
    readonly docId: string
    readonly kind?: 'mindmap' | 'table' | 'literature' | 'note'
    readonly title: string
    readonly content?: string
  }): unknown
}

interface StorageHostSvc {
  get(workspaceId: string, moduleId: string, key: string): string | null
  set(workspaceId: string, moduleId: string, key: string, value: string): void
}

export function isDataBatchModuleId(moduleId: string): moduleId is DataBatchModuleId {
  return (DATA_BATCH_MODULE_IDS as readonly string[]).includes(moduleId)
}

export function createDataBatchModuleLoaders(
  controller: DataBatchWorkbenchController,
): Readonly<Record<DataBatchModuleId, () => Promise<SubpluginModule>>> {
  return Object.freeze({
    unistorage: async (): Promise<SubpluginModule> => ({
      setup(api: SubpluginApi) {
        const win = api.hostService<WindowHostSvc>('union.workbench.window')
        const hasGateway = api.grantedOptionalCapabilities.includes('gateway.client')
        const hasSelectionEmit = api.grantedOptionalCapabilities.includes('selection.emit')

        api.registerContribution('command', 'unistorage.open', () => {
          win.openPanel('pointer')
          return {
            moduleId: 'unistorage',
            surface: 'panel',
            gatewayCapable: hasGateway,
            datasetCount: controller.datasetAdapter.listDatasets().length,
          }
        })

        api.registerContribution('command', 'unistorage.newDataset', (query?: unknown) => {
          if (typeof query === 'string') {
            controller.state.searchQuery = query
          }
          controller.refreshSearch()
          const ids = controller.state.searchResults.map(r => r.elementId)
          if (hasSelectionEmit && ids.length > 0) {
            const sel = api.hostService<SelectionHostSvc>('union.selection')
            sel.emitSelection({
              moduleId: 'unistorage',
              kind: 'storage-cell',
              itemIds: ids,
              primaryId: ids[0],
            })
          }
          return controller.state.searchResults
        })

        api.registerContribution('command', 'unistorage.compileUnique', (opts?: unknown) => {
          const rec = (opts && typeof opts === 'object' ? opts : {}) as Record<string, unknown>
          return controller.compileSelectedToUnique({
            target: rec.target === 'html' || rec.target === 'svg' ? rec.target : 'um',
            includeSource: rec.includeSource === true,
            acceptedLosses: Array.isArray(rec.acceptedLosses)
              ? (rec.acceptedLosses.filter((x): x is 'formula.source' | 'code.layout' => typeof x === 'string'))
              : undefined,
          })
        })

        api.registerContribution('view', 'unistorage.main', () => ({
          moduleId: 'unistorage',
          extensionId: 'union.unistorage',
          gatewayCapable: hasGateway,
          cellCount: controller.state.searchResults.length,
        }))

        api.provide(
          Object.freeze({
            moduleId: 'unistorage',
            searchCells: (query?: string) => {
              if (query !== undefined) controller.state.searchQuery = query
              controller.refreshSearch()
              return controller.state.searchResults
            },
            reopenOfflineUnique: (input?: { target: 'um' | 'html' | 'svg'; content: string }) =>
              controller.reopenOfflineUnique(input),
          }),
        )

        api.onDispose(() => {
          // clean transient selection
        })
      },
    }),

    unidata: async (): Promise<SubpluginModule> => ({
      setup(api: SubpluginApi) {
        const win = api.hostService<WindowHostSvc>('union.workbench.window')
        const store = api.hostService<StorageHostSvc>('union.workbench.storage')
        const hasSelectionEmit = api.grantedOptionalCapabilities.includes('selection.emit')

        api.registerContribution('command', 'unidata.open', () => {
          const ds = controller.getActiveDataset()
          return win.openDocumentTab('table', ds.id, ds.name)
        })

        api.registerContribution('command', 'unidata.openTable', (datasetId?: unknown) => {
          const id = typeof datasetId === 'string' && datasetId.trim() ? datasetId : controller.state.activeDatasetId
          const ds = controller.datasetAdapter.getDataset(id) ?? controller.getActiveDataset()
          controller.state.activeDatasetId = ds.id
          return win.openDocumentTab('table', ds.id, ds.name)
        })

        api.registerContribution('command', 'unidata.upsertCell', (input?: unknown) => {
          const p = (input && typeof input === 'object' ? input : {}) as {
            datasetId?: string
            rowId?: string
            columnId?: string
            value?: string
          }
          const ds = controller.getActiveDataset()
          const rowId = p.rowId ?? ds.rows[0]?.id
          const colId = p.columnId ?? ds.columns[0]?.id
          if (!rowId || !colId) throw new Error('缺少有效的行列标识')
          const updated = controller.updateCellValue(p.datasetId ?? ds.id, rowId, colId, String(p.value ?? ''))
          if (hasSelectionEmit) {
            const sel = api.hostService<SelectionHostSvc>('union.selection')
            sel.emitSelection({
              moduleId: 'unidata',
              kind: 'table-cell',
              itemIds: [`${rowId}:${colId}`],
              primaryId: `${rowId}:${colId}`,
            })
          }
          store.set(controller.session.getScope().workspaceId, 'unidata', 'lastDatasetId', updated.id)
          return updated
        })

        api.registerContribution('view', 'unidata.main', () => ({
          moduleId: 'unidata',
          extensionId: 'union.unidata',
          activeDatasetId: controller.state.activeDatasetId,
          datasetCount: controller.datasetAdapter.listDatasets().length,
        }))

        api.onDispose(() => {
          // dispose unidata transient handlers
        })
      },
    }),

    unimap: async (): Promise<SubpluginModule> => ({
      setup(api: SubpluginApi) {
        const win = api.hostService<WindowHostSvc>('union.workbench.window')
        const hasDocs = api.grantedOptionalCapabilities.includes('workspace.fs')

        api.registerContribution('command', 'unimap.open', (docId?: unknown) => {
          const id = typeof docId === 'string' && docId.trim() ? docId : controller.state.activeDocId
          const doc = controller.documentAdapter.getDocument(id) ?? controller.getActiveDocument()
          controller.state.activeDocId = doc.id
          if (hasDocs) {
            const docsSvc = api.hostService<DocumentsHostSvc>('union.workbench.documents')
            docsSvc.openDocument({
              docId: doc.id,
              kind: 'mindmap',
              title: doc.name,
              content: controller.serializeActiveMapDsl(),
            })
          }
          return win.openDocumentTab('mindmap', doc.id, doc.name)
        })

        api.registerContribution('command', 'unimap.inspectPointer', (rawPtr?: unknown) => {
          return controller.inspectPointer(typeof rawPtr === 'string' ? rawPtr : '')
        })

        api.registerContribution('view', 'unimap.main', () => ({
          moduleId: 'unimap',
          extensionId: 'union.unimap',
          activeDocId: controller.state.activeDocId,
          documentCount: controller.documentAdapter.listDocuments().length,
        }))

        api.onDispose(() => {
          // dispose unimap view bindings
        })
      },
    }),

    unidit: async (): Promise<SubpluginModule> => ({
      setup(api: SubpluginApi) {
        const storageSvc = api.service<{
          readonly moduleId: string
          searchCells(query?: string): unknown
        }>('union.unistorage')

        const hasServiceExport = api.grantedOptionalCapabilities.includes('service.export')
        const hasGateway = api.grantedOptionalCapabilities.includes('gateway.client')

        api.registerContribution('command', 'unidit.open', () => ({
          moduleId: 'unidit',
          storageModuleId: storageSvc.moduleId,
          activeTypeId: controller.state.activeTypeId,
          gatewayCapable: hasGateway,
          offlineTemplates: controller.uniditSession.listSchemas().length,
        }))

        api.registerContribution('command', 'unidit.editTypedField', (input?: unknown) => {
          const p = (input && typeof input === 'object' ? input : {}) as {
            role?: string
            fieldType?: UniditFieldType
            rawInput?: string
          }
          if (!p.role || !p.fieldType || p.rawInput === undefined) {
            throw new Error('缺少 role / fieldType / rawInput 参数')
          }
          return controller.editUniditField(p.role, p.fieldType, p.rawInput)
        })

        api.registerContribution('view', 'unidit.main', () => ({
          moduleId: 'unidit',
          extensionId: 'union.unidit',
          activeTypeId: controller.state.activeTypeId,
          fieldCount: controller.state.activeTypeRecord.fields.length,
          gatewayCapable: hasGateway,
        }))

        if (hasServiceExport) {
          api.provide(
            Object.freeze({
              moduleId: 'unidit',
              listSchemas: () => controller.uniditSession.listSchemas(),
              editField: (role: string, fieldType: UniditFieldType, rawInput: string) =>
                controller.editUniditField(role, fieldType, rawInput),
              getRecord: (typeId: string) => controller.uniditSession.getRecord(typeId),
            }),
          )
        }

        api.onDispose(() => {
          // dispose unidit session listeners
        })
      },
    }),
  })
}

export function createDataBatchEntryLoaderFactory(
  controller: DataBatchWorkbenchController,
  fallbackLoader: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>,
): (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule> {
  const dataLoaders = createDataBatchModuleLoaders(controller)
  return (entry: WorkbenchBusinessEntryDescriptor) => {
    if (isDataBatchModuleId(entry.moduleId)) {
      return dataLoaders[entry.moduleId]
    }
    return fallbackLoader(entry)
  }
}
