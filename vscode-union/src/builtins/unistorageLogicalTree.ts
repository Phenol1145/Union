import type { GatewayRemoteClient } from '@uni/gateway-client'
import { createViewTree, type LogicalEntry } from './logicalTree.js'

type Dataset = { category: 'tables' | 'graphs'; id: string; name: string }
type DatasetEntry = LogicalEntry & { dataset?: Dataset }
type OpenDataset = (dataset: Dataset, binding: { resourceId: string; expectedVaultRoot: string }) => Promise<unknown>
const dynamicsCommand = 'unistorage.openDynamics'

// Only accept the physical locator corresponding to the supplied canonical ID.
// Never derive an ID from either the display name or its logical directory.
function matchesDataset(relPath?: string, dataset?: Dataset, displayName?: string) {
  const match = /^UniMaterials\/(tables|graphs)\/([\p{L}\p{N}_-]+)(\.ustd|\.usgd)$/u.exec(relPath ?? '')
  if (!match) return false
  const [, category, id, suffix] = match
  return !id.startsWith('_system_') && suffix === (category === 'tables' ? '.ustd' : '.usgd')
    && (displayName === undefined || displayName.endsWith(suffix))
    && (!dataset || (dataset.category === category && dataset.id === id && typeof dataset.name === 'string'))
}

export function createDatasetLogicalTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  open: OpenDataset,
  openDynamics: OpenDataset,
) {
  return createViewTree<DatasetEntry>(code, client, refresh, {
    title: 'UniStorage',
    noun: '数据表或图谱',
    projection: 'datasets',
    extension: /\.(ustd|usgd)$/i,
    originalDescription: '按 TableDB 和 GraphDB 分类浏览',
    activeContext: 'unistorage.datasetViewActive',
    moveContext: 'unistorage.hasLogicalMoveSource',
    commands: {
      select: 'unistorage.selectDatasetView',
      refresh: 'unistorage.refreshDatasets',
      open: 'unistorage.openLogicalDataset',
      openWith: dynamicsCommand,
      newFolder: 'unistorage.newLogicalFolder',
      rename: 'unistorage.renameLogicalEntry',
      selectMove: 'unistorage.selectLogicalMove',
      move: 'unistorage.moveLogicalHere',
      cancelMove: 'unistorage.cancelLogicalMove',
      unlink: 'unistorage.removeLogicalEntry',
      restore: 'unistorage.restoreLogicalEntry',
    },
    validFile({ dataset, relPath, name }) {
      return !!dataset && matchesDataset(relPath, dataset, name)
    },
    restoreItem({ dataset, relPath }) {
      if (!matchesDataset(relPath, dataset)) return
      return dataset ? { label: dataset.name || dataset.id, description: relPath } : { label: relPath }
    },
    decorate(row, entry) {
      const folder = entry.kind === 'folder'
      const table = entry.dataset?.category === 'tables'
      row.iconPath = new code.ThemeIcon(folder ? 'folder' : table ? 'table' : 'type-hierarchy')
      row.contextValue = folder ? 'unistorage.logicalFolder' : table ? 'unistorage.logicalTable' : 'unistorage.logicalGraph'
      if (!folder) Object.assign(row, { dataset: { ...entry.dataset } })
    },
    async open(entry, root, _scope, command) {
      const { category, id, name } = entry.dataset!
      if (command === dynamicsCommand && category !== 'graphs') return { ok: false, reason: 'INVALID_CATEGORY' }
      const launch = command === dynamicsCommand ? openDynamics : open
      return launch({ category, id, name }, { resourceId: entry.resourceId!, expectedVaultRoot: root })
    },
  })
}
