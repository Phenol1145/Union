import { BookOpen, Bot, Layers, Network, PanelsTopLeft } from 'lucide-vue-next'
import UnionViewsPanel from '@/components/UnionViewsPanel.vue'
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
