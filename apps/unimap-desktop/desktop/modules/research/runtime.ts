import type { StorageLike, WorkbenchBusinessSession } from '@/services/workbenchSession'
import { defaultBusinessEntryLoader } from '../../adapters/standaloneHost'
import type {
  SubpluginModule,
  WorkbenchAdapterRuntime,
  WorkbenchBusinessEntryDescriptor,
  WorkbenchFileAdapter,
  WorkbenchSelectionAdapter,
} from '../../adapters/types'
import { ResearchWorkspaceStore } from './store'
import { UniAnkiService, createUniAnkiSubplugin } from './unianki'
import { UniPapersService, createUniPapersSubplugin } from './unipapers'
import {
  UniSearchService,
  createUniSearchSubplugin,
  type BusinessSessionAuthority,
} from './unisearch'
import type { FlowEngineSearchTransport } from './types'

export function createBusinessSessionAuthority(
  session: WorkbenchBusinessSession,
): BusinessSessionAuthority {
  return {
    getGeneration: () => session.getGeneration(),
    getViewSnapshot: () => session.toViewSnapshot(),
    hasPermission: permission => {
      const candidates =
        permission === 'network'
          ? ['flow.network', 'network', 'search.query']
          : [permission]
      for (const op of candidates) {
        try {
          session.assertOperationPermitted(op)
          return true
        } catch {
          // try next operation alias
        }
      }
      return false
    },
  }
}

export interface CreateResearchWorkbenchBatchOptions {
  readonly workspaceId?: string
  readonly storage?: StorageLike | null
  readonly seedSynthetic?: boolean
  readonly nowMs?: number
  readonly files?: WorkbenchFileAdapter | null
  readonly selectionAdapter?: WorkbenchSelectionAdapter | null
  readonly flowTransport?: FlowEngineSearchTransport | null
  readonly sessionAuthority?: BusinessSessionAuthority | null
  readonly businessSession?: WorkbenchBusinessSession | null
}

export interface ResearchWorkbenchBatch {
  readonly store: ResearchWorkspaceStore
  readonly search: UniSearchService
  readonly papers: UniPapersService
  readonly anki: UniAnkiService
  switchWorkspace(workspaceId: string, options?: { seedSynthetic?: boolean; nowMs?: number }): void
  setFlowTransport(transport: FlowEngineSearchTransport | null): void
  setSessionAuthority(authority: BusinessSessionAuthority | null): void
  createLoaderFactory(
    fallback?: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>,
  ): (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>
  bindToRuntime(
    runtime: WorkbenchAdapterRuntime,
    fallback?: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>,
  ): void
  dispose(): void
}

export function createResearchWorkbenchBatch(
  options: CreateResearchWorkbenchBatchOptions = {},
): ResearchWorkbenchBatch {
  const store = new ResearchWorkspaceStore({
    workspaceId: options.workspaceId,
    storage: options.storage,
    seedSynthetic: options.seedSynthetic ?? true,
    nowMs: options.nowMs,
  })

  const papers = new UniPapersService({
    store,
    files: options.files ?? null,
    selectionAdapter: options.selectionAdapter ?? null,
  })

  const sessionAuthority =
    options.sessionAuthority ??
    (options.businessSession ? createBusinessSessionAuthority(options.businessSession) : null)

  const search = new UniSearchService({
    store,
    flowTransport: options.flowTransport ?? null,
    sessionAuthority,
    onCapturePaper: () => {
      papers.syncPaperFilesToAdapter()
    },
  })

  const anki = new UniAnkiService({
    store,
    papers,
  })

  const createLoaderFactory = (
    fallback: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule> = defaultBusinessEntryLoader,
  ) => {
    return (entry: WorkbenchBusinessEntryDescriptor): (() => Promise<SubpluginModule>) => {
      if (entry.moduleId === 'unisearch') {
        return async () => createUniSearchSubplugin(search)
      }
      if (entry.moduleId === 'unipapers') {
        return async () => createUniPapersSubplugin(papers)
      }
      if (entry.moduleId === 'unianki') {
        return async () => createUniAnkiSubplugin(anki)
      }
      return fallback(entry)
    }
  }

  return Object.freeze({
    store,
    search,
    papers,
    anki,
    switchWorkspace(workspaceId: string, switchOpts?: { seedSynthetic?: boolean; nowMs?: number }) {
      store.switchWorkspace(workspaceId, switchOpts)
      papers.syncPaperFilesToAdapter()
    },
    setFlowTransport(transport: FlowEngineSearchTransport | null) {
      search.setFlowTransport(transport)
    },
    setSessionAuthority(authority: BusinessSessionAuthority | null) {
      search.setSessionAuthority(authority)
    },
    createLoaderFactory,
    bindToRuntime(
      runtime: WorkbenchAdapterRuntime,
      fallback?: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>,
    ) {
      runtime.registerAllEntries(createLoaderFactory(fallback))
    },
    dispose() {
      papers.setFileAdapter(null)
      papers.setSelectionAdapter(null)
      search.setFlowTransport(null)
      search.setSessionAuthority(null)
    },
  })
}
