import type { StorageLike } from '@/services/workbenchSession'
import {
  WORKBENCH_BUSINESS_ENTRIES,
  WORKBENCH_HOST_DIFFERENCES,
  createWorkbenchAdapterRuntime,
  type CapabilityPolicy,
  type SubpluginManifest,
  type SubpluginModule,
  type WorkbenchBusinessEntryDescriptor,
} from '../adapters'
import { defaultBusinessEntryLoader } from '../adapters/standaloneHost'
import { createDataBatchModuleLoaders } from '../modules/data/adapters'
import { createDataBatchWorkbenchState, type DataBatchWorkbenchController } from '../modules/data/state'
import { createEditorsLoaderFactory } from '../modules/editors/index'
import { createResearchWorkbenchBatch, type ResearchWorkbenchBatch } from '../modules/research/runtime'
import { createUniLabSubpluginModule } from '../modules/compute/unilab'
import { createUniTimeSubpluginModule } from '../modules/compute/unitime'
import { createUniManagerSubpluginModule } from '../modules/compute/unimanager'
import { createAgentsWorkbenchBatchRuntime, type AgentsWorkbenchBatchRuntime } from '../modules/agents/runtime'

export interface AllModulesLoaderOptions {
  readonly workspaceId?: string
  readonly storage?: StorageLike | null
  readonly dataController?: DataBatchWorkbenchController
  readonly researchBatch?: ResearchWorkbenchBatch
  readonly agentsBatch?: AgentsWorkbenchBatchRuntime
  readonly editorsStorage?: Map<string, string>
}

export function createAllModulesLoaderFactory(options: AllModulesLoaderOptions = {}): {
  readonly loaderFactory: (entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>
  readonly disposeBatches: () => Promise<void>
} {
  const workspaceId = options.workspaceId ?? 'ws-local-default'
  let dataController: DataBatchWorkbenchController | null = options.dataController ?? null
  let dataLoaders: Readonly<Record<'unistorage' | 'unidata' | 'unimap' | 'unidit', () => Promise<SubpluginModule>>> | null = null
  let researchBatch: ResearchWorkbenchBatch | null = options.researchBatch ?? null
  let researchFactory: ((entry: WorkbenchBusinessEntryDescriptor) => () => Promise<SubpluginModule>) | null = null
  let agentsBatch: AgentsWorkbenchBatchRuntime | null = options.agentsBatch ?? null
  let agentsMods: Readonly<Record<'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp', SubpluginModule>> | null = null
  const editorsFactory = createEditorsLoaderFactory({ fallbackStorage: options.editorsStorage })

  const ensureDataLoaders = () => {
    if (!dataController) {
      dataController = createDataBatchWorkbenchState({ storage: options.storage })
    }
    if (!dataLoaders) {
      dataLoaders = createDataBatchModuleLoaders(dataController)
    }
    return dataLoaders
  }

  const ensureResearchFactory = () => {
    if (!researchBatch) {
      researchBatch = createResearchWorkbenchBatch({
        workspaceId,
        storage: options.storage,
        seedSynthetic: true,
      })
    }
    if (!researchFactory) {
      researchFactory = researchBatch.createLoaderFactory(defaultBusinessEntryLoader)
    }
    return researchFactory
  }

  const ensureAgentsMods = () => {
    if (!agentsBatch) {
      agentsBatch = createAgentsWorkbenchBatchRuntime({ workspaceId })
    }
    if (!agentsMods) {
      agentsMods = agentsBatch.createSubpluginModules()
    }
    return agentsMods
  }

  const loaderFactory = (entry: WorkbenchBusinessEntryDescriptor): (() => Promise<SubpluginModule>) => {
    switch (entry.moduleId) {
      case 'unistorage':
      case 'unidata':
      case 'unimap':
      case 'unidit':
        return async () => {
          const loaders = ensureDataLoaders()
          return loaders[entry.moduleId as 'unistorage' | 'unidata' | 'unimap' | 'unidit']()
        }
      case 'unikeys':
      case 'unioffice':
      case 'unidesign':
      case 'unichem':
        return editorsFactory(entry)
      case 'unisearch':
      case 'unipapers':
      case 'unianki':
        return async () => {
          const factory = ensureResearchFactory()
          return factory(entry)()
        }
      case 'unilab':
        return async () => createUniLabSubpluginModule({ storage: options.storage, scope: { workspaceId } })
      case 'unitime':
        return async () =>
          createUniTimeSubpluginModule({
            storage: options.storage,
            scope: { workspaceId },
            enableBroadcast: false,
          })
      case 'unimanager':
        return async () => createUniManagerSubpluginModule({ storage: options.storage, scope: { workspaceId } })
      case 'uniidentity':
      case 'uniskills':
      case 'uniagents':
      case 'unimcp':
        return async () => {
          const mods = ensureAgentsMods()
          return mods[entry.moduleId as 'uniidentity' | 'uniskills' | 'uniagents' | 'unimcp']
        }
      default:
        return defaultBusinessEntryLoader(entry)
    }
  }

  const disposeBatches = async () => {
    if (researchBatch && !options.researchBatch) {
      researchBatch.dispose()
    }
    if (agentsBatch && !options.agentsBatch) {
      await agentsBatch.dispose()
    }
  }

  return Object.freeze({
    loaderFactory,
    disposeBatches,
  })
}

export function createAllModulesRuntime(options: {
  readonly capabilityPolicy?: CapabilityPolicy
  readonly initialDisabledModules?: readonly string[]
  readonly workspaceId?: string
  readonly storage?: StorageLike | null
} = {}) {
  const runtime = createWorkbenchAdapterRuntime({
    capabilityPolicy: options.capabilityPolicy,
    initialDisabledModules: options.initialDisabledModules,
  })
  const { loaderFactory, disposeBatches } = createAllModulesLoaderFactory({
    workspaceId: options.workspaceId,
    storage: options.storage,
  })
  const registeredManifests: readonly SubpluginManifest[] = runtime.registerAllEntries(loaderFactory)

  return Object.freeze({
    entries: WORKBENCH_BUSINESS_ENTRIES,
    hostDifferences: WORKBENCH_HOST_DIFFERENCES,
    registeredManifests,
    runtime,
    dispose: async () => {
      await runtime.dispose()
      await disposeBatches()
    },
  })
}
