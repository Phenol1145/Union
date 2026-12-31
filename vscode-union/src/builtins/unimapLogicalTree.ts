import type { GatewayRemoteClient } from '@uni/gateway-client'
import { createViewTree, type LogicalEntry } from './logicalTree.js'
import { mapFile, mapUri, safePath, vaultQuery } from './unimapVaultFs.js'

type Original = { kind: 'map' | 'folder'; scope: string; path: string }

function original(raw: unknown): raw is Original {
  const row = raw as Partial<Original> & {id?: string; viewId?: unknown; projection?: unknown}
  return !!row && row.viewId === undefined && row.projection === undefined &&
    typeof row.scope === 'string' && /^vault=[a-f0-9]{64}$/.test(row.scope) &&
    typeof row.path === 'string' && safePath(row.path) && row.id === row.scope + '/' + row.path &&
    (row.kind === 'folder' || (row.kind === 'map' && mapFile.test(row.path)))
}

export function createLogicalTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  open: (file: string, scope: string, resourceId: string) => Promise<unknown>,
) {
  const tree = createViewTree<LogicalEntry>(code, client, refresh, {
    title: 'UniMap',
    noun: '导图',
    extension: mapFile,
    originalDescription: '按磁盘目录浏览',
    originalMove(source, target) {
      if (!original(source)) return
      let directory = ''
      if (target != null) {
        if (!original(target) || target.scope !== source.scope) return
        directory = target.kind === 'folder' ? target.path : target.path.slice(0, Math.max(0, target.path.lastIndexOf('/')))
      }
      return { scope: source.scope, path: source.path, folder: source.kind === 'folder', directory }
    },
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
