import type * as vscode from 'vscode'
import type { GatewayRemoteClient, VaultListEntry } from '@uni/gateway-client'
import { createMindMapDocument, createMindMapNode, serializeUmFile } from '../../../packages/unimap-engine/dist/index.js'
import { currentRoot, mapFile, mapUri, safePath, scopeOf } from './unimapVaultFs.js'

type Entry = Pick<VaultListEntry, 'kind' | 'path'> & { scope: string }
const mermaid = /\.(mmd|mermaid)$/i
const parentOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf('/')))
const basename = (file: string) => file.slice(file.lastIndexOf('/') + 1)
const folded = (text: string) => text.normalize('NFC').toLowerCase()
const cancelled = { ok: false, reason: 'CANCELLED' }
const changed = '资料库已切换，请刷新列表后重试。'

export const mapTreeCommands = [
  'unimap.openMap', 'unimap.refreshMaps', 'unimap.findMap', 'unimap.quickOpenMap',
  'unimap.newMap', 'unimap.newMapInFolder', 'unimap.newDiagram', 'unimap.newFolder',
  'unimap.checkServer', 'unimap.vaultInfo',
]

function entryOf(value: unknown): Entry | undefined {
  const e = value as Partial<Entry> | undefined
  if (e?.kind !== 'folder' && e?.kind !== 'map') return
  if (!e.path || !safePath(e.path) || !e.scope) throw new Error('资料库条目无效，请刷新列表。')
  return { path: e.path, kind: e.kind, scope: e.scope }
}

export function createMapTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  fs: Pick<vscode.FileSystemProvider, 'writeFile'>,
  refresh: () => void,
) {
  function uri(file: string, query: string) {
    return code.Uri.from({ scheme: 'unimap-vault', path: '/' + file, query })
  }

  function item(entry: VaultListEntry, scope: string) {
    const folder = entry.kind === 'folder'
    const diagram = mermaid.test(entry.path)
    const row = new code.TreeItem(basename(entry.path), folder
      ? code.TreeItemCollapsibleState.Collapsed : code.TreeItemCollapsibleState.None)
    row.id = scope + '/' + entry.path
    row.tooltip = entry.path
    row.iconPath = new code.ThemeIcon(folder ? 'folder' : diagram ? 'type-hierarchy-sub' : 'graph')
    row.contextValue = folder ? 'unimap.folder' : diagram ? 'unimap.mmd' : 'unimap.map'
    row.resourceUri = uri(entry.path, scope)
    if (!folder) row.command = { command: 'unimap.openMap', title: '打开', arguments: [entry.path, scope] }
    return Object.assign(row, { kind: entry.kind, path: entry.path, scope })
  }

  function prompt(label: string, command: string) {
    const row = new code.TreeItem(label, code.TreeItemCollapsibleState.None)
    row.command = { command, title: label }
    return row
  }

  async function children(raw?: unknown) {
    try {
      const parent = entryOf(raw)
      if (raw && parent?.kind !== 'folder') return []
      const dir = parent?.path ?? ''
      const remote = client()
      const scope = scopeOf(await currentRoot(remote))
      if (parent && scope !== parent.scope) throw new Error(changed)
      const entries = await remote.vault.listEntries({ dir })
      const rows = entries.filter(e => safePath(e.path) && parentOf(e.path) === dir &&
        (e.kind === 'folder' || (e.kind === 'map' && mapFile.test(e.path)))).map(e => item(e, scope))
      return rows.length || dir ? rows : [prompt('新建导图', 'unimap.newMap')]
    } catch {
      return [prompt('资料库暂不可用，点击重新连接', 'unimap.checkServer')]
    }
  }

  async function open(file: string, scope: string, resourceId?: string) {
    if (!safePath(file) || !mapFile.test(file)) throw new Error('请选择资料库内的导图或 Mermaid 文件。')
    const target = mapUri(code, file, scope, resourceId)
    await code.commands.executeCommand('vscode.openWith', target,
      mermaid.test(file) ? 'unimap.mermaidEditor' : 'unimap.editor')
    return { ok: true, uri: target.toString() }
  }

  async function run(command: string, raw?: unknown, expectedScope?: unknown) {
    let created = false
    try {
      if (command === 'unimap.refreshMaps') {
        refresh()
        return { ok: true }
      }
      const remote = client()
      const entry = entryOf(raw)
      const root = await currentRoot(remote)
      const scope = scopeOf(root)
      if ((entry && entry.scope !== scope) || (expectedScope !== undefined && expectedScope !== scope)) {
        throw new Error(changed)
      }
      const check = async () => {
        if (client() !== remote || await currentRoot(remote) !== root) throw new Error(changed)
      }
      switch (command) {
        case 'unimap.openMap':
          return await open(typeof raw === 'string' ? raw : entry?.path ?? '', scope)
        case 'unimap.vaultInfo': {
          const info = await remote.vault.info()
          void code.window.showInformationMessage('UniMap · ' + info.name + ' · ' + info.mapCount + ' 张导图')
          return { ok: true }
        }
        case 'unimap.checkServer':
          await remote.vault.listEntries({})
          refresh()
          void code.window.showInformationMessage('UniMap 已连接资料库。')
          return { ok: true }
        case 'unimap.quickOpenMap':
        case 'unimap.findMap': {
          const files = (await remote.vault.list({})).filter(file => safePath(file) && mapFile.test(file))
          if (!files.length) {
            void code.window.showInformationMessage('当前资料库中还没有导图。')
            return { ok: true }
          }
          const pick = await code.window.showQuickPick(files.map(path => ({
            label: basename(path), description: parentOf(path) || '/', path,
          })), { placeHolder: '搜索导图名称或路径', matchOnDescription: true })
          if (!pick) return cancelled
          await check()
          return await open(pick.path, scope)
        }
      }

      if (!['unimap.newMap', 'unimap.newMapInFolder', 'unimap.newDiagram', 'unimap.newFolder'].includes(command)) {
        throw new Error('不支持此操作。')
      }
      if (command === 'unimap.newMapInFolder' && entry?.kind !== 'folder') throw new Error('请先选择目标文件夹。')
      const dir = !entry ? '' : entry.kind === 'folder' ? entry.path : parentOf(entry.path)
      const diagram = command === 'unimap.newDiagram'
      const folder = command === 'unimap.newFolder'
      const suffix = folder ? '' : diagram ? '.mmd' : '.um'
      const base = folder ? '新建文件夹' : diagram ? '未命名流程图' : '未命名导图'
      const readNames = async () => new Set((await remote.vault.listEntries({ dir })).map(e => folded(basename(e.path))))
      const names = await readNames()
      let value = base
      for (let n = 2; names.has(folded(value + suffix)); n++) value = base + ' ' + n
      const stem = (s: string) => (suffix && s.toLowerCase().endsWith(suffix) ? s.slice(0, -suffix.length) : s).trim()
      const validateInput = (s: string) => {
        const name = stem(s)
        if (!safePath(name) || /[\/<>?"|*]|\.$/.test(name)) return '请输入有效的名称，不能包含路径。'
        if (names.has(folded(name + suffix))) return '已存在同名条目，请换一个名称。'
      }
      const input = await code.window.showInputBox({
        title: folder ? '新建文件夹' : diagram ? '新建 Mermaid' : '新建导图',
        prompt: '位置  /' + dir, value, validateInput,
      })
      if (input === undefined) return cancelled
      const error = validateInput(input)
      if (error) throw new Error(error)
      const name = stem(input)
      const file = (dir ? dir + '/' : '') + name + suffix
      if ((await readNames()).has(folded(name + suffix))) throw new Error('已存在同名条目，请换一个名称。')
      await check()
      if (folder) {
        await remote.vault.ensureFolder({ dir: file })
        refresh()
        return { ok: true }
      }
      const text = diagram ? 'flowchart TD\n    A --> B\n'
        : serializeUmFile(createMindMapDocument({ name, root: createMindMapNode({ text: name }) }))
      await fs.writeFile(uri(file, scope), Buffer.from(text), { create: true, overwrite: false })
      created = true
      return await open(file, scope)
    } catch (err) {
      const reason = err instanceof Error ? err.message : ''
      const detail = /^(已存在同名|请|资料库已|资料库条目)/.test(reason) ? reason : '请检查资料库连接和文件权限后重试。'
      void code.window.showErrorMessage((created ? 'UniMap 文件已创建，打开失败。' : 'UniMap 操作失败。') + detail)
      return { ok: false, reason: created ? 'OPEN_FAILED' : 'VAULT_OPERATION_FAILED' }
    }
  }
  return { children, run, open }
}
