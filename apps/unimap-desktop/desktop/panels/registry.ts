import { BookOpen, Bot, Layers, Network, PanelsTopLeft } from 'lucide-vue-next'
import UnionViewsPanel from '@/components/UnionViewsPanel.vue'
import {
  WORKBENCH_BUSINESS_ENTRIES,
  WORKBENCH_HOST_DIFFERENCES,
  createPortableHostBridge,
  createWorkbenchAdapterRuntime,
  getBusinessEntry,
  type CapabilityPolicy,
  type PortableHostBridge,
  type SubpluginManifest,
  type WorkbenchBusinessEntryDescriptor,
  type WorkbenchHostDifference,
} from '../adapters'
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

export { WORKBENCH_HOST_DIFFERENCES }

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
} = {}) {
  const runtime = createWorkbenchAdapterRuntime({
    capabilityPolicy: options.capabilityPolicy,
    initialDisabledModules: options.initialDisabledModules,
  })
  const registeredManifests: readonly SubpluginManifest[] = runtime.registerAllEntries()

  return Object.freeze({
    panels,
    entries: WORKBENCH_BUSINESS_ENTRIES,
    bindings: WORKBENCH_PANEL_BINDINGS,
    hostDifferences: WORKBENCH_HOST_DIFFERENCES,
    registeredManifests,
    runtime,
    resolvePanelForModule,
    getHostBridge: getStandaloneHostBridge,
    dispose: () => runtime.dispose(),
  })
}
