import type * as vscode from 'vscode'
import type { GatewayRemoteClient } from '@uni/gateway-client'
import { currentRoot, mapFile, mapUri, safePath, scopeOf } from './unimapVaultFs.js'

type Entry = {
  id: string
  parentId: string | null
  kind: 'file' | 'folder'
  name: string
  path: string
  resourceId?: string
  physicalId?: string
  relPath?: string
}
type Snapshot = {
  viewId: string
  revision: number
  entries: Entry[]
  hidden?: { resourceId: string; relPath: string }[]
}
type Session = {
  client: GatewayRemoteClient
  endpoint: string
  root: string
  scope: string
  name: string
  snapshot: Snapshot
  presentSnapshot: boolean
}
type Ref = { viewId: string; revision: number; scope: string; id?: string; resourceId?: string; logicalRoot?: boolean }
type Action =
  | { type: 'mkdir'; parentId: string | null; name: string }
  | { type: 'move'; id: string; parentId: string | null }
  | { type: 'rename'; id: string; name: string }
  | { type: 'unlink'; id: string }
  | { type: 'restore'; resourceId: string }

const cancelled = { ok: false, reason: 'CANCELLED' }
const stale = '视图或资料库已更改，请刷新后重新选择条目。'
class ViewError extends Error {}
const fold = (s: string) => s.normalize('NFC').toLowerCase()
const validFile = (s?: string): s is string => !!s && safePath(s) && mapFile.test(s)
function visible(entry: Entry) {
  if (!safePath(entry.path)) return false
  if (entry.kind === 'folder') return true
  return entry.kind === 'file' && !!entry.resourceId && validFile(entry.relPath)
    && (!entry.physicalId || entry.physicalId === 'workspace://' + entry.relPath)
}

export function createLogicalTree(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  open: (file: string, scope: string, resourceId: string) => Promise<unknown>,
) {
  let current: Session | undefined
  let cut: Ref | undefined
  let selection = 0

  function mark(ref?: Ref) {
    cut = ref
    void code.commands.executeCommand('setContext', 'unimap.hasMoveSource', !!cut)
  }
  function activate(session: Session | undefined) {
    current = session
    void code.commands.executeCommand('setContext', 'unimap.storageViewActive', !!current)
    mark()
  }
  function clear() {
    selection++
    activate(undefined)
  }
  function failure(error: unknown) {
    const reason = (error as { code?: string })?.code ?? 'VIEW_UNAVAILABLE'
    const detail = error instanceof ViewError ? error.message
      : reason === 'METHOD_NOT_FOUND' ? '当前资料库服务尚不支持逻辑目录，请升级服务后重试。'
      : reason === 'CONFLICT' ? '视图已更新或目标重名，请刷新后重试。'
      : reason === 'NOT_FOUND' ? '视图或原件已不可用，请重新选择。'
      : reason === 'INVALID_PARAMS' ? '请检查名称、目标文件夹和移动范围。'
      : '无法访问逻辑视图，请检查资料库连接和权限。'
    void code.window.showErrorMessage('UniMap · ' + detail)
    if (reason === 'CONFLICT' || reason === 'NOT_FOUND') {
      mark()
      refresh()
    }
    return { ok: false, reason }
  }

  // Keep the root private to this session. Never accept a disk path or RPC endpoint from a tree command.
  function bound(s: Session) {
    return current === s && client() === s.client && s.client.currentServerUrl === s.endpoint
  }
  async function check(s: Session) {
    if (!bound(s) || await currentRoot(s.client) !== s.root || !bound(s)) {
      throw new ViewError(stale)
    }
  }
  async function load(remote: GatewayRemoteClient, root: string, viewId: string) {
    const snapshot = await remote.call<Snapshot>('storage.vfs', 'list', { viewId, expectedVaultRoot: root })
    if (snapshot.viewId !== viewId || !Number.isSafeInteger(snapshot.revision)) throw new ViewError(stale)
    return snapshot
  }
  async function select(viewId?: string, expectedScope?: string) {
    const attempt = ++selection
    try {
      if (viewId !== '') {
        const remote = client()
        const root = await currentRoot(remote)
        if (expectedScope && scopeOf(root) !== expectedScope) return cancelled
        const endpoint = remote.currentServerUrl
        const { views } = await remote.storage.views.list()
        if (viewId === undefined) {
          const choices = [
            { label: '原件列表', description: '按磁盘目录浏览', viewId: '' },
            ...views.map(v => ({ label: v.name, description: v.id, viewId: v.id })),
          ]
          const picked = await code.window.showQuickPick(choices, { placeHolder: '选择 UniStorage 逻辑视图或原件列表' })
          if (!picked) return cancelled
          viewId = picked.viewId
        }
        if (attempt !== selection) return cancelled
        if (viewId) {
          const view = views.find(v => v.id === viewId)
          if (!view) throw new ViewError('找不到选定的逻辑视图。')
          if (client() !== remote || endpoint !== remote.currentServerUrl) throw new ViewError(stale)
          const snapshot = await load(remote, root, viewId)
          if (await currentRoot(remote) !== root || client() !== remote || endpoint !== remote.currentServerUrl) throw new ViewError(stale)
          if (attempt !== selection) return cancelled
          activate({ client: remote, endpoint, root, scope: scopeOf(root), name: view.name, snapshot, presentSnapshot: true })
        }
      }
      if (viewId === '') clear()
      refresh()
      return { ok: true, viewId }
    } catch (error) {
      return failure(error)
    }
  }

  function reference(s: Session, entry?: Entry): Ref {
    const { viewId, revision } = s.snapshot
    return { viewId, revision, scope: s.scope,
      ...(entry ? { id: entry.id, resourceId: entry.resourceId } : { logicalRoot: true }) }
  }

  function item(s: Session, entry: Entry) {
    const folder = entry.kind === 'folder'
    const diagram = /\.(mmd|mermaid)$/i.test(entry.relPath ?? '')
    const row = new code.TreeItem(entry.name, folder
      ? code.TreeItemCollapsibleState.Collapsed : code.TreeItemCollapsibleState.None)
    row.iconPath = new code.ThemeIcon(folder ? 'folder' : diagram ? 'type-hierarchy-sub' : 'graph')
    row.contextValue = folder ? 'unimap.folder' : diagram ? 'unimap.mmd' : 'unimap.map'
    row.tooltip = folder ? entry.path : entry.path + '\n原件  ' + entry.relPath
    if (cut?.id === entry.id) row.description = '待移动'
    const ref = reference(s, entry)
    if (!folder && entry.relPath && entry.resourceId) {
      row.command = { command: 'unimap.openMap', title: '打开原件', arguments: [ref] }
      if (code.Uri) row.resourceUri = mapUri(code, entry.relPath, s.scope, entry.resourceId)
    }
    const { name, path, kind, parentId, physicalId, relPath } = entry
    return Object.assign(row, { name, path, kind, parentId, physicalId, relPath }, ref)
  }

  function link(s: Session, label: string, command: string, icon: string, args: unknown[] = []) {
    const row = new code.TreeItem(label, code.TreeItemCollapsibleState.None)
    row.iconPath = new code.ThemeIcon(icon)
    row.command = { command, title: label, arguments: args }
    return Object.assign(row, reference(s))
  }

  function entryOf(s: Session, raw: unknown): Entry {
    const ref = raw as Ref | undefined
    const { viewId, revision, entries } = s.snapshot
    if (!ref || ref.viewId !== viewId || ref.scope !== s.scope || ref.revision !== revision) throw new ViewError(stale)
    const entry = entries.find(e => e.id === ref.id)
    if (!entry || !visible(entry) || entry.resourceId !== ref.resourceId) throw new ViewError(stale)
    return entry
  }

  async function children(raw?: unknown): Promise<vscode.TreeItem[]> {
    const s = current
    if (!s) return []
    const title = link(s, s.name + ' · 切换视图', 'unimap.selectStorageView', 'list-tree')
    try {
      if (!bound(s)) throw new ViewError(stale)
      let parentId: string | null = null
      const rows: vscode.TreeItem[] = []
      if (raw == null) {
        // A selection or change already returned a complete directory. Consume it once.
        if (s.presentSnapshot) {
          s.presentSnapshot = false
          await check(s)
        } else {
          const next = await load(s.client, s.root, s.snapshot.viewId)
          if (!bound(s)) return []
          if (next.revision >= s.snapshot.revision) s.snapshot = next
        }
        if (cut && cut.revision !== s.snapshot.revision) mark()
        rows.push(Object.assign(title, reference(s)))
        if (cut) rows.push(link(s, '移动到此视图根目录', 'unimap.moveToTargetFolder', 'clippy', [reference(s)]))
        if (s.snapshot.hidden?.some(ref => validFile(ref.relPath))) {
          rows.push(link(s, '恢复已移出的导图…', 'unimap.restoreStorageRef', 'discard', [reference(s)]))
        }
      } else {
        if ((raw as Entry).kind !== 'folder') return []
        parentId = entryOf(s, raw).id
      }
      for (const entry of s.snapshot.entries) {
        if (entry.parentId === parentId && visible(entry)) rows.push(item(s, entry))
      }
      return rows
    } catch {
      return raw == null ? [title, link(s, '视图不可用，返回原件列表', 'unimap.selectStorageView', 'folder-opened', [''])] : []
    }
  }

  async function openEntry(s: Session, entry: Entry) {
    const { id, resourceId } = entry
    if (entry.kind !== 'file' || !resourceId) throw new ViewError('请选择逻辑视图中的导图。')
    await check(s)
    const resolved = await s.client.call<Entry>('storage.vfs', 'resolve', {
      viewId: s.snapshot.viewId, id, resourceId, expectedVaultRoot: s.root,
    })
    if (resolved.id !== id || resolved.resourceId !== resourceId || resolved.kind !== 'file'
      || !visible(resolved) || !resolved.relPath) throw new ViewError(stale)
    await check(s)
    return open(resolved.relPath, s.scope, resourceId)
  }

  async function change(s: Session, expectedRevision: number, action: Action, offerUndo = true) {
    await check(s)
    if (s.snapshot.revision !== expectedRevision) throw new ViewError(stale)
    const viewId = s.snapshot.viewId
    const previous = offerUndo && (action.type === 'move' || action.type === 'rename')
      ? s.snapshot.entries.find(entry => entry.id === action.id) : undefined
    const result = await s.client.call<Snapshot>('storage.vfs', 'change', {
      viewId, expectedVaultRoot: s.root, expectedRevision, action,
    })
    if (current === s && result.viewId === viewId) {
      if (result.revision >= s.snapshot.revision) {
        s.snapshot = result
        s.presentSnapshot = true
        if (previous && result.revision !== expectedRevision) {
          const inverse: Action = action.type === 'move'
            ? { type: 'move', id: previous.id, parentId: previous.parentId }
            : { type: 'rename', id: previous.id, name: previous.name }
          const verb = action.type === 'move' ? '移动' : '改名'
          void Promise.resolve(code.window.showInformationMessage(
            '已在「' + s.name + '」中' + verb + '，原件路径不变。', '撤销'
          )).then(async choice => {
            if (choice === '撤销' && bound(s)) await change(s, result.revision, inverse, false)
          }).catch(failure)
        }
      }
      mark()
      refresh()
    }
    return { ok: true, viewId, revision: result.revision }
  }

  function targetParent(s: Session, raw?: unknown) {
    if (raw == null) return null
    const ref = raw as Ref
    if (ref.logicalRoot && ref.viewId === s.snapshot.viewId && ref.scope === s.scope && ref.revision === s.snapshot.revision) {
      return null
    }
    const target = entryOf(s, raw)
    return target.kind === 'folder' ? target.id : target.parentId
  }

  async function drop(source: unknown, target?: unknown) {
    try {
      const s = current
      if (!s || !source) throw new ViewError('请先在当前视图选择移动源。')
      const entry = entryOf(s, source)
      const parentId = targetParent(s, target)
      if (parentId === entry.id) throw new ViewError('文件夹不能移入自身。')
      return await change(s, s.snapshot.revision, { type: 'move', id: entry.id, parentId })
    } catch (error) {
      return failure(error)
    }
  }

  async function renameOrCreate(s: Session, parentId: string | null, entry?: Entry) {
    const { revision, entries } = s.snapshot
    const suffix = entry?.kind === 'file' ? entry.name.slice(entry.name.lastIndexOf('.')) : ''
    const names = new Set(entries.filter(e => e.parentId === parentId && e.id !== entry?.id).map(e => fold(e.name)))
    const normalize = (input: string) => {
      const name = input.trim()
      return suffix && !mapFile.test(name) ? name + suffix : name
    }
    const validateInput = (input: string) => {
      const name = normalize(input)
      if (!safePath(name) || /[\/<>?"|*]|\.$/.test(name)) return '请输入有效的名称，不能包含路径。'
      if (suffix && !name.endsWith(suffix)) return '不能更改原件的扩展名。'
      if (names.has(fold(name))) return '该目录中已有同名条目。'
    }
    let value = entry?.name ?? '新建文件夹'
    for (let i = 2; !entry && names.has(fold(value)); i++) value = '新建文件夹 ' + i
    const input = await code.window.showInputBox({
      title: entry ? '修改视图中的显示名称' : '新建逻辑文件夹',
      prompt: '仅修改「' + s.name + '」，磁盘原件保持不变。', value,
      valueSelection: [0, value.length - suffix.length], validateInput,
    })
    if (input === undefined) return cancelled
    const message = validateInput(input)
    if (message) throw new ViewError(message)
    const name = normalize(input)
    return change(s, revision, entry ? { type: 'rename', id: entry.id, name } : { type: 'mkdir', parentId, name })
  }

  async function run(command: string, raw?: unknown, ..._args: unknown[]): Promise<unknown> {
    try {
      const s = current
      if (!s) throw new ViewError(stale)
      const { revision, entries, hidden } = s.snapshot
      switch (command) {
        case 'unimap.refreshMaps':
          s.presentSnapshot = false
          refresh()
          return { ok: true }
        case 'unimap.openMap':
          return await openEntry(s, entryOf(s, raw))
        case 'unimap.quickOpenMap':
        case 'unimap.findMap': {
          const files = entries.filter(e => e.kind === 'file' && visible(e))
          if (!files.length) throw new ViewError('当前视图中没有导图。')
          const pick = await code.window.showQuickPick(files.map(entry => ({
            label: entry.name, description: entry.path, entry,
          })), { placeHolder: '搜索当前视图的名称或逻辑路径', matchOnDescription: true })
          return pick ? await openEntry(s, pick.entry) : cancelled
        }
        case 'unimap.newFolder':
          return await renameOrCreate(s, targetParent(s, raw))
        case 'unimap.renameFolder':
        case 'unimap.renameMap': {
          const entry = entryOf(s, raw)
          if (command.endsWith('Folder') !== (entry.kind === 'folder')) throw new ViewError(stale)
          return await renameOrCreate(s, entry.parentId, entry)
        }
        case 'unimap.selectForMove': {
          const entry = entryOf(s, raw)
          await check(s)
          if (revision !== s.snapshot.revision) throw new ViewError(stale)
          mark(reference(s, entry))
          refresh()
          return { ok: true }
        }
        case 'unimap.moveToTargetFolder':
          return drop(cut, raw)
        case 'unimap.cancelMove':
          mark()
          refresh()
          return { ok: true }
        case 'unimap.deleteMap':
        case 'unimap.deleteFolder': {
          const entry = entryOf(s, raw)
          if (command.endsWith('Folder') !== (entry.kind === 'folder')) throw new ViewError(stale)
          if (entries.some(e => e.parentId === entry.id)) throw new ViewError('只能移除空的逻辑文件夹。')
          const answer = await code.window.showWarningMessage(
            '从「' + s.name + '」移除「' + entry.name + '」？磁盘原件和其他视图保持不变。',
            { modal: true }, '移出视图')
          if (answer !== '移出视图') return cancelled
          return await change(s, revision, { type: 'unlink', id: entry.id })
        }
        case 'unimap.restoreStorageRef': {
          if (raw != null && (!(raw as Ref).logicalRoot || targetParent(s, raw) !== null)) throw new ViewError(stale)
          const refs = (hidden ?? []).filter(ref => ref.resourceId && validFile(ref.relPath))
          if (!refs.length) throw new ViewError('当前视图没有可恢复的导图。')
          const pick = await code.window.showQuickPick(refs.map(ref => ({ label: ref.relPath, resourceId: ref.resourceId })),
            { placeHolder: '恢复到当前视图的根目录' })
          return pick ? await change(s, revision, { type: 'restore', resourceId: pick.resourceId }) : cancelled
        }
        case 'unimap.newMap':
        case 'unimap.newMapInFolder':
        case 'unimap.newDiagram':
          throw new ViewError('请先切换到原件列表新建文件，再返回逻辑视图整理。')
        default:
          throw new ViewError('此操作在逻辑视图中不可用。')
      }
    } catch (error) {
      return failure(error)
    }
  }

  return {
    select, children, run, drop, clear,
    active: () => !!current,
    selected: () => current ? { viewId: current.snapshot.viewId, scope: current.scope } : undefined,
  }
}
