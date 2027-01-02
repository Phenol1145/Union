import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type * as vscode from 'vscode'
import {
  createMindMapDocument, createMindMapNode, isAnyDocument, isMindMapDocument,
  makeWrapper, parseUmFile, serializeUmFile, queryExtension, nodeQuery,
  type AnyDocument, type MindMapNode, type UmFile,
} from '../../../packages/unimap-engine/dist/index.js'
import { buildSidebarHtml, buildWebviewHtml } from '../../../vscode-unimap/src/html'
import { renderMermaidEditorHtml } from '../../../vscode-unimap/src/mermaidHtml'
import { createWebviewEditSync, noteWebviewEdit, shouldPushTextToWebview } from '../../../vscode-unimap/src/mermaidSync'
import { tryGetVscodeApi } from '../../../vscode-unimaterials/src/datasets/singleHostEngine'
import type { VscodeDisposable, VscodeWebviewLike, VscodeWebviewPanelLike, VscodeWebviewViewLike } from '../host/types.js'

interface EditorPayload {
  uri: string
  fsPath: string
  extensionPath: string
  document?: vscode.TextDocument
  webviewPanel: VscodeWebviewPanelLike & Partial<Pick<vscode.WebviewPanel, 'active' | 'onDidChangeViewState'>>
}

interface Services {
  extensionPath: string
  logicalName(uri: vscode.Uri): string | undefined
  sharedList(uri: vscode.Uri): Promise<unknown>
  catalog(): Promise<readonly unknown[]>
  dataset(operation: string, args: Record<string, unknown>): Promise<unknown>
  notify(message: string): Promise<void>
  openPlain(uri: string): Promise<void>
}

interface MapSession {
  id: string
  uri: string
  sidebarName(): string
  panel: EditorPayload['webviewPanel']
  state?: unknown
  editing: boolean
  ready: boolean
  pending: unknown[]
}

export const mapActions: Record<string, string> = {
  undo: 'undo', redo: 'redo', addChildNode: 'add-child', addSiblingNode: 'add-sibling',
  editNode: 'edit', deleteNode: 'delete-node', assignNodeType: 'assign-node-type',
  untypeNode: 'untype-node', navLeft: 'layout:nav-parent', navRight: 'layout:nav-child',
  navUp: 'layout:nav-prev', navDown: 'layout:nav-next', zoomIn: 'zoom-in', zoomOut: 'zoom-out',
  zoomReset: 'zoom-reset', exportSvg: 'export-svg', exportPng: 'export-png',
  exportJson: 'export-json', exportMarkdown: 'export-md', exportXmind: 'export-xmind',
  'shelf.pasteChild': 'shelf-paste-child', 'shelf.pasteSibling': 'shelf-paste-sibling',
  'shelf.replace': 'shelf-replace', 'shelf.releaseSlot': 'shelf-release',
  'shelf.clearAll': 'shelf-clear', 'shelf.prevSlot': 'shelf-prev', 'shelf.nextSlot': 'shelf-next',
  stageToActiveShelf: 'shelf-stage-external',
}

function assets(extensionPath: string, view: VscodeWebviewLike) {
  const root = path.join(extensionPath, 'dist', 'map')
  const api = tryGetVscodeApi()
  const webview = view as unknown as vscode.Webview
  const options = { enableScripts: true, localResourceRoots: api ? [api.Uri.file(root)] : [] }
  view.options = options
  return {
    cspSource: webview.cspSource ?? "'self'",
    toUri(rel: string) {
      const local = path.resolve(root, rel)
      if (!local.startsWith(root + path.sep)) throw new Error('无效的编辑器资源路径')
      return api && webview.asWebviewUri
        ? webview.asWebviewUri(api.Uri.file(local)).toString()
        : pathToFileURL(local).href
    },
    source: (name: string) => readFileSync(path.join(root, name), 'utf8'),
  }
}

interface KityNode {
  data: { text: string; id?: string; [key: string]: unknown }
  children?: KityNode[]
}

interface MapFile {
  wrapper: UmFile
  kity?: boolean
  encode(doc: AnyDocument): string
}

const kitySharingError = '旧版 Kity 导图无法保存共享实例，请先另存为 UniMap 格式'

// The historic KityMinder format uses node.data.text, while native Unimap
// files use document.root.text. Preserve unknown Kity fields across edits.
function decode(source: string, name: string): MapFile {
  const raw = source.trim()
  if (raw.startsWith('{')) {
    const json = JSON.parse(raw)
    if (!json.document && typeof json.root?.data?.text === 'string') {
      const originals = new Map<string, KityNode>()
      const assignedIds = new Set<string>()
      type Data = NonNullable<MindMapNode['data']>
      const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
      // Use the same allowlist in both directions. Kity owns the body and every
      // unrelated extension. Never promote arbitrary fields into node.data.
      const entity = (raw: unknown): Data | undefined => {
        if (!record(raw)) return
        const out: Data = { ...queryExtension(raw) }
        if (raw.nodeKind === 'block' || raw.nodeKind === 'edge-type') out.nodeKind = raw.nodeKind
        for (const key of ['typeId', 'edgeRole', 'targetType'] as const) {
          const value = raw[key]
          if (typeof value === 'string' && value.trim() && value === value.trim()) out[key] = value
        }
        const value = raw.valueType
        if (value === 'text' || value === 'integer' || value === 'number' ||
            value === 'boolean' || value === 'date' || value === 'null') out.valueType = value
        if (record(raw.math)) {
          if (typeof raw.math.display === 'boolean') out.math = { display: raw.math.display }
          else if (!Object.keys(raw.math).length) out.math = {}
        }
        if (record(raw.code) && typeof raw.code.language === 'string' && /^[a-zA-Z0-9_+#.-]{1,32}$/.test(raw.code.language)) {
          out.code = { language: raw.code.language }
        }
        if (record(raw.entityView) && typeof raw.entityView.id === 'string' &&
            /^(?:[a-z][a-z0-9-]{0,47}|@(?:native|math|markdown|table|code|source))$/.test(raw.entityView.id)) {
          out.entityView = { id: raw.entityView.id }
        }
        return Object.keys(out).length ? out : undefined
      }
      const read = (input: KityNode, parentId?: string): MindMapNode => {
        if (typeof input.data?.text !== 'string') throw new Error('无效的导图节点')
        const node = createMindMapNode({ id: input.data.id, text: input.data.text, parentId, data: entity(input.data.unionEntityV1),
          isExpanded: input.data.expandState !== 'collapse' })
        originals.set(node.id, input)
        node.children = (input.children ?? []).map(child => read(child, node.id))
        return node
      }
      const root = read(json.root)
      const write = (node: MindMapNode): KityNode => {
        if (node.data?.shared !== undefined) throw new Error(kitySharingError)
        const original = originals.get(node.id)
        const data: KityNode['data'] = { ...original?.data, text: node.text }
        const before = entity(data.unionEntityV1)
        // Old insert and paste commands produce native grids without a
        // selector. Kity needs an explicit binding even before a view switch.
        const after = entity(node.data && node.data.query === undefined
          ? { ...node.data, query: nodeQuery(node) } : node.data)
        if ((before || after) && data.id == null) assignedIds.add(node.id)
        // Both sides have the same deterministic key order. Leave an unchanged
        // namespace intact, including private fields inside legacy subobjects.
        if ((before || after) && JSON.stringify(before) !== JSON.stringify(after)) {
          if (data.unionEntityV1 !== undefined && !record(data.unionEntityV1)) {
            throw new Error('旧导图中的实体数据格式不兼容，请另存为 UniMap 格式')
          }
          const merged = { ...data.unionEntityV1 }
          for (const key of Object.keys(before ?? {})) delete merged[key]
          if (after) Object.assign(merged, after)
          if (Object.keys(merged).length) data.unionEntityV1 = merged
          else delete data.unionEntityV1
        }
        if (!original || assignedIds.has(node.id)) data.id = node.id
        if (!node.isExpanded || original?.data.expandState) data.expandState = node.isExpanded ? 'expand' : 'collapse'
        return { ...original, data, children: node.children.map(write) }
      }
      return {
        kity: true,
        wrapper: makeWrapper(createMindMapDocument({ root, name: root.text })),
        encode(doc) {
          if (!isMindMapDocument(doc)) throw new Error('请先另存为 UniMap 格式')
          return JSON.stringify({ ...json, root: write(doc.root) }, null, 2)
        },
      }
    }
  }
  const wrapper = raw ? parseUmFile(source, name) : makeWrapper(createMindMapDocument())
  if (!isAnyDocument(wrapper.document)) throw new Error('文档结构无效，请用源代码编辑器打开')
  return {
    wrapper,
    encode: doc => raw.startsWith('{')
      ? JSON.stringify({ ...wrapper, modified: doc.updatedAt, document: doc }, null, 2)
      : serializeUmFile(doc),
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class UniMapEditors {
  readonly #services: Services
  readonly #maps = new Set<MapSession>()
  readonly #titles = new Set<() => string>()
  readonly #views = new Map<VscodeWebviewViewLike, string>()
  readonly #cleanup = new Set<() => void>()
  #active?: MapSession
  #activeName?: string
  constructor(services: Services) { this.#services = services }

  #bind(subscriptions: VscodeDisposable[], onClose: () => void): () => void {
    const cleanup = () => {
      if (!this.#cleanup.delete(cleanup)) return
      for (const d of subscriptions.splice(0)) d.dispose()
      onClose()
    }
    this.#cleanup.add(cleanup)
    return cleanup
  }

  #syncFocus() {
    const editor = this.#active
    this.#activeName = editor?.sidebarName()
    const api = tryGetVscodeApi()
    void api?.commands.executeCommand('setContext', 'unimap.editorActive', !!editor)
    void api?.commands.executeCommand('setContext', 'unimap.textInputActive', !!editor?.editing)
    this.#updateSidebar()
  }

  // A view switch or alias change can happen without a new editor/session.
  // Keep the directory lookup off the high-frequency canvas state path.
  refreshSidebarName() {
    for (const update of this.#titles) if (update !== this.#active?.sidebarName) update()
    const name = this.#active?.sidebarName()
    if (name === this.#activeName) return
    this.#activeName = name
    this.#updateSidebar()
  }

  #updateSidebar() {
    const editor = this.#active
    for (const [view, kind] of this.#views) {
      void view.webview.postMessage?.({
        __onelookSidebarState: true, view: kind, hostMode: editor ? 'map' : 'none',
        active: this.#activeName, targetId: editor?.id, state: editor?.state,
      })
    }
  }

  sidebar(viewId: string, view: VscodeWebviewViewLike) {
    const kind = viewId === 'unimap.toolbar' ? 'toolbar' : 'shelf'
    const files = assets(this.#services.extensionPath, view.webview)
    const source = files.source('sidebar.html')
    const subscriptions: VscodeDisposable[] = []
    this.#views.set(view, kind)
    const cleanup = this.#bind(subscriptions, () => this.#views.delete(view))
    if (view.onDidDispose) subscriptions.push(view.onDidDispose(cleanup))
    if (view.webview.onDidReceiveMessage) subscriptions.push(view.webview.onDidReceiveMessage(raw => {
      const msg = raw as Record<string, unknown>
      if (msg?.__onelookSidebarAction && msg.action === 'sidebar-ready') return this.#updateSidebar()
      if (msg?.__onelookSidebarAction && this.#active && msg.targetId === this.#active.id &&
          typeof msg.action === 'string') return this.action(msg.action, msg.payload)
    }))
    view.webview.html = buildSidebarHtml({ ...files, source, view: kind })
    this.#updateSidebar()
  }

  async action(action: string, payload?: unknown) {
    const editor = this.#active
    if (!editor || editor.panel.active === false) return { ok: false, reason: 'NO_ACTIVE_MAP' }
    if (editor.editing && ['add-child', 'add-sibling', 'undo', 'redo', 'delete-node'].includes(action)) {
      return { ok: false, reason: 'TEXT_INPUT_ACTIVE' }
    }
    const message = { __onelookCommand: true, action, payload }
    if (!editor.ready) {
      editor.pending.push(message)
      return { ok: true, queued: true, targetUri: editor.uri, targetId: editor.id }
    }
    const delivered = await editor.panel.webview.postMessage?.(message)
    return delivered
      ? { ok: true, posted: true, targetUri: editor.uri, targetId: editor.id }
      : { ok: false, reason: 'WEBVIEW_UNAVAILABLE' }
  }

  updateCatalog(typeCatalog: readonly unknown[]) {
    for (const { panel } of this.#maps) void panel.webview.postMessage?.({ __onelookHost: true, typeCatalog })
  }

  resolve(viewType: string, payload: EditorPayload) {
    const { uri, fsPath, document: doc, webviewPanel: panel } = payload
    const webview = panel.webview
    if (!webview.onDidReceiveMessage || !webview.postMessage) throw new Error('缺少编辑器消息通道')
    const code = tryGetVscodeApi()
    const files = assets(payload.extensionPath, webview)
    const mermaid = viewType === 'unimap.mermaidEditor'
    // Lightweight non-text adapters may expose only an authenticated file
    // URI. They can preview the file, but cannot bypass VS Code to write it.
    const read = () => {
      if (doc?.getText) return doc.getText()
      if (!uri.startsWith('file:') || pathToFileURL(fsPath).href !== uri) throw new Error('无法读取导图文档')
      return readFileSync(fsPath, 'utf8')
    }
    const initial = read()
    let savedText = initial
    let cleanBaseline = !doc?.isDirty
    let map = mermaid ? undefined : decode(initial, fsPath)
    let savedMap = map?.wrapper
    // Keep the URI stable across filters. A filter can hide an open file, so
    // preserve its last display name rather than exposing its UUID locator.
    const storedName = path.basename(fsPath)
    const inVault = doc?.uri.scheme === 'unimap-vault'
    const ext = path.extname(storedName)
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\..+)?$/i
    let fileName = storedName
    if (inVault && uuid.test(storedName)) {
      const name = map?.wrapper.document.name?.trim()
      const label = name && !uuid.test(name) && !/[\x00-\x1f/\\]/.test(name)
        ? name : mermaid ? '流程图' : '思维导图'
      fileName = label.endsWith(ext) ? label : label + ext
    }
    const sidebarName = () => {
      if (inVault) {
        fileName = this.#services.logicalName(doc.uri) || fileName
        if (panel.title !== fileName) panel.title = fileName
      }
      return fileName
    }
    sidebarName()
    const html = mermaid
      ? renderMermaidEditorHtml({
          title: fileName, fileName, initialText: initial, cspSource: files.cspSource,
          mermaidScriptSrc: files.toUri('mermaid.min.js'), nonce: randomBytes(16).toString('hex'),
        })
      : buildWebviewHtml({ ...files, source: files.source('index.html') })
    const editor: MapSession = { id: randomUUID(), uri, sidebarName, panel, ready: false, pending: [], editing: false }
    const subscriptions: VscodeDisposable[] = []
    let closed = false
    const cleanup = this.#bind(subscriptions, () => {
      closed = true
      this.#maps.delete(editor)
      this.#titles.delete(sidebarName)
      if (this.#active === editor) {
        this.#active = undefined
        this.#syncFocus()
      }
    })
    subscriptions.push(panel.onDidDispose(cleanup))
    const focus = () => {
      if (panel.active !== false) {
        if (this.#active && this.#active !== editor) {
          this.#active.pending.length = 0
        }
        this.#active = mermaid ? undefined : editor
      } else {
        editor.pending.length = 0
        if (this.#active === editor) this.#active = undefined
      }
      this.#syncFocus()
    }
    if (!mermaid) this.#maps.add(editor)
    if (inVault) this.#titles.add(sidebarName)
    if (panel.onDidChangeViewState) subscriptions.push(panel.onDidChangeViewState(focus))
    focus()

    let chain = Promise.resolve()
    let externalRevision = 0
    let lastSeq = 0
    const sync = createWebviewEditSync()
    const send = async (message: unknown) => {
      if (!closed) await webview.postMessage?.(message)
    }
    if (doc?.getText && code) subscriptions.push(code.workspace.onDidChangeTextDocument(event => {
      if (closed || event.document !== doc || !event.contentChanges.length) return
      const text = doc.getText()
      if (!shouldPushTextToWebview(sync, text)) return
      externalRevision++
      if (mermaid) return send({ __mmdEditor: true, type: 'setText', text })
      try {
        map = decode(text, fsPath)
        savedMap = map.wrapper
        savedText = text
        cleanBaseline = !doc.isDirty
        return send({ __onelookCommand: true, action: 'external-reload', payload: { file: fsPath } })
      } catch (err) {
        map = undefined
        void this.#services.notify(errorMessage(err))
      }
    }))
    const replace = async (text: string, revision: number, save: boolean) => {
      if (closed || !doc?.getText || !code || doc.isClosed) throw new Error('文档已关闭或只读')
      if (revision !== externalRevision) throw new Error('文档已在其他位置更改')
      const previous = doc.getText()
      if (text !== previous) {
        const edit = new code.WorkspaceEdit()
        edit.replace(doc.uri, new code.Range(doc.positionAt(0), doc.positionAt(previous.length)), text)
        noteWebviewEdit(sync, text)
        if (!await code.workspace.applyEdit(edit)) {
          sync.knownWebviewTexts.delete(text)
          throw new Error('无法应用编辑，已保留画布内容')
        }
      }
      if (save && (closed || revision !== externalRevision || !await doc.save())) {
        throw new Error('文档保存失败，已保留编辑内容')
      }
    }
    const applyMap = async (input: unknown, revision: number, save: boolean) => {
      if (!map || !isAnyDocument(input) || input.id !== map.wrapper.document.id) throw new Error('导图文档不匹配')
      // The webview timestamps the saved snapshot, not the live tree. Its
      // final draft can therefore carry the pre-save timestamp. Applying it
      // and then restoring savedText leaves a clean VS Code tab dirty.
      if (!save && savedMap && !doc?.isDirty && revision === externalRevision &&
          read() === savedText && isDeepStrictEqual(
            { ...input, updatedAt: savedMap.document.updatedAt }, savedMap.document,
          )) return
      const next = map
      await replace(next.encode(input), revision, save)
      next.wrapper = { ...next.wrapper, document: input }
      if (save) {
        savedMap = next.wrapper
        savedText = read()
        cleanBaseline = true
      }
    }
    const rpc = async (op: string, args: Record<string, unknown>, revision: number) => {
      if (mermaid && op === 'init') return { mode: 'mermaid', text: read() }
      if (!map) throw new Error('导图不可用')
      switch (op) {
        case 'config': return { ok: true, vol: 'VS Code' }
        case 'init': {
          const typeCatalog = await this.#services.catalog()
          editor.ready = true
          return { mode: 'editor', file: fsPath, inVault: uri.startsWith('unimap-vault:'), document: map.wrapper, typeCatalog }
        }
        case 'list': return [fsPath]
        case 'read':
        case 'write': {
          if (args.file !== fsPath) throw new Error('只能访问当前编辑器的文档')
          if (op === 'read') return map.wrapper
          await applyMap((args.content as UmFile)?.document, revision, true)
          return
        }
        case 'unidit.types.list': return { types: await this.#services.catalog() }
        case 'shared.list':
          if (!inVault || doc.isClosed || doc.uri.toString() !== uri || !isMindMapDocument(map.wrapper.document) ||
              Object.keys(args).length) throw new Error('只能在当前资料库导图中读取公共实例')
          if (map.kity) throw new Error(kitySharingError)
          return this.#services.sharedList(doc.uri)
        case 'algorithm.query':
        case 'datasetList':
        case 'datasetRead':
        case 'openDataset': return this.#services.dataset(op, args)
        default: throw new Error('此操作在当前文档中不可用')
      }
    }
    subscriptions.push(webview.onDidReceiveMessage(raw => {
      if (closed || !raw || typeof raw !== 'object') return
      const msg = raw as Record<string, unknown>
      const revision = externalRevision
      const handle = async () => {
        if (closed) return
        if (msg.__onelookRpc === true && typeof msg.id === 'number') {
          const reply = { __onelookRpc: true, id: msg.id }
          try {
            const result = await rpc(String(msg.op), (msg.args ?? {}) as Record<string, unknown>, revision)
            await send({ ...reply, ok: true, result })
          } catch (err) {
            await send({ ...reply, ok: false, error: errorMessage(err) })
          }
        } else if (mermaid && msg.__mmdEditor === true) {
          if (msg.type === 'ready') return send({ __mmdEditor: true, type: 'setText', text: read() })
          if (msg.type === 'exportSvg' && typeof msg.svg === 'string' && code) {
            const target = await code.window.showSaveDialog({ filters: { SVG: ['svg'] } })
            if (target && !closed) await code.workspace.fs.writeFile(target, Buffer.from(msg.svg))
            return
          }
          if (!['save', 'edit', 'openAsPlainText'].includes(String(msg.type)) || typeof msg.text !== 'string') return
          if (typeof msg.seq === 'number') {
            if (msg.seq < lastSeq || (msg.seq === lastSeq && msg.type === 'edit')) return
            lastSeq = msg.seq
          }
          await replace(msg.text, revision, msg.type === 'save')
          if (msg.type === 'openAsPlainText') await this.#services.openPlain(uri)
        } else if (!mermaid && msg.__onelookDraft === true) {
          if (msg.document) await applyMap(msg.document, revision, false)
          else if (msg.document === null && map && savedMap) {
            const reverting = read() !== savedText
            await replace(savedText, revision, false)
            map.wrapper = savedMap
            // VS Code tracks edit versions. Switching back before autosave
            // restores the bytes but does not by itself clear the dirty tab.
            // Never save a recovered buffer, a concurrent edit, or a disk change.
            if (reverting && cleanBaseline && code && doc?.isDirty && !doc.isClosed &&
                revision === externalRevision && doc.getText() === savedText) {
              const version = doc.version
              const stored = await code.workspace.fs.readFile(doc.uri)
              if (!closed && !doc.isClosed && doc.version === version && doc.isDirty &&
                  revision === externalRevision && Buffer.from(stored).toString('utf8') === savedText) {
                await replace(savedText, revision, true)
              }
            }
          }
        } else if (!mermaid && msg.__onelookState === true) {
          editor.state = msg.state
          if (this.#active === editor) {
            this.#updateSidebar()
            if (editor.ready) for (const msg of editor.pending.splice(0)) await send(msg)
          } else editor.pending.length = 0
        } else if (!mermaid && msg.type === 'edit-session-changed') {
          editor.editing = !!msg.active
          if (this.#active === editor) this.#syncFocus()
        }
      }
      // A read-only catalog lookup cannot change the map. Never block autosave on its network round trip.
      const report = (err: unknown) => this.#services.notify(errorMessage(err))
      if (msg.__onelookRpc === true && typeof msg.id === 'number' &&
          (msg.op === 'algorithm.query' || msg.op === 'shared.list')) {
        return handle().catch(report)
      }
      chain = chain.then(handle).catch(report)
      return chain
    }))
    webview.html = html
    return { ok: true, viewType, uri }
  }

  dispose() {
    for (const cleanup of [...this.#cleanup]) cleanup()
  }
}
