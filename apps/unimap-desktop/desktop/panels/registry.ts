import { BookOpen, Bot, Layers, Network, PanelsTopLeft } from 'lucide-vue-next'
import type { StorageLike } from '@/services/workbenchSession'
import UnionViewsPanel from '@/components/UnionViewsPanel.vue'
import {
  WORKBENCH_BUSINESS_ENTRIES,
  WORKBENCH_HOST_DIFFERENCES,
  createPortableHostBridge,
  getBusinessEntry,
  type CapabilityPolicy,
  type PortableHostBridge,
  type WorkbenchBusinessEntryDescriptor,
  type WorkbenchHostDifference,
} from '../adapters'
import {
  createAllModulesLoaderFactory,
  createAllModulesRuntime,
  type AllModulesLoaderOptions,
} from './runtime'
import AgentsMonitorPanel from './AgentsMonitorPanel.vue'
import CardsOverviewPanel from './CardsOverviewPanel.vue'
import PointerExplorerPanel from './PointerExplorerPanel.vue'
import QuoteLibraryPanel from './QuoteLibraryPanel.vue'

// Only trusted built-ins enter the Vue tree. User bundles run inside UnionViewsPanel.
export const panels = [
  { id: 'pointer', label: 'Pointer', fullTitle: 'Pointer Explorer (Cypher / SQL)', icon: Network, component: PointerExplorerPanel },
  { id: 'cards', label: 'Cards', fullTitle: 'Unicards 复习概览', icon: Layers, component: CardsOverviewPanel },
  { id: 'quote', label: 'Quote', fullTitle: 'Quote 文献与引用', icon: BookOpen, component: QuoteLibraryPanel },
  { id: 'agents', label: 'Agents', fullTitle: 'Agents 遥测与记忆', icon: Bot, component: AgentsMonitorPanel },
  { id: 'views', label: '视图', fullTitle: '独立视图', icon: PanelsTopLeft, component: UnionViewsPanel },
] as const

export type PanelId = (typeof panels)[number]['id']

export interface WorkbenchPanelModuleBinding {
  readonly moduleId: string
  readonly extensionId: string
  readonly legacyDirectory: string
  readonly legacyExtensionId: string
  readonly displayName: string
  readonly workbenchSurface: WorkbenchBusinessEntryDescriptor['workbenchSurface']
  readonly registryPanelId?: PanelId
  readonly documentKind?: WorkbenchBusinessEntryDescriptor['documentKind']
  readonly capabilities: readonly string[]
  readonly optionalCapabilities: readonly string[]
  readonly hostDifferences: readonly WorkbenchHostDifference[]
  readonly fallbackAction: WorkbenchBusinessEntryDescriptor['fallbackPath']
}

export const WORKBENCH_MODULE_ENTRIES: readonly WorkbenchBusinessEntryDescriptor[] = WORKBENCH_BUSINESS_ENTRIES

export const WORKBENCH_PANEL_BINDINGS: readonly WorkbenchPanelModuleBinding[] = Object.freeze(
  WORKBENCH_BUSINESS_ENTRIES.map(entry =>
    Object.freeze({
      moduleId: entry.moduleId,
      extensionId: entry.extensionId,
      legacyDirectory: entry.legacyDirectory,
      legacyExtensionId: entry.legacyExtensionId,
      displayName: entry.displayName,
      workbenchSurface: entry.workbenchSurface,
      registryPanelId: entry.registryPanelId as PanelId | undefined,
      documentKind: entry.documentKind,
      capabilities: entry.manifest.capabilities,
      optionalCapabilities: entry.manifest.optionalCapabilities ?? [],
      hostDifferences: entry.hostDifferences,
      fallbackAction: entry.fallbackPath,
    }),
  ),
)

export { WORKBENCH_HOST_DIFFERENCES, createAllModulesLoaderFactory, createAllModulesRuntime }
export type { AllModulesLoaderOptions }

export function getWorkbenchPanelDescriptor(panelId: PanelId) {
  return panels.find(p => p.id === panelId)
}

export function resolvePanelForModule(moduleId: string): {
  readonly entry: WorkbenchBusinessEntryDescriptor | undefined
  readonly panel: (typeof panels)[number] | undefined
} {
  const entry = getBusinessEntry(moduleId)
  if (!entry) return { entry: undefined, panel: undefined }
  const panel = entry.registryPanelId ? getWorkbenchPanelDescriptor(entry.registryPanelId) : undefined
  return { entry, panel }
}

export function getStandaloneHostBridge(capabilities?: readonly string[]): PortableHostBridge {
  return createPortableHostBridge({
    hostKind: 'standalone-workbench',
    capabilities,
  })
}

export function createWorkbenchPanelRegistry(options: {
  readonly capabilityPolicy?: CapabilityPolicy
  readonly initialDisabledModules?: readonly string[]
  readonly workspaceId?: string
  readonly storage?: StorageLike | null
} = {}) {
  const core = createAllModulesRuntime(options)

  return Object.freeze({
    panels,
    entries: core.entries,
    bindings: WORKBENCH_PANEL_BINDINGS,
    hostDifferences: core.hostDifferences,
    registeredManifests: core.registeredManifests,
    runtime: core.runtime,
    resolvePanelForModule,
    getHostBridge: getStandaloneHostBridge,
    dispose: core.dispose,
  })
}
