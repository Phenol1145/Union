import type { GatewayRemoteClient } from '@uni/gateway-client'
import { createMindMapDocument, createMindMapNode, serializeUmFile } from '../../../packages/unimap-engine/dist/index.js'
import { currentRoot, mapFile, mapUri, safePath, scopeOf } from './unimapVaultFs.js'
import { createLogicalTree, mapDirectory } from './unimapLogicalTree.js'

const mermaid = /\.(mmd|mermaid)$/i
const folded = (text: string) => text.normalize('NFC').toLowerCase()

export const mapTreeCommands = [
  'unimap.openMap', 'unimap.refreshMaps', 'unimap.findMap', 'unimap.quickOpenMap',
  'unimap.newMap', 'unimap.newMapInFolder', 'unimap.newDiagram', 'unimap.newFolder',
  'unimap.checkServer', 'unimap.vaultInfo',
]

type Choice = { viewId: string; scope: string }
type Preferences = {
  getMapView?(): Choice | undefined
  setMapView?(choice?: Choice): PromiseLike<void>
}

/** One directory per Vault. Saved views only filter this tree. Never list or edit disk directories here. */
export function createMapTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  preferences: Preferences,
) {
  async function open(file: string, scope: string, resourceId: string) {
    const target = mapUri(code, file, scope, resourceId)
    await code.commands.executeCommand('vscode.openWith', target,
      mermaid.test(file) ? 'unimap.mermaidEditor' : 'unimap.editor')
    return { ok: true, uri: target.toString() }
  }

  async function prepareFile(command: string, directory: string, siblings: string[]) {
    const diagram = command === 'unimap.newDiagram'
    const suffix = diagram ? '.mmd' : '.um'
    const base = diagram ? '未命名流程图' : '未命名导图'
    const names = new Set(siblings.map(folded))
    let value = base
    for (let n = 2; names.has(folded(value + suffix)); n++) value = base + ' ' + n
    const stem = (s: string) => (s.trim().toLowerCase().endsWith(suffix) ? s.trim().slice(0, -suffix.length) : s).trim()
    const validateInput = (s: string) => {
      const name = stem(s)
      if (!safePath(name) || /[\/<>?"|*]|\.$/.test(name)) return '请输入有效的名称，不能包含路径。'
      if (mapFile.test(name)) return '请选择与新建文件类型一致的扩展名。'
      if (names.has(folded(name + suffix))) return '已存在同名条目，请换一个名称。'
    }
    const input = await code.window.showInputBox({
      title: diagram ? '新建 Mermaid' : '新建导图',
      prompt: '导图目录  /' + directory, value, validateInput,
    })
    if (input === undefined) return
    const message = validateInput(input)
    if (message) {
      void code.window.showErrorMessage('UniMap · ' + message)
      return
    }
    const name = stem(input)
    const text = diagram ? 'flowchart TD\n    A --> B\n'
      : serializeUmFile(createMindMapDocument({ name, root: createMindMapNode({ text: name }) }))
    return { name: name + suffix, text }
  }

  const tree = createLogicalTree(code, client, refresh, open, prepareFile)
  let subscription: { remote: GatewayRemoteClient; stop: () => void } | undefined
  let pending: Promise<boolean> | undefined
  let closed = false
  let epoch = 0

  function reset() {
    epoch++
    pending = undefined
    tree.clear()
  }
  function listen() {
    const remote = client()
    if (subscription?.remote !== remote) {
      subscription?.stop()
      if (tree.active()) reset()
      subscription = { remote, stop: remote.onEvent(event => {
        if (closed || subscription?.remote !== remote) return
        if (event.type === 'vault-switched') {
          reset()
          refresh()
        }
      }) }
    }
    return remote
  }

  // Share one cold load across panels. Failed or cancelled loads never poison subsequent refreshes.
  async function ready() {
    if (closed) return false
    if (pending) return pending
    const remote = listen()
    const generation = epoch
    const load = async () => {
      const selected = tree.selected()
      if (selected && tree.connected() && selected.scope === scopeOf(await currentRoot(remote))) {
        return epoch === generation && tree.connected()
      }
      if (epoch !== generation) return false
      if (selected) tree.clear()
      const saved = preferences.getMapView?.()
      if (saved?.viewId && saved.viewId !== mapDirectory && saved.scope) {
        const restored = await tree.select(saved.viewId, saved.scope)
        if (epoch !== generation || restored.ok) return epoch === generation && restored.ok
      }
      const result = await tree.select(mapDirectory)
      return epoch === generation && result.ok
    }
    pending = load().catch(() => false)
    try { return await pending }
    finally { if (epoch === generation) pending = undefined }
  }

  async function select(viewId?: string, scope?: string) {
    listen()
    epoch++
    pending = undefined
    const result = await tree.select(viewId, scope)
    if (result.ok) await preferences.setMapView?.(tree.selected())
    return result
  }

  async function children(raw?: unknown) {
    if (await ready()) return tree.children(raw)
    if (raw != null || closed) return []
    const row = new code.TreeItem('导图目录暂不可用，点击重新连接', code.TreeItemCollapsibleState.None)
    row.command = {command:'unimap.checkServer',title:'重新连接'}
    return [row]
  }

  async function run(command: string, raw?: unknown, expectedScope?: unknown) {
    try {
      if (command === 'unimap.vaultInfo') {
        const info = await client().vault.info()
        void code.window.showInformationMessage('UniMap · ' + info.name + ' · ' + info.mapCount + ' 张导图')
        return { ok: true }
      }
      if (!await ready()) return { ok: false, reason: 'VIEW_UNAVAILABLE' }
      if (command === 'unimap.checkServer') {
        refresh()
        void code.window.showInformationMessage('UniMap 已连接导图目录。')
        return { ok: true }
      }
      // A previously registered command may still carry a physical path. Resolve
      // that exact locator once; never interpret a displayed alias as a disk path.
      if (command === 'unimap.openMap' && typeof raw === 'string') {
        const remote = client()
        const root = await currentRoot(remote)
        const scope = scopeOf(root)
        if (typeof expectedScope !== 'string' || scope !== expectedScope || !mapFile.test(raw) || !safePath(raw)) {
          throw new Error()
        }
        const binding = await remote.call<{file: string; resourceId: string}>('storage.vfs','locate', {
          file: raw, expectedVaultRoot: root,
        })
        if (binding.file !== raw || !binding.resourceId || !tree.connected() || await currentRoot(remote) !== root) {
          throw new Error()
        }
        return await open(raw, scope, binding.resourceId)
      }
      return await tree.run(command, raw)
    } catch {
      void code.window.showErrorMessage('UniMap · 资料库或导图已更改，请刷新目录后重试。')
      return { ok: false, reason: 'VAULT_OPERATION_FAILED' }
    }
  }

  return {
    ready, children, run, select, drop: tree.drop, sidebarName: tree.sidebarName,
    dispose() {
      closed = true
      subscription?.stop()
      reset()
    },
  }
}
