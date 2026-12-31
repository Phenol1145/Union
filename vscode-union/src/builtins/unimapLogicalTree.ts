import type { GatewayRemoteClient } from '@uni/gateway-client'
import { createViewTree, type LogicalEntry } from './logicalTree.js'
import { mapFile, mapUri, vaultQuery } from './unimapVaultFs.js'

export const mapDirectory = 'all-files'

export function createLogicalTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  open: (file: string, scope: string, resourceId: string) => Promise<unknown>,
  prepareFile?: (command: string, directory: string, names: string[]) => Promise<{name: string; text: string} | undefined>,
) {
  const tree = createViewTree<LogicalEntry>(code, client, refresh, {
    title: 'UniMap',
    noun: '导图',
    extension: mapFile,
    directory: mapDirectory,
    prepareFile,
    activeContext: 'unimap.storageViewActive',
    moveContext: 'unimap.hasMoveSource',
    commands: {
      select: 'unimap.selectStorageView',
      refresh: 'unimap.refreshMaps',
      open: 'unimap.openMap',
      search: ['unimap.quickOpenMap', 'unimap.findMap'],
      newFolder: 'unimap.newFolder',
      rename: 'unimap.renameMap',
      renameFolder: 'unimap.renameFolder',
      selectMove: 'unimap.selectForMove',
      move: 'unimap.moveToTargetFolder',
      cancelMove: 'unimap.cancelMove',
      unlink: 'unimap.deleteMap',
      unlinkFolder: 'unimap.deleteFolder',
      restore: 'unimap.restoreStorageRef',
      newFile: ['unimap.newMap', 'unimap.newMapInFolder', 'unimap.newDiagram'],
    },
    restoreItem: ref => ({ label: ref.name || '已移出的导图' }),
    decorate(row, entry, scope) {
      const folder = entry.kind === 'folder'
      const diagram = /\.(mmd|mermaid)$/i.test(entry.relPath ?? '')
      row.iconPath = new code.ThemeIcon(folder ? 'folder' : diagram ? 'type-hierarchy-sub' : 'graph')
      row.contextValue = folder ? 'unimap.folder' : diagram ? 'unimap.mmd' : 'unimap.map'
      if (!folder && code.Uri && entry.relPath && entry.resourceId) {
        row.resourceUri = mapUri(code, entry.relPath, scope, entry.resourceId)
      }
    },
    open: (entry, _root, scope) => open(entry.relPath!, scope, entry.resourceId!),
  })
  return {
    ...tree,
    sidebarName(uri: import('vscode').Uri) {
      if (uri.scheme !== 'unimap-vault' || uri.authority || uri.fragment || !uri.path.startsWith('/')) return
      const match = vaultQuery.exec(uri.query)
      if (match?.[2]) return tree.resourceName(match[1], match[2], uri.path.slice(1))
    },
  }
}
