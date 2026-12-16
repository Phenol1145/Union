import { describe, it, after } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'

/**
 * 打包激活冒烟测试：
 * 将 esbuild 产物 dist/extension.js 复制到无 node_modules 的临时目录，
 * 仅以 mock vscode 注入，验证 activate() 不抛 MODULE_NOT_FOUND，
 * 且 package.json `contributes.commands` 声明的全部命令均被真实注册。
 */

const projectRoot = path.resolve(__dirname, '..', '..')
const distExtension = path.join(projectRoot, 'dist', 'extension.js')

/** 极简 vscode API mock（CJS）：覆盖 activate() 路径触达的全部 API 面 */
const MOCK_VSCODE_SOURCE = [
    "'use strict'",
    'const registeredCommands = new Map()',
    'const registeredTreeViews = []',
    'const registeredWebviewViews = []',
    'const registeredCustomEditors = []',
    'const shownStatusBars = []',
    'class TreeItem {',
    '  constructor(label, collapsibleState) {',
    '    this.label = label',
    '    this.collapsibleState = collapsibleState',
    '    this.description = undefined',
    '    this.tooltip = undefined',
    '    this.iconPath = undefined',
    '    this.contextValue = undefined',
    '    this.command = undefined',
    '  }',
    '}',
    'class ThemeIcon { constructor(id) { this.id = id } }',
    'ThemeIcon.File = new ThemeIcon("file")',
    'ThemeIcon.Folder = new ThemeIcon("folder")',
    'class ThemeColor { constructor(id) { this.id = id } }',
    'class EventEmitter {',
    '  constructor() { this.listeners = new Set() }',
    '  get event() {',
    '    const self = this',
    '    return (listener) => { self.listeners.add(listener); return { dispose: () => self.listeners.delete(listener) } }',
    '  }',
    '  fire(data) { for (const l of Array.from(this.listeners)) l(data) }',
    '  dispose() { this.listeners.clear() }',
    '}',
    'class Disposable { constructor(onDispose) { this.onDispose = onDispose } dispose() { if (typeof this.onDispose === "function") this.onDispose() } }',
    'class Position { constructor(line, character) { this.line = line; this.character = character } }',
    'class Range { constructor(a, b, c, d) { this.start = (c === undefined) ? a : new Position(a, b); this.end = (c === undefined) ? b : new Position(c, d) } }',
    'class WorkspaceEdit {',
    '  constructor() { this.edits = [] }',
    '  replace(uri, range, newText) { this.edits.push({ uri, range, newText }) }',
    '  insert(uri, position, newText) { this.edits.push({ uri, position, newText }) }',
    '  delete(uri, range) { this.edits.push({ uri, range }) }',
    '}',
    'class Uri {',
    '  constructor(scheme, fsPath) { this.scheme = scheme; this.fsPath = fsPath; this.path = fsPath; this.query = ""; this.fragment = "" }',
    '  toString() { return this.scheme + "://" + this.fsPath }',
    '  static file(p) { return new Uri("file", p) }',
    '  static joinPath(base) { const segs = Array.prototype.slice.call(arguments, 1).map(String); return new Uri(base.scheme, require("path").join.apply(null, [base.fsPath].concat(segs))) }',
    '}',
    'const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 }',
    'const StatusBarAlignment = { Left: 1, Right: 2 }',
    'const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 }',
    'const commands = {',
    '  registerCommand: (id, cb) => { registeredCommands.set(id, cb); return { dispose: () => registeredCommands.delete(id) } },',
    '  executeCommand: async () => undefined,',
    '  getCommands: async () => Array.from(registeredCommands.keys()),',
    '}',
    'const window = {',
    '  activeTextEditor: undefined,',
    '  registerTreeDataProvider: (viewId) => { registeredTreeViews.push(viewId); return { dispose: () => {} } },',
    '  registerWebviewViewProvider: (viewId) => { registeredWebviewViews.push(viewId); return { dispose: () => {} } },',
    '  registerCustomEditorProvider: (viewType) => { registeredCustomEditors.push(viewType); return { dispose: () => {} } },',
    '  createStatusBarItem: (alignment, priority) => ({',
    '    alignment, priority, text: "", tooltip: undefined, command: undefined,',
    '    show() { shownStatusBars.push(this) }, hide() {}, dispose() {}',
    '  }),',
    '  setStatusBarMessage: () => ({ dispose: () => {} }),',
    '  showInputBox: async () => undefined,',
    '  showQuickPick: async () => undefined,',
    '  showInformationMessage: async () => undefined,',
    '  showWarningMessage: async () => undefined,',
    '  showErrorMessage: async () => undefined,',
    '  showOpenDialog: async () => undefined,',
    '  showSaveDialog: async () => undefined,',
    '  showTextDocument: async () => undefined,',
    '  withProgress: async (opts, task) => task({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) }),',
    '  createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),',
    '}',
    'const workspace = {',
    '  workspaceFolders: [],',
    '  getConfiguration: () => ({',
    '    get: (key, defaultValue) => (defaultValue !== undefined ? defaultValue : undefined),',
    '    update: async () => undefined,',
    '    has: () => false,',
    '    inspect: () => undefined,',
    '  }),',
    '  createFileSystemWatcher: () => ({',
    '    onDidChange: () => ({ dispose: () => {} }),',
    '    onDidCreate: () => ({ dispose: () => {} }),',
    '    onDidDelete: () => ({ dispose: () => {} }),',
    '    dispose() {}',
    '  }),',
    '  onDidChangeConfiguration: () => ({ dispose: () => {} }),',
    '  onDidChangeTextDocument: () => ({ dispose: () => {} }),',
    '  onDidSaveTextDocument: () => ({ dispose: () => {} }),',
    '  openTextDocument: async () => { throw new Error("mock: openTextDocument unavailable") },',
    '  applyEdit: async () => true,',
    '  fs: {',
    '    readFile: async () => "",',
    '    writeFile: async () => undefined,',
    '    stat: async () => { throw new Error("mock: stat unavailable") },',
    '    createDirectory: async () => undefined,',
    '    delete: async () => undefined,',
    '    readDirectory: async () => [],',
    '  },',
    '}',
    'const env = { appName: "vscode-mock", language: "en", openExternal: async () => true }',
    'module.exports = {',
    '  version: "1.85.0-mock",',
    '  TreeItem, ThemeIcon, ThemeColor, EventEmitter, Disposable,',
    '  Position, Range, WorkspaceEdit, Uri,',
    '  TreeItemCollapsibleState, StatusBarAlignment, ConfigurationTarget,',
    '  CancellationToken: { None: { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) } },',
    '  ConfigurationTarget,',
    '  commands, window, workspace, env,',
    '  __hooks: { registeredCommands, registeredTreeViews, registeredWebviewViews, registeredCustomEditors, shownStatusBars },',
    '}'
].join('\n')

interface MockHooks {
    registeredCommands: Map<string, unknown>
    registeredTreeViews: string[]
    registeredWebviewViews: string[]
    registeredCustomEditors: string[]
    shownStatusBars: unknown[]
}

interface BundledExtension {
    activate: (context: unknown) => unknown
    deactivate?: () => void
}

describe('UniDoc 打包激活冒烟测试（bundle activation）', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-bundle-'))
    const bundledExtension = path.join(tempDir, 'extension.js')
    const mockVscodePath = path.join(tempDir, 'mockVscode.cjs')

    // 取原生 CJS module 对象（可变）以便挂钩 _resolveFilename；ESM namespace 是 getter-only 副本
    const nodeRequire = createRequire(__filename)
    const moduleApi = nodeRequire('node:module') as {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        _resolveFilename: (...args: any[]) => string
    }
    const originalResolveFilename = moduleApi._resolveFilename

    it('dist/extension.js 已由 esbuild 打包生成', () => {
        assert.ok(fs.existsSync(distExtension), '未找到 dist/extension.js——请先运行 npm run compile')
    })

    it('bundle 为自包含产物：不残留 require("@uni/*")', () => {
        const src = fs.readFileSync(distExtension, 'utf8')
        assert.ok(
            !/require\((['"])@uni\//.test(src),
            'dist/extension.js 仍残留 require("@uni/...")——@uni/gateway-client 未被内联打包'
        )
    })

    it('隔离加载 bundle 并 activate：package.json 声明的全部 14 个命令均真实注册', async () => {
        fs.copyFileSync(distExtension, bundledExtension)
        fs.writeFileSync(mockVscodePath, MOCK_VSCODE_SOURCE)
        // macOS 上 /var 为 /private/var 符号链接：与加载器 realpath 行为对齐，确保 require 缓存命中同一 mock 实例
        const mockVscodeRealPath = fs.realpathSync(mockVscodePath)

        // 解析钩子：仅放行 mock vscode；显式拒绝 @uni/*，证明 bundle 不依赖工作区 node_modules
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        moduleApi._resolveFilename = function patchedResolve(
            this: any,
            request: string,
            ...rest: any[]
        ) {
            if (request === 'vscode') return mockVscodeRealPath
            if (request === '@uni/gateway-client' || request.startsWith('@uni/')) {
                throw Object.assign(new Error("Cannot find module '" + request + "'"), {
                    code: 'MODULE_NOT_FOUND'
                })
            }
            return originalResolveFilename.apply(this, [request, ...rest])
        }

        const requireFromTemp = createRequire(path.join(tempDir, 'require-anchor.js'))

        let loaded: unknown
        try {
            loaded = requireFromTemp('./extension.js')
        } catch (err) {
            assert.fail('隔离加载 dist/extension.js 失败（应零 MODULE_NOT_FOUND）: ' + String(err))
        }

        const ext = loaded as BundledExtension
        assert.equal(typeof ext.activate, 'function', 'bundle 应导出 activate()')

        const mockContext = {
            subscriptions: [],
            extensionPath: projectRoot,
            extensionUri: undefined,
            globalState: { get: async () => undefined, update: async () => undefined, keys: () => [] },
            workspaceState: { get: async () => undefined, update: async () => undefined, keys: () => [] },
            asAbsolutePath: (p: string) => path.join(projectRoot, p),
            extensionMode: 3,
            storageUri: undefined,
            globalStorageUri: undefined,
            logUri: undefined,
            environmentVariableCollection: { replace: () => {}, append: () => {}, prepend: () => {}, clear: () => {}, dispose() {} }
        }

        // activate() 在 mock 环境中必须完整跑通（不抛 MODULE_NOT_FOUND / TypeError）
        await ext.activate(mockContext)

        const mock = requireFromTemp('./mockVscode.cjs') as { __hooks: MockHooks }
        const hooks = mock.__hooks

        const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
            displayName: string
            version: string
            contributes: {
                commands: { command: string; title: string }[]
                viewsContainers: { activitybar: { title: string }[] }
                customEditors: { viewType: string; displayName: string }[]
            }
        }
        const declaredCommands = pkg.contributes.commands.map((c) => c.command)
        assert.equal(declaredCommands.length, 17, 'package.json 应声明 17 个命令')
        assert.equal(new Set(declaredCommands).size, 17, 'package.json 命令不得重复声明')

        const missing = declaredCommands.filter((id) => !hooks.registeredCommands.has(id))
        assert.deepEqual(
            missing,
            [],
            'activate() 未注册 package.json 声明的如下命令: ' + missing.join(', ')
        )

        // 关键命令点名抽查（Wave 6 修复回归 + v0.3.0 面板导航命令）
        for (const critical of [
            'unidoc.newWord',
            'unidoc.newSheet',
            'unidoc.newPresentation',
            'unidoc.newDocument',
            'unidoc.refreshOfficeWorkspace',
            'unidoc.openOfficeFile',
            'unidoc.convertWithLibreOffice',
            'unidoc.checkOfficeBackend',
            'unidoc.insertLiveBlock',
            'unidoc.openInLibreOffice',
            'unidoc.openBottomThumbnails',
            'unidoc.prevThumbnail',
            'unidoc.nextThumbnail'
        ]) {
            assert.ok(hooks.registeredCommands.has(critical), '关键命令未注册: ' + critical)
        }

        // 侧边栏名称规范化（用户反馈）：displayName 与 activitybar 标题均为 UniOffice，无 "/ Unidoc" 后缀
        assert.equal(pkg.version, '0.4.0', '版本应升至 0.4.0')
        assert.equal(pkg.displayName, 'UniOffice', 'displayName 应为 UniOffice')
        const activityBar = pkg.contributes.viewsContainers.activitybar[0]
        assert.equal(activityBar.title, 'UniOffice')
        assert.ok(!activityBar.title.includes('/'), '侧边栏标题不得残留后缀分隔符')

        // 命令标题统一 UniOffice 前缀；LibreOffice 桌面端命令在册
        for (const cmd of pkg.contributes.commands) {
            assert.ok(cmd.title.startsWith('UniOffice:'), `命令标题应为 UniOffice 前缀: ${cmd.command} -> ${cmd.title}`)
        }
        const openInLo = pkg.contributes.commands.find((c) => c.command === 'unidoc.openInLibreOffice')
        assert.equal(openInLo?.title, 'UniOffice: 在 LibreOffice 桌面端打开编辑')
        const docEditorMeta = pkg.contributes.customEditors.find((e) => e.viewType === 'unidoc.editor')
        assert.equal(docEditorMeta?.displayName, 'UniDoc 结构化长文文档')
        const officeViewerMeta = pkg.contributes.customEditors.find((e) => e.viewType === 'unidoc.officeViewer')
        assert.ok(officeViewerMeta?.displayName.startsWith('UniOffice'), 'officeViewer 显示名应为 UniOffice 前缀')

        // 自定义编辑器、树视图与 Webview 视图同样完成注册
        for (const viewType of ['unidoc.editor', 'unidoc.officeViewer']) {
            assert.ok(hooks.registeredCustomEditors.includes(viewType), '自定义编辑器未注册: ' + viewType)
        }
        for (const viewId of ['unidoc.outline', 'unidoc.resources', 'unidoc.officeWorkspace']) {
            assert.ok(hooks.registeredTreeViews.includes(viewId), '树视图未注册: ' + viewId)
        }
        for (const webviewViewId of ['unidoc.toolbar', 'unidoc.bottomThumbnails']) {
            assert.ok(hooks.registeredWebviewViews.includes(webviewViewId), 'Webview 视图未注册: ' + webviewViewId)
        }
        assert.equal(hooks.shownStatusBars.length, 1, '状态栏微标应创建并显示')

        // 等待 activate 触发的异步后端探活落地一轮，再正常停机（不应抛错）
        await new Promise((resolve) => setTimeout(resolve, 50))
        if (typeof ext.deactivate === 'function') {
            ext.deactivate()
        }
    })

    after(() => {
        moduleApi._resolveFilename = originalResolveFilename
        fs.rmSync(tempDir, { recursive: true, force: true })
    })
})
