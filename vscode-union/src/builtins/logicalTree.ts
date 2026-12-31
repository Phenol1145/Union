import type * as vscode from 'vscode'
import type { GatewayRemoteClient } from '@uni/gateway-client'
import { currentRoot, safePath, scopeOf } from './unimapVaultFs.js'

export type LogicalEntry = {
  id: string
  parentId: string | null
  kind: 'file' | 'folder'
  name: string
  path: string
  resourceId?: string
  physicalId?: string
  relPath?: string
}
type Hidden<Entry> = Partial<Entry> & { resourceId: string; relPath: string }
type Snapshot<Entry> = {
  directory?: string
  projection?: string
  viewId: string
  revision: number
  entries: Entry[]
  hidden?: Hidden<Entry>[]
}
type Session<Entry> = {
  client: GatewayRemoteClient
  endpoint: string
  root: string
  scope: string
  name: string
  snapshot: Snapshot<Entry>
  presentSnapshot: boolean
}
type Ref = { projection?: string; viewId: string; revision: number; scope: string; id?: string; resourceId?: string; logicalRoot?: boolean }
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
type Profile<Entry extends LogicalEntry> = {
  title: string
  noun: string
  projection?: 'datasets'
  originalDescription?: string
  directory?: string
  prepareFile?(command: string, directory: string, siblingNames: string[]): Promise<{name: string; text: string} | undefined>
  extension: RegExp
  activeContext: string
  moveContext: string
  commands: {
    select: string
    refresh: string
    open: string
    openWith?: string
    search?: readonly string[]
    newFolder: string
    rename: string
    renameFolder?: string
    selectMove: string
    move: string
    cancelMove: string
    unlink: string
    unlinkFolder?: string
    restore: string
    newFile?: readonly string[]
  }
  validFile?(entry: Entry): boolean
  restoreItem?(ref: Hidden<Entry>): vscode.QuickPickItem | undefined
  decorate(row: vscode.TreeItem, entry: Entry, scope: string): void
  open(entry: Entry, root: string, scope: string, command: string): Promise<unknown>
}

/** View-scoped actions only. The adapter decides which original an editor can open. */
export function createViewTree<Entry extends LogicalEntry>(
  code: typeof import('vscode'),
  client: () => GatewayRemoteClient,
  refresh: () => void,
  profile: Profile<Entry>,
) {
  type Active = Session<Entry>
  const { commands, projection, directory } = profile
  const request = projection ? { projection } : {}
  function validPath(path?: string): path is string {
    return typeof path === 'string' && safePath(path) && profile.extension.test(path)
  }
  function visible(entry: Entry) {
    if (typeof entry.path !== 'string' || !safePath(entry.path) || typeof entry.name !== 'string') return false
    if (entry.kind === 'folder') return true
    return entry.kind === 'file' && typeof entry.resourceId === 'string' && !!entry.resourceId && validPath(entry.relPath)
      && (!entry.physicalId || entry.physicalId === 'workspace://' + entry.relPath)
      && (!profile.validFile || profile.validFile(entry))
  }
  function restoreChoice(ref: Hidden<Entry>) {
    if (!ref.resourceId || !validPath(ref.relPath)) return
    const item = profile.restoreItem ? profile.restoreItem(ref) : { label: ref.relPath }
    if (item) return { ...item, resourceId: ref.resourceId }
  }

  let current: Active | undefined
  let cut: Ref | undefined
  let selection = 0

  function mark(ref?: Ref) {
    cut = ref
    void code.commands.executeCommand('setContext', profile.moveContext, !!cut)
  }
  function activate(session: Active | undefined) {
    current = session
    void code.commands.executeCommand('setContext', profile.activeContext, !!current)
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
    void code.window.showErrorMessage(profile.title + ' · ' + detail)
    if (reason === 'CONFLICT' || reason === 'NOT_FOUND') {
      mark()
      refresh()
    }
    return { ok: false, reason }
  }

  // Keep the root private to this session. Never accept a disk path or RPC endpoint from a tree command.
  function bound(s: Active) {
    return current === s && client() === s.client && s.client.currentServerUrl === s.endpoint
  }
  async function check(s: Active) {
    if (!bound(s) || await currentRoot(s.client) !== s.root || !bound(s)) {
      throw new ViewError(stale)
    }
  }
  function verify(snapshot: Snapshot<Entry>, viewId: string) {
    // Older servers ignore unknown parameters and return the map directory.
    if (projection && snapshot.projection !== projection) {
      throw new ViewError('当前资料库服务尚不支持数据集逻辑目录，请升级服务后重试。')
    }
    if (snapshot.viewId !== viewId || !Number.isSafeInteger(snapshot.revision) || !Array.isArray(snapshot.entries)) {
      throw new ViewError(stale)
    }
    return snapshot
  }
  async function load(remote: GatewayRemoteClient, root: string, viewId: string) {
    const snapshot = verify(await remote.call<Snapshot<Entry>>('storage.vfs', 'list', {
      ...request, viewId, expectedVaultRoot: root,
    }), viewId)
    if (directory && (snapshot.projection !== undefined || snapshot.directory !== directory)) {
      throw new ViewError('当前资料库服务不支持统一导图目录，请升级服务后重试。')
    }
    return snapshot
  }
  async function select(viewId?: string, expectedScope?: string) {
    const attempt = ++selection
    if (viewId === '' && directory) viewId = directory
    try {
      if (viewId !== '') {
        const remote = client()
        const root = await currentRoot(remote)
        if (expectedScope && scopeOf(root) !== expectedScope) return cancelled
        const endpoint = remote.currentServerUrl
        const catalog = await remote.storage.views.list()
        if (attempt !== selection) return cancelled
        const views = catalog.views.filter(view =>
          !view.source?.spaces?.length || view.source.spaces.includes('workspace'))
        if (viewId === undefined) {
          const choices = views.map(v => ({ label: v.name, description: v.id, viewId: v.id }))
          if (!directory) choices.unshift({ label: '原件列表', description: profile.originalDescription ?? '', viewId: '' })
          if (!choices.length) throw new ViewError('请先在 UniStorage 创建包含工作区的逻辑视图。')
          const picked = await code.window.showQuickPick(choices, {
            placeHolder: directory ? '选择导图筛选，目录结构在所有筛选中共享' : '选择 UniStorage 逻辑视图或原件列表',
          })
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
          const session = { client: remote, endpoint, root, scope: scopeOf(root), name: view.name, snapshot, presentSnapshot: true }
          activate(session)
        }
      }
      if (viewId === '') clear()
      refresh()
      return { ok: true, viewId }
    } catch (error) {
      return failure(error)
    }
  }

  function reference(s: Active, entry?: Entry): Ref {
    const { viewId, revision } = s.snapshot
    return { ...request, viewId, revision, scope: s.scope,
      ...(entry ? { id: entry.id, resourceId: entry.resourceId } : { logicalRoot: true }) }
  }

  function item(s: Active, entry: Entry) {
    const folder = entry.kind === 'folder'
    const row = new code.TreeItem(entry.name, folder
      ? code.TreeItemCollapsibleState.Collapsed : code.TreeItemCollapsibleState.None)
    profile.decorate(row, entry, s.scope)
    row.tooltip = folder || directory ? entry.path : entry.path + '\n原件  ' + entry.relPath
    if (cut?.id === entry.id) row.description = '待移动'
    const ref = reference(s, entry)
    if (!folder && entry.relPath && entry.resourceId) {
      row.command = { command: commands.open, title: '打开原件', arguments: [ref] }
    }
    const { name, path, kind, parentId, physicalId, relPath } = entry
    return Object.assign(row, { name, path, kind, parentId, physicalId, relPath }, ref)
  }

  function link(s: Active, label: string, command: string, icon: string, args: unknown[] = []) {
    const row = new code.TreeItem(label, code.TreeItemCollapsibleState.None)
    row.iconPath = new code.ThemeIcon(icon)
    row.command = { command, title: label, arguments: args }
    return Object.assign(row, reference(s))
  }

  function entryOf(s: Active, raw: unknown): Entry {
    const ref = raw as Ref | undefined
    const { viewId, revision, entries } = s.snapshot
    if (!ref || ref.projection !== projection || ref.viewId !== viewId || ref.scope !== s.scope || ref.revision !== revision) throw new ViewError(stale)
    const entry = entries.find(e => e.id === ref.id)
    if (!entry || !visible(entry) || entry.resourceId !== ref.resourceId) throw new ViewError(stale)
    return entry
  }

  async function children(raw?: unknown): Promise<vscode.TreeItem[]> {
    const s = current
    if (!s) return []
    const title = link(s, s.name + ' · 切换视图', commands.select, 'list-tree')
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
        if (directory && s.snapshot.viewId !== directory) {
          rows.push(link(s, '返回全部文件', commands.select, 'clear-all', [directory]))
        } else if (directory && commands.newFile?.[0]) {
          rows.push(link(s, '新建导图', commands.newFile[0], 'new-file', [reference(s)]))
        }
        if (cut) rows.push(link(s, directory ? '移动到根目录' : '移动到此视图根目录', commands.move, 'clippy', [reference(s)]))
        if (s.snapshot.hidden?.some(restoreChoice)) {
          rows.push(link(s, '恢复已移出的' + profile.noun + '…', commands.restore, 'discard', [reference(s)]))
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
      return raw == null ? [title, link(s, directory ? '目录不可用，重新加载全部文件' : '视图不可用，返回原件列表',
        commands.select, 'folder-opened', [directory ?? ''])] : []
    }
  }

  async function openEntry(s: Active, entry: Entry, command = commands.open) {
    const { id, resourceId } = entry
    if (entry.kind !== 'file' || !resourceId) throw new ViewError('请选择逻辑视图中的' + profile.noun + '。')
    await check(s)
    const resolved = await s.client.call<Entry>('storage.vfs', 'resolve', {
      ...request, viewId: s.snapshot.viewId, id, resourceId, expectedVaultRoot: s.root,
    })
    if (resolved.id !== id || resolved.resourceId !== resourceId || resolved.kind !== 'file'
      || !visible(resolved) || (projection && entry.relPath !== resolved.relPath)) throw new ViewError(stale)
    await check(s)
    return profile.open(resolved, s.root, s.scope, command)
  }

  async function change(s: Active, expectedRevision: number, action: Action, offerUndo = true, attempt = selection) {
    await check(s)
    if (s.snapshot.revision !== expectedRevision || attempt !== selection) throw new ViewError(stale)
    const viewId = s.snapshot.viewId
    const previous = offerUndo && (action.type === 'move' || action.type === 'rename')
      ? s.snapshot.entries.find(entry => entry.id === action.id) : undefined
    s.presentSnapshot = false
    // Legacy `change` ignores the projection and could mkdir in a map tree at the same revision.
    const method = projection === 'datasets' ? 'changeDatasets' : 'change'
    const result = verify(await s.client.call<Snapshot<Entry>>('storage.vfs', method, {
      ...request, viewId, expectedVaultRoot: s.root, expectedRevision, action,
    }), viewId)
    if (current === s) {
      if (result.revision >= s.snapshot.revision) {
        s.snapshot = result
        s.presentSnapshot = true
        if (previous && result.revision !== expectedRevision) {
          const inverse: Action = action.type === 'move'
            ? { type: 'move', id: previous.id, parentId: previous.parentId }
            : { type: 'rename', id: previous.id, name: previous.name }
          const verb = action.type === 'move' ? '移动' : '改名'
          void Promise.resolve(code.window.showInformationMessage(
            (directory ? '已在导图目录中' : '已在「' + s.name + '」中') + verb + '，原件路径不变。', '撤销'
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

  function targetParent(s: Active, raw?: unknown) {
    if (raw == null) return null
    const ref = raw as Ref
    if (ref.logicalRoot && ref.projection === projection && ref.viewId === s.snapshot.viewId && ref.scope === s.scope && ref.revision === s.snapshot.revision) {
      return null
    }
    const target = entryOf(s, raw)
    return target.kind === 'folder' ? target.id : target.parentId
  }

  async function moveEntry(s: Active, entry: Entry, parentId: string | null) {
    if (parentId === entry.id) throw new ViewError('文件夹不能移入自身。')
    if (parentId === entry.parentId) {
      mark()
      refresh()
      void code.window.showInformationMessage('该条目已在目标目录中。请拖到其他文件夹以移动。')
      return { ok: true, viewId: s.snapshot.viewId }
    }
    return change(s, s.snapshot.revision, { type: 'move', id: entry.id, parentId })
  }

  async function drop(source: unknown, target?: unknown) {
    try {
      const s = current
      if (!s || !source) throw new ViewError('请先在当前视图选择移动源。')
      const entry = entryOf(s, source)
      const parentId = targetParent(s, target)
      return await moveEntry(s, entry, parentId)
    } catch (error) {
      return failure(error)
    }
  }

  async function renameOrCreate(s: Active, parentId: string | null, entry?: Entry) {
    const { revision, entries } = s.snapshot
    const suffix = entry?.kind === 'file' ? entry.name.slice(entry.name.lastIndexOf('.')) : ''
    const names = new Set(entries.filter(e => e.parentId === parentId && e.id !== entry?.id).map(e => fold(e.name)))
    const normalize = (input: string) => {
      const name = input.trim()
      return suffix && !profile.extension.test(name) ? name + suffix : name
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
      prompt: directory ? '所有筛选共享此目录。磁盘原件保持不变。' : '仅修改「' + s.name + '」，磁盘原件保持不变。', value,
      valueSelection: [0, value.length - suffix.length], validateInput,
    })
    if (input === undefined) return cancelled
    const message = validateInput(input)
    if (message) throw new ViewError(message)
    const name = normalize(input)
    return change(s, revision, entry ? { type: 'rename', id: entry.id, name } : { type: 'mkdir', parentId, name })
  }

  async function createFile(s: Active, command: string, raw?: unknown) {
    const {viewId, revision, entries} = s.snapshot
    if (!directory || !profile.prepareFile || viewId !== directory) {
      const reset = '返回全部文件'
      void Promise.resolve(code.window.showInformationMessage(
        '当前正在筛选导图。请先返回全部文件，再选择新建位置。', reset,
      )).then(async choice => {
        if (choice === reset && directory && bound(s)) {
          await code.commands.executeCommand(commands.select, {baseViewId:directory, vaultScope:s.scope})
        }
      }).catch(failure)
      return {ok: false, reason: 'MAP_FILTER_ACTIVE'}
    }
    const parentId = targetParent(s, raw)
    const parent = parentId === null ? undefined : entries.find(e => e.id === parentId && e.kind === 'folder')
    if (parentId !== null && !parent) throw new ViewError(stale)
    const attempt = selection
    const draft = await profile.prepareFile(command, parent?.path ?? '', entries.filter(e => e.parentId === parentId).map(e => e.name))
    if (!draft) return cancelled
    await check(s)
    if (attempt !== selection || revision !== s.snapshot.revision) throw new ViewError(stale)
    const {entry, snapshot} = await s.client.call<{entry: Entry; snapshot: Snapshot<Entry>}>(
      'storage.vfs', 'createMap', {viewId, expectedVaultRoot: s.root, expectedRevision: revision, parentId, ...draft})
    try {
      await check(s)
      const next = verify(snapshot, viewId)
      const created = next.entries.find(e => e.id === entry.id && e.resourceId === entry.resourceId)
      if (attempt !== selection || next.revision <= revision || next.revision < s.snapshot.revision ||
          !created || created.kind !== 'file' || !visible(created) || created.parentId !== parentId ||
          created.name !== draft.name || created.relPath !== entry.relPath) throw new ViewError(stale)
      s.snapshot = next
      s.presentSnapshot = true
      mark()
      refresh()
      return await openEntry(s, created)
    } catch {
      if (current === s) refresh()
      throw new ViewError('文件已创建，暂时无法打开。请刷新目录后重试。')
    }
  }

  async function run(command: string, raw?: unknown, ..._args: unknown[]): Promise<unknown> {
    try {
      const s = current
      if (!s) throw new ViewError(stale)
      const { revision, entries, hidden } = s.snapshot
      if (commands.search?.includes(command)) {
        const files = entries.filter(e => e.kind === 'file' && visible(e))
        if (!files.length) throw new ViewError('当前视图中没有' + profile.noun + '。')
        const pick = await code.window.showQuickPick(files.map(entry => ({
          label: entry.name, description: entry.path, entry,
        })), { placeHolder: '搜索当前视图的名称或逻辑路径', matchOnDescription: true })
        return pick ? await openEntry(s, pick.entry) : cancelled
      }
      if (commands.newFile?.includes(command)) {
        if (command === 'unimap.newMapInFolder' && (raw as Entry)?.kind !== 'folder') {
          throw new ViewError('请先选择目标文件夹。')
        }
        return await createFile(s, command, raw)
      }
      if (command === commands.open || (commands.openWith && command === commands.openWith)) {
        return await openEntry(s, entryOf(s, raw), command)
      }
      switch (command) {
        case commands.refresh:
          s.presentSnapshot = false
          refresh()
          return { ok: true }
        case commands.newFolder:
          return await renameOrCreate(s, targetParent(s, raw))
        case commands.renameFolder:
        case commands.rename: {
          const entry = entryOf(s, raw)
          if (commands.renameFolder && (command === commands.renameFolder) !== (entry.kind === 'folder')) throw new ViewError(stale)
          return await renameOrCreate(s, entry.parentId, entry)
        }
        case commands.selectMove: {
          const entry = entryOf(s, raw)
          await check(s)
          if (revision !== s.snapshot.revision) throw new ViewError(stale)
          mark(reference(s, entry))
          refresh()
          return { ok: true }
        }
        case commands.move:
          return drop(cut, raw)
        case commands.cancelMove:
          mark()
          refresh()
          return { ok: true }
        case commands.unlink:
        case commands.unlinkFolder: {
          const entry = entryOf(s, raw)
          if (commands.unlinkFolder && (command === commands.unlinkFolder) !== (entry.kind === 'folder')) throw new ViewError(stale)
          if (entries.some(e => e.parentId === entry.id)) throw new ViewError('只能移除空的逻辑文件夹。')
          const answer = await code.window.showWarningMessage(
            directory ? '从导图目录移除「' + entry.name + '」？所有筛选都会同步隐藏该条目，磁盘原件保持不变。'
              : '从「' + s.name + '」移除「' + entry.name + '」？磁盘原件和其他视图保持不变。',
            { modal: true }, directory ? '移出目录' : '移出视图')
          if (answer !== (directory ? '移出目录' : '移出视图')) return cancelled
          return await change(s, revision, { type: 'unlink', id: entry.id })
        }
        case commands.restore: {
          if (raw != null && (!(raw as Ref).logicalRoot || targetParent(s, raw) !== null)) throw new ViewError(stale)
          const refs = (hidden ?? []).map(restoreChoice).filter(item => item !== undefined)
          if (!refs.length) throw new ViewError('当前视图没有可恢复的' + profile.noun + '。')
          const pick = await code.window.showQuickPick(refs, { placeHolder: '恢复到当前视图的根目录' })
          return pick ? await change(s, revision, { type: 'restore', resourceId: pick.resourceId }) : cancelled
        }
        default:
          throw new ViewError('此操作在逻辑视图中不可用。')
      }
    } catch (error) {
      return failure(error)
    }
  }

  return {
    select, children, run, drop, clear,
    // A label is presentation only. Do not use it to select or open a resource.
    resourceName(scope: string, resourceId: string, relPath: string) {
      const s = current
      if (!s || s.scope !== scope || !bound(s)) return
      const match = s.snapshot.entries.find(e => e.kind === 'file' && e.resourceId === resourceId &&
        e.relPath === relPath && visible(e))
      // The active editor has already presented this snapshot in the shelf.
      // A subsequent root refresh must see an external rename, even on the first tree read.
      if (match) s.presentSnapshot = false
      return match?.name
    },
    active: () => !!current,
    connected: () => !!current && bound(current),
    selected: () => current ? { viewId: current.snapshot.viewId, scope: current.scope } : undefined,
  }
}
