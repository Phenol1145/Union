import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as vm from 'vm'
import { renderMermaidEditorHtml, MERMAID_EDITOR_DEFAULT_TEMPLATES } from '../src/mermaidHtml'
import { mermaidMindmapCapability } from '../src/mermaidKind'

/**
 * Wave 1 宿主层治本重构回归测试（vscode-unimap）：
 * 1. mermaidHtml.ts：带 YAML frontmatter 的 .um/.mmd 正确识别 mindmap、启用迅捷编辑模式、剥离尾注渲染、IME 组合态可见性
 * 2. unimap.editorActive 在面板失焦与切回纯文本标签时立即置 false（同时清零 unimap.textInputActive）
 * 3. 收到 { type: 'edit-session-changed', active: true/false } 仅在面板 active 时更新 unimap.textInputActive
 * 4. openInCanvas / openAsMap / openAsText / resolveEditor 切换绝不丢未保存编辑
 * 5. 同 CLIENT_ID 宿主内双向变更同步（画布写 → vaultFs 刷新；文本写 → 隐藏画布 external-reload）
 * 6. 废弃 singleEditorPanel 偷换：两个不同文件各自忠实绑定独立面板与 URI
 * 7. package.json：8 个裸字母快捷键严格条件、customEditors 无双 default 冲突、版本 0.5.6
 */

// ---------- Mock VSCode + Gateway 基础设施 ----------

const state = vi.hoisted(() => ({
    files: new Map<string, string>(),
    commands: new Map<string, (...args: any[]) => any>(),
    customEditors: new Map<string, any>(),
    sidebars: new Map<string, any>(),
    fsProviders: new Map<string, any>(),
    executed: [] as Array<{ command: string; args: any[] }>,
    contexts: new Map<string, unknown>(),
    activeTextEditor: undefined as any,
    textDocuments: [] as any[],
    activeTab: undefined as any,
    tabChangeListeners: new Set<() => void>(),
    tabGroupChangeListeners: new Set<() => void>(),
    activeTextEditorListeners: new Set<(editor: any) => void>(),
    saveTextDocListeners: new Set<(doc: any) => void>(),
    changeTextDocListeners: new Set<(ev: any) => void>(),
}))

vi.mock('../src/gateway', () => {
    const eventListeners = new Set<(ev: any) => void>()
    const mockClient = {
        currentServerUrl: 'http://127.0.0.1:47290',
        ping: vi.fn(async () => ({ ok: true })),
        onEvent: vi.fn((cb: (ev: any) => void) => {
            eventListeners.add(cb)
            return () => eventListeners.delete(cb)
        }),
        dispose: vi.fn(),
        unidit: {
            listShelf: vi.fn(async () => []),
            stageShelf: vi.fn(async (input: any) => ({ item: { id: 'shelf_mock_1', ...input }, created: true })),
            pinShelf: vi.fn(async (input: any) => ({ item: { id: input.id, tier: input.pinned === false ? 'current' : 'pinned' } })),
            removeShelf: vi.fn(async (input: any) => ({ removed: true, id: input.id })),
            clearShelf: vi.fn(async (input: any) => ({ removedCount: 1, tier: input?.tier ?? 'current' })),
        },
        vault: {
            info: vi.fn(async () => ({ name: 'TestVault', root: '/tmp/test-vault', mapCount: state.files.size })),
            list: vi.fn(async () => Array.from(state.files.keys())),
            listEntries: vi.fn(async () => Array.from(state.files.keys()).map(p => ({
                kind: 'map',
                name: path.basename(p),
                path: p,
                mtimeMs: Date.now(),
            }))),
            read: vi.fn(async ({ file }: { file: string }) => {
                const raw = state.files.get(file)
                if (raw === undefined) throw new Error(`Map not found: ${file}`)
                const { parseUmFile } = await import('@uni/unimap-engine/codec')
                return parseUmFile(raw, file)
            }),
            write: vi.fn(async ({ file, document }: { file: string; document: any }) => {
                const { serializePureMermaidMindmap, serializeUmFile } = await import('@uni/unimap-engine/codec')
                const text = /\.(mmd|mermaid)$/i.test(file)
                    ? serializePureMermaidMindmap(document)
                    : serializeUmFile(document.document ?? document)
                state.files.set(file, text)
                return { file, hash: 'mock-hash' }
            }),
            readText: vi.fn(async ({ file }: { file: string }) => {
                const raw = state.files.get(file)
                if (raw === undefined) throw new Error(`File not found: ${file}`)
                return { file, text: raw }
            }),
            writeText: vi.fn(async ({ file, text }: { file: string; text: string }) => {
                state.files.set(file, text)
                return { file, hash: 'mock-hash' }
            }),
            delete: vi.fn(async ({ file }: { file: string }) => {
                state.files.delete(file)
                return { file, deleted: true }
            }),
        },
    }
    return {
        CLIENT_ID: 'vscode-unimap-test',
        gatewayClient: () => mockClient,
        onGatewayEvent: vi.fn(() => ({ dispose: vi.fn() })),
        pingServer: vi.fn(async () => ({
            serverUrl: 'http://127.0.0.1:47290',
            vaultName: 'TestVault',
            vaultRoot: '/tmp/test-vault',
            mapCount: state.files.size,
        })),
        resetGatewayClient: vi.fn(() => mockClient),
        serverUrlFromConfig: () => 'auto',
        __emitMockGatewayEvent: (ev: any) => {
            for (const cb of eventListeners) cb(ev)
        },
        __mockClient: mockClient,
    }
})

vi.mock('vscode', () => {
    class FakeEventEmitter<T = void> {
        private handlers = new Set<(e: T) => void>()
        event = (cb: (e: T) => void) => {
            this.handlers.add(cb)
            return { dispose: () => this.handlers.delete(cb) }
        }
        fire(e: T) {
            for (const h of this.handlers) h(e)
        }
        dispose() {
            this.handlers.clear()
        }
    }
    class Position {
        constructor(public line: number, public character: number) {}
        translate(dl: number, dc: number) {
            return new Position(this.line + dl, this.character + dc)
        }
    }
    class Range {
        constructor(public start: any, public end: any) {}
    }
    class WorkspaceEdit {
        edits: Array<{ uri: any; range: any; text: string }> = []
        replace(uri: any, range: any, text: string) {
            this.edits.push({ uri, range, text })
        }
    }
    class ThemeColor {
        constructor(public id: string) {}
    }
    class ThemeIcon {
        static Folder = new ThemeIcon('folder')
        constructor(public id: string, public color?: any) {}
    }
    class TreeItem {
        constructor(public label: string, public collapsibleState?: any) {}
    }
    class CompletionItem {
        constructor(public label: any, public kind?: any) {}
    }
    class SnippetString {
        constructor(public value: string) {}
    }
    class Uri {
        constructor(public scheme: string, public path: string, public fsPath: string, private readonly raw: string) {}
        toString() {
            return this.raw
        }
        static file(fsPath: string) {
            return new Uri('file', fsPath, fsPath, `file://${fsPath}`)
        }
        static parse(s: string) {
            if (s.startsWith('unimap-vault:')) {
                const p = s.slice('unimap-vault:'.length)
                return new Uri('unimap-vault', p, p, s)
            }
            if (s.startsWith('unimap-pointer:')) {
                const p = s.slice('unimap-pointer:'.length)
                return new Uri('unimap-pointer', p, p, s)
            }
            return new Uri('file', s, s, s)
        }
        static joinPath(base: any, ...rest: string[]) {
            const joined = [base.fsPath, ...rest].join('/')
            return new Uri(base.scheme ?? 'file', joined, joined, `${base.scheme ?? 'file'}://${joined}`)
        }
    }
    return {
        Uri,
        Position,
        Range,
        WorkspaceEdit,
        EventEmitter: FakeEventEmitter,
        ThemeColor,
        ThemeIcon,
        TreeItem,
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        CompletionItem,
        CompletionItemKind: { Function: 1, Reference: 2, Snippet: 3, Keyword: 4, EnumMember: 5 },
        SnippetString,
        ViewColumn: { Active: -1, One: 1, Beside: -2 },
        StatusBarAlignment: { Left: 1, Right: 2 },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
        FileType: { File: 1, Directory: 2 },
        FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
        FileSystemError: {
            FileNotFound: (uri: any) => new Error(`FileNotFound: ${uri?.toString?.() ?? uri}`),
        },
        Disposable: class {
            constructor(public cb: () => void) {}
            dispose() {
                this.cb()
            }
        },
        env: {},
        window: {
            activeColorTheme: { kind: 2 },
            get activeTextEditor() {
                return state.activeTextEditor
            },
            showInformationMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            showQuickPick: vi.fn(),
            showTextDocument: vi.fn(async (doc: any) => ({ document: doc })),
            showSaveDialog: vi.fn(),
            showOpenDialog: vi.fn(),
            createTreeView: vi.fn(() => ({ dispose: vi.fn(), description: '', selection: [] })),
            registerWebviewViewProvider: vi.fn((name: string, provider: any) => {
                state.sidebars.set(name, provider)
                return { dispose: vi.fn() }
            }),
            registerCustomEditorProvider: vi.fn((viewType: string, provider: any) => {
                state.customEditors.set(viewType, provider)
                return { dispose: vi.fn() }
            }),
            createWebviewPanel: vi.fn(),
            createStatusBarItem: vi.fn(() => ({ text: '', tooltip: '', show: vi.fn(), dispose: vi.fn() })),
            onDidChangeActiveTextEditor: vi.fn((cb: (e: any) => void) => {
                state.activeTextEditorListeners.add(cb)
                return { dispose: () => state.activeTextEditorListeners.delete(cb) }
            }),
            tabGroups: {
                all: [],
                get activeTabGroup() {
                    return state.activeTab ? { activeTab: state.activeTab } : { activeTab: undefined }
                },
                onDidChangeTabs: vi.fn((cb: () => void) => {
                    state.tabChangeListeners.add(cb)
                    return { dispose: () => state.tabChangeListeners.delete(cb) }
                }),
                onDidChangeTabGroups: vi.fn((cb: () => void) => {
                    state.tabGroupChangeListeners.add(cb)
                    return { dispose: () => state.tabGroupChangeListeners.delete(cb) }
                }),
            },
        },
        workspace: {
            get textDocuments() {
                return state.textDocuments
            },
            openTextDocument: vi.fn(async (uri: any) => ({ uri, fileName: uri?.fsPath ?? String(uri) })),
            getConfiguration: vi.fn(() => ({ get: () => undefined })),
            registerTextDocumentContentProvider: vi.fn(() => ({ dispose: vi.fn() })),
            registerFileSystemProvider: vi.fn((scheme: string, provider: any) => {
                state.fsProviders.set(scheme, provider)
                return { dispose: vi.fn() }
            }),
            onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
            onDidSaveTextDocument: vi.fn((cb: (doc: any) => void) => {
                state.saveTextDocListeners.add(cb)
                return { dispose: () => state.saveTextDocListeners.delete(cb) }
            }),
            onDidChangeTextDocument: vi.fn((cb: (ev: any) => void) => {
                state.changeTextDocListeners.add(cb)
                return { dispose: () => state.changeTextDocListeners.delete(cb) }
            }),
            applyEdit: vi.fn(async (edit: WorkspaceEdit) => {
                for (const item of edit.edits) {
                    const doc = state.textDocuments.find(d => d.uri.toString() === item.uri.toString())
                    if (doc) {
                        doc._text = item.text
                        doc.isDirty = true
                    }
                }
                return true
            }),
        },
        commands: {
            registerCommand: vi.fn((cmd: string, handler: any) => {
                state.commands.set(cmd, handler)
                return { dispose: vi.fn() }
            }),
            executeCommand: vi.fn(async (command: string, ...args: any[]) => {
                state.executed.push({ command, args })
                if (command === 'setContext') {
                    state.contexts.set(args[0], args[1])
                    return undefined
                }
                const handler = state.commands.get(command)
                if (handler) return await handler(...args)
                return undefined
            }),
        },
        languages: {
            registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() })),
            setTextDocumentLanguage: vi.fn(async () => undefined),
        },
    }
})

// ---------- 辅助构造器 ----------

function makePanel(initialActive = true) {
    const receiveHandlers = new Set<(msg: any) => any>()
    const viewStateHandlers = new Set<(ev: any) => any>()
    const disposeHandlers = new Set<() => any>()
    const panel: any = {
        title: '',
        active: initialActive,
        disposed: false,
        revealed: 0,
        messages: [] as any[],
        webview: {
            cspSource: 'https://test.csp',
            html: '',
            options: {},
            postMessage: vi.fn((msg: any) => {
                panel.messages.push(msg)
                return Promise.resolve(true)
            }),
            asWebviewUri: (uri: any) => ({ toString: () => `vscode-webview://test/${path.basename(uri.fsPath)}` }),
            onDidReceiveMessage: vi.fn((cb: (msg: any) => any) => {
                receiveHandlers.add(cb)
                return { dispose: () => receiveHandlers.delete(cb) }
            }),
        },
        onDidChangeViewState: vi.fn((cb: (ev: any) => any) => {
            viewStateHandlers.add(cb)
            return { dispose: () => viewStateHandlers.delete(cb) }
        }),
        onDidDispose: vi.fn((cb: () => any) => {
            disposeHandlers.add(cb)
            return { dispose: () => disposeHandlers.delete(cb) }
        }),
        reveal: vi.fn(() => {
            panel.revealed += 1
        }),
        dispose: vi.fn(() => {
            panel.disposed = true
            for (const h of disposeHandlers) h()
        }),
        async emitMessage(msg: any) {
            for (const h of receiveHandlers) {
                await h(msg)
            }
        },
        setActive(next: boolean) {
            panel.active = next
            for (const h of viewStateHandlers) h({ webviewPanel: panel })
        },
    }
    return panel
}

function makeDoc(relPath: string, text: string, options: { isDirty?: boolean; onSave?: () => Promise<boolean> | boolean } = {}) {
    const uriStr = `unimap-vault:/${relPath}`
    const doc: any = {
        uri: {
            scheme: 'unimap-vault',
            path: `/${relPath}`,
            fsPath: `/${relPath}`,
            toString: () => uriStr,
        },
        fileName: relPath,
        languageId: /\.(mmd|mermaid)$/i.test(relPath) ? 'mermaid' : 'unimap',
        _text: text,
        isDirty: options.isDirty ?? false,
        getText: () => doc._text,
        positionAt: (offset: number) => ({ line: 0, character: offset }),
        saveCalls: 0,
        save: vi.fn(async () => {
            doc.saveCalls += 1
            if (options.onSave) {
                const res = await options.onSave()
                if (res !== false) doc.isDirty = false
                return res
            }
            state.files.set(relPath, doc._text)
            doc.isDirty = false
            return true
        }),
    }
    state.textDocuments.push(doc)
    return doc
}

let tmpExtRoot = ''

beforeAll(() => {
    tmpExtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-host-wave1-'))
    const webviewDir = path.join(tmpExtRoot, 'media', 'webview')
    fs.mkdirSync(webviewDir, { recursive: true })
    fs.writeFileSync(path.join(webviewDir, 'index.html'), '<!DOCTYPE html><html><head></head><body></body></html>', 'utf8')
    fs.writeFileSync(path.join(webviewDir, 'sidebar.html'), '<!DOCTYPE html><html><head></head><body></body></html>', 'utf8')
})

afterAll(() => {
    if (tmpExtRoot) fs.rmSync(tmpExtRoot, { recursive: true, force: true })
})

async function loadExtension(storage?: string, scheme = 'file') {
    const ext = await import('../src/extension')
    const context: any = {
        globalStorageUri: storage ? { fsPath: storage, scheme } : undefined,
        extensionUri: { fsPath: tmpExtRoot, scheme: 'file' },
        subscriptions: [],
    }
    ext.activate(context)
    return ext
}

/** 在轻量 fake DOM + Node vm 中实际执行 renderMermaidEditorHtml 输出的内联脚本 */
function bootMermaidHtmlScript(initialText: string) {
    const html = renderMermaidEditorHtml({
        title: 'demo.um',
        fileName: 'demo.um',
        initialText,
        cspSource: 'https://test.csp',
        mermaidScriptSrc: 'https://test.csp/mermaid.min.js',
        nonce: 'test-nonce',
        templates: MERMAID_EDITOR_DEFAULT_TEMPLATES,
    })

    const initialJson = /<script type="application\/json" id="__mmdInitialText">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}'
    const templatesJson = /<script type="application\/json" id="__mmdTemplates">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '[]'
    const inlineScript = /<script nonce="test-nonce">([\s\S]*?)<\/script>/.exec(html)?.[1]
    if (!inlineScript) throw new Error('未能提取 mermaidHtml 内联脚本')

    const makeEl = (id: string) => {
        const classes = new Set<string>()
        const listeners = new Map<string, Array<(ev: any) => void>>()
        const el: any = {
            id,
            value: '',
            textContent: '',
            innerHTML: '',
            className: '',
            title: '',
            disabled: id === 'open-canvas' || id === 'export-svg',
            selectionStart: 0,
            selectionEnd: 0,
            scrollTop: 0,
            scrollLeft: 0,
            clientWidth: 800,
            clientHeight: 600,
            style: {},
            classList: {
                add: (c: string) => classes.add(c),
                remove: (c: string) => classes.delete(c),
                contains: (c: string) => classes.has(c),
            },
            addEventListener: (type: string, fn: (ev: any) => void) => {
                if (!listeners.has(type)) listeners.set(type, [])
                listeners.get(type)!.push(fn)
            },
            dispatch: (type: string, ev: any = {}) => {
                for (const fn of listeners.get(type) ?? []) fn(ev)
            },
            appendChild: vi.fn(),
            replaceChildren: vi.fn(),
            querySelector: vi.fn(() => null),
            getBoundingClientRect: () => ({ left: 0, width: 1000 }),
        }
        return el
    }

    const elements = new Map<string, any>()
    for (const id of [
        'editor', 'editor-wrap', 'gutter', 'highlighting', 'highlighting-code',
        'svg-host', 'preview-pane', 'error-pill', 'rendering-pill', 'syntax-status',
        'zoom-pct', 'theme-select', 'template-select', 'open-canvas', 'zoom-in',
        'zoom-out', 'zoom-reset', 'zoom-fit', 'divider', 'source-pane', 'body',
        'copy-source', 'export-svg', 'open-as-text',
    ]) {
        elements.set(id, makeEl(id))
    }
    elements.set('__mmdInitialText', { textContent: initialJson })
    elements.set('__mmdTemplates', { textContent: templatesJson })

    const parsedSources: string[] = []
    const renderedSources: string[] = []
    const posted: any[] = []

    const documentMock: any = {
        activeElement: null,
        getElementById: (id: string) => elements.get(id) ?? null,
        createDocumentFragment: () => ({ appendChild: vi.fn() }),
        createElement: () => ({
            textContent: '',
            innerHTML: '',
            content: { firstChild: null, childNodes: [] },
        }),
        querySelectorAll: () => [],
    }

    const windowMock: any = {
        addEventListener: vi.fn(),
        parent: null,
    }

    const sandbox: any = {
        window: windowMock,
        document: documentMock,
        navigator: {},
        setTimeout,
        clearTimeout,
        acquireVsCodeApi: () => ({ postMessage: (msg: any) => posted.push(msg) }),
        mermaid: {
            initialize: vi.fn(),
            parse: vi.fn(async (src: string) => {
                parsedSources.push(src)
                return true
            }),
            render: vi.fn(async (_id: string, src: string) => {
                renderedSources.push(src)
                return { svg: '<svg></svg>' }
            }),
        },
    }
    windowMock.window = windowMock

    vm.runInNewContext(inlineScript, sandbox)
    return { html, mmd: windowMock.__mmd, elements, parsedSources, renderedSources, posted }
}

// ---------- 测试套件 ----------

beforeEach(() => {
    vi.resetModules()
    state.files.clear()
    state.commands.clear()
    state.customEditors.clear()
    state.sidebars.clear()
    state.fsProviders.clear()
    state.executed.length = 0
    state.contexts.clear()
    state.activeTextEditor = undefined
    state.textDocuments.length = 0
    state.activeTab = undefined
    state.tabChangeListeners.clear()
    state.tabGroupChangeListeners.clear()
    state.activeTextEditorListeners.clear()
    state.saveTextDocListeners.clear()
    state.changeTextDocListeners.clear()
})

describe('1. mermaidHtml.ts：YAML frontmatter 识别、尾注清洗与中文 IME 组合态可见性', () => {
    it('带 YAML frontmatter 的 Mermaid 内容正确识别图型并在渲染前剥离 frontmatter 与 ::directive 尾注，不含跨切迅捷编辑按钮', async () => {
        const legacyUm = [
            '---',
            'app: Unimap',
            'version: 1.0.0',
            'id: doc-legacy',
            'name: 历史导图',
            'layout: mind',
            'theme: light',
            '---',
            '',
            'mindmap',
            '  root((历史导图))::id(r-1)::pos(0,0)',
            '    分支一::id(n-1)::style(background: #3b82f6; color: #fff)::collapsed',
            '      ["带(括号)与::冒号"]::id(n-2)::note(hello(world))',
            '    分支二:::highlight::id(n-3)',
            '',
        ].join('\n')

        expect(mermaidMindmapCapability(legacyUm)).toBe('mindmap')

        const { html, mmd, parsedSources } = bootMermaidHtmlScript(legacyUm)
        // 等待首帧异步 renderNow Promise 链完成
        await new Promise(resolve => setTimeout(resolve, 10))

        expect(mmd.detectDiagramKind(legacyUm)).toBe('mindmap')
        expect(mmd.detectDiagramKind('mindmap\n  root((纯导图))\n    子节点\n')).toBe('mindmap')
        expect(mmd.detectDiagramKind('unimap\n  root((别名))\n')).toBe('mindmap')
        expect(mmd.detectDiagramKind('---\napp: Unimap\n---\n\nflowchart TD\n  A --> B\n')).toBe('flowchart')
        expect(html).not.toContain('id="open-canvas"')

        const sanitized = mmd.sanitizeForMermaidRender(legacyUm)
        expect(sanitized.startsWith('mindmap\n')).toBe(true)
        expect(sanitized).not.toContain('---')
        expect(sanitized).not.toContain('::id(')
        expect(sanitized).not.toContain('::pos(')
        expect(sanitized).not.toContain('::style(')
        expect(sanitized).not.toContain('::collapsed')
        expect(sanitized).not.toContain('::note(')
        // 引号内的 :: 与官方 :::class 均完整保留
        expect(sanitized).toContain('["带(括号)与::冒号"]')
        expect(sanitized).toContain('分支二:::highlight')
        expect(parsedSources[0]).toBe(sanitized)

        // unimap 头在渲染前自动映射为标准 mindmap
        expect(mmd.sanitizeForMermaidRender('unimap\n  root((A))\n    B\n')).toBe('mindmap\n  root((A))\n    B')

        // 按钮文案清晰区分「原生纯文本」
        expect(html).toContain('原生纯文本')
    })

    it('中文 IME 组合输入：compositionstart/end 切换 .composing 类恢复文字可见，组合期间不拦截 Tab', () => {
        const { html, elements, mmd } = bootMermaidHtmlScript('mindmap\n  root((测试))\n')
        expect(html).toContain('#editor-wrap.composing #highlighting { visibility: hidden; }')
        expect(html).toContain('#editor-wrap.composing #editor { color: var(--fg); }')

        const editor = elements.get('editor')
        const wrap = elements.get('editor-wrap')
        expect(wrap.classList.contains('composing')).toBe(false)

        editor.dispatch('compositionstart')
        expect(mmd.state.isComposing).toBe(true)
        expect(wrap.classList.contains('composing')).toBe(true)

        // 组合态按 Tab 不被 intercept
        const preventDefault = vi.fn()
        editor.dispatch('keydown', { key: 'Tab', isComposing: true, preventDefault })
        expect(preventDefault).not.toHaveBeenCalled()

        editor.dispatch('compositionend')
        expect(mmd.state.isComposing).toBe(false)
        expect(wrap.classList.contains('composing')).toBe(false)
    })
})

describe('导图侧栏与编辑焦点', () => {
    async function openMap(file: string, active = true) {
        const raw = 'mindmap\n  root((Demo))\n    child\n'
        state.files.set(file, raw)
        const panel = makePanel(active)
        const doc = makeDoc(file, raw)
        await state.customEditors.get('unimap.editor').resolveCustomTextEditor(doc, panel)
        await panel.emitMessage({ __onelookState: true, state: { docId: 'demo', docName: 'Demo' } })
        return { panel, doc }
    }

    async function openToolbar() {
        const toolbar = makePanel()
        toolbar.onDidChangeVisibility = vi.fn()
        state.sidebars.get('unimap.toolbar').resolveWebviewView(toolbar)
        await toolbar.emitMessage({ __onelookSidebarAction: true, action: 'sidebar-ready' })
        return toolbar
    }

    function selectTab(input: unknown) {
        state.activeTab = { input }
        for (const cb of state.tabChangeListeners) cb()
    }

    it('切到普通标签时清空工具栏，原生命令不能删除后台导图的节点', async () => {
        await loadExtension()
        const { panel } = await openMap('A.um')
        const toolbar = await openToolbar()
        selectTab({ uri: { scheme: 'file', path: '/main.ts' } })
        await state.commands.get('unimap.deleteNode')!()
        expect(panel.messages.some((m: any) => m.action === 'delete-node')).toBe(false)
        expect(toolbar.messages.at(-1)).toMatchObject({ hostMode: 'none', state: null, active: null })
    })

    it('关闭当前导图后不把缓存栏的替换操作转交给另一后台标签', async () => {
        await loadExtension()
        const other = await openMap('other.um', false)
        const current = await openMap('current.um')
        const toolbar = await openToolbar()
        current.panel.dispose()
        await state.commands.get('unimap.shelf.replace')!(1)
        expect(other.panel.messages.some((m: any) => m.action === 'shelf-replace')).toBe(false)
        expect(toolbar.messages.at(-1)).toMatchObject({ active: null, state: null })
    })

    it('侧栏获焦时仍能操作当前导图，换到同名导图后旧按钮和旧画布的消息均不再转发', async () => {
        await loadExtension()
        const a = await openMap('project-a/demo.um')
        const toolbar = await openToolbar()
        selectTab({ viewType: 'unimap.editor', uri: a.doc.uri })
        a.panel.setActive(false)
        for (const cb of state.tabGroupChangeListeners) cb()
        expect(state.contexts.get('unimap.editorActive')).toBe(false)
        const first = toolbar.messages.at(-1)
        const remove = { __onelookSidebarAction: true, action: 'delete-node', targetId: first.targetId }
        await toolbar.emitMessage(remove)
        expect(a.panel.messages.at(-1)).toMatchObject({ action: 'delete-node' })

        const b = await openMap('project-b/demo.um')
        selectTab({ viewType: 'unimap.editor', uri: b.doc.uri })
        await toolbar.emitMessage(remove)
        await a.panel.emitMessage(remove)
        expect(b.panel.messages.some((m: any) => m.action === 'delete-node')).toBe(false)
        const second = toolbar.messages.at(-1)
        expect(second.active).toBe('project-b/demo.um')
        await toolbar.emitMessage({ ...remove, targetId: second.targetId })
        expect(b.panel.messages.at(-1)).toMatchObject({ action: 'delete-node' })
    })

    it('同一面板更换文档后丢弃原文档的缓存栏消息', async () => {
        await loadExtension()
        const { panel } = await openMap('A.um')
        const toolbar = await openToolbar()
        const old = toolbar.messages.at(-1)
        await panel.emitMessage({ __onelookState: true, state: { docId: 'other', docName: '第二篇' } })
        await toolbar.emitMessage({ __onelookSidebarAction: true, action: 'shelf-clear', targetId: old.targetId })
        expect(panel.messages.some((m: any) => m.action === 'shelf-clear')).toBe(false)
    })

    it('同一导图分栏显示时，应用当前分栏的选区和输入态', async () => {
        await loadExtension()
        const left = await openMap('shared.um', false)
        const right = await openMap('shared.um')
        await right.panel.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        selectTab({ viewType: 'unimap.editor', uri: right.doc.uri })
        expect(state.contexts.get('unimap.textInputActive')).toBe(true)
        await right.panel.emitMessage({ type: 'edit-session-changed', active: false, kind: 'node' })
        await state.commands.get('unimap.addChildNode')!()
        expect(right.panel.messages.at(-1)).toMatchObject({ action: 'add-child' })
        expect(left.panel.messages.some((m: any) => m.action === 'add-child')).toBe(false)
    })

    it('打开无关的 Vault 文本文件不会出现切换导图的操作', async () => {
        await loadExtension()
        const toolbar = await openToolbar()
        state.activeTextEditor = { document: { ...makeDoc('notes.txt', 'notes'), languageId: 'plaintext' } }
        for (const cb of state.activeTextEditorListeners) cb(state.activeTextEditor)
        expect(toolbar.messages.at(-1)).toMatchObject({ hostMode: 'none', active: null, targetId: null })
    })

    it('切入新画布时不继承上一画布的编辑态，切回时恢复各自最新状态', async () => {
        await loadExtension()
        const a = await openMap('A.um')
        await a.panel.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        const b = await openMap('B.um')
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)
        await a.panel.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)
        a.panel.setActive(false)
        b.panel.setActive(false)
        a.panel.setActive(true)
        expect(state.contexts.get('unimap.textInputActive')).toBe(true)
        a.panel.setActive(false)
        await a.panel.emitMessage({ type: 'edit-session-changed', active: false, kind: 'node' })
        a.panel.setActive(true)
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)
    })

    it('文本切换按钮只作用于展示的文件，Mermaid 进入双栏预览', async () => {
        await loadExtension()
        const toolbar = await openToolbar()
        const doc = makeDoc('diagram.mmd', 'flowchart LR\n  A --> B')
        state.activeTextEditor = { document: doc }
        for (const cb of state.activeTextEditorListeners) cb(state.activeTextEditor)
        const open = { __onelookSidebarAction: true, action: 'open-as-mermaid', targetId: toolbar.messages.at(-1).targetId }
        await toolbar.emitMessage(open)
        expect(state.executed.filter(c => c.command === 'vscode.openWith').map(c => c.args[1])).toEqual(['unimap.mermaidEditor'])
        state.activeTextEditor = { document: makeDoc('other.mmd', 'flowchart LR') }
        for (const cb of state.activeTextEditorListeners) cb(state.activeTextEditor)
        await toolbar.emitMessage(open)
        expect(state.executed.filter(c => c.command === 'vscode.openWith')).toHaveLength(1)
    })
})

describe('2. unimap.editorActive / unimap.textInputActive 焦点双向同步', () => {
    it('面板失焦与切回纯文本标签时立即置 false；edit-session-changed 仅在 active 面板更新 unimap.textInputActive', async () => {
        const umContent = '---\napp: Unimap\nid: doc-demo\nname: Demo\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((Demo))::id(r0)\n    分支::id(n1)\n'
        state.files.set('demo.um', umContent)
        await loadExtension()

        expect(state.contexts.get('unimap.editorActive')).toBe(false)
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)

        const provider = state.customEditors.get('unimap.editor')
        const panelA = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('demo.um', state.files.get('demo.um')!), panelA)

        expect(state.contexts.get('unimap.editorActive')).toBe(true)

        // active 面板发送 edit-session-changed -> 更新 unimap.textInputActive
        await panelA.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        expect(state.contexts.get('unimap.textInputActive')).toBe(true)

        await panelA.emitMessage({ type: 'edit-session-changed', active: false, kind: 'node' })
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)

        // 再次进入编辑态后，面板失焦 -> 两者同时立即清零！
        await panelA.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        expect(state.contexts.get('unimap.textInputActive')).toBe(true)

        panelA.setActive(false)
        expect(state.contexts.get('unimap.editorActive')).toBe(false)
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)

        // 非 active 面板发送 edit-session-changed -> 忽略，绝不污染上下文
        await panelA.emitMessage({ type: 'edit-session-changed', active: true, kind: 'node' })
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)

        // 重新聚焦后，切到原生纯文本标签（Tab 切换） -> 立即置 false
        panelA.setActive(true)
        expect(state.contexts.get('unimap.editorActive')).toBe(true)

        state.activeTab = {
            input: {
                uri: { scheme: 'file', path: '/tmp/notes.ts', fsPath: '/tmp/notes.ts', toString: () => 'file:///tmp/notes.ts' },
            },
        }
        for (const cb of state.tabChangeListeners) cb()
        expect(state.contexts.get('unimap.editorActive')).toBe(false)
        expect(state.contexts.get('unimap.textInputActive')).toBe(false)
    })
})

describe('3. 严格文件隔离与双通道真源同步：绝不丢未保存编辑，消除同 CLIENT_ID 盲区', () => {
    it('resolveEditor 严格拒绝 .mmd 并转交 unimap.mermaidEditor；unimap.openAsMap 拒绝 .mmd；unimap.openAsMermaidPreview 拒绝 .um', async () => {
        state.files.set('note.mmd', 'mindmap\n  root((旧))\n')
        await loadExtension()

        const umProvider = state.customEditors.get('unimap.editor')
        const mmdDoc = makeDoc('note.mmd', 'mindmap\n  root((旧))\n', { isDirty: false })
        const panel = makePanel(true)
        state.executed.length = 0
        await umProvider.resolveCustomTextEditor(mmdDoc, panel)
        expect(panel.disposed).toBe(true)
        expect(state.executed.some(c => c.command === 'vscode.openWith' && c.args[1] === 'unimap.mermaidEditor')).toBe(true)

        // unimap.openAsMap 拒绝 .mmd
        state.executed.length = 0
        state.activeTextEditor = { document: mmdDoc }
        await state.commands.get('unimap.openAsMap')!()
        expect(state.executed.some(c => c.command === 'vscode.openWith' && c.args[1] === 'unimap.editor')).toBe(false)

        // unimap.openAsMermaidPreview 拒绝 .um
        state.executed.length = 0
        const umDoc = makeDoc('note.um', '---\napp: Unimap\nid: d1\nname: N\n---\n\nmindmap\n  root((N))\n', { isDirty: false })
        state.activeTextEditor = { document: umDoc }
        await state.commands.get('unimap.openAsMermaidPreview')!()
        expect(state.executed.some(c => c.command === 'vscode.openWith' && c.args[1] === 'unimap.mermaidEditor')).toBe(false)
    })

    it('unimap.openAsMap：.um 原生纯文本脏缓冲先 save 再打开 unimap.editor', async () => {
        const edited = '---\napp: Unimap\nid: doc-plain\nname: 纯文本\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((纯文本未保存))::id(r1)\n    节点A::id(n1)\n'
        const doc = makeDoc('plain.um', edited, { isDirty: true })
        state.activeTextEditor = { document: doc }
        await loadExtension()

        await state.commands.get('unimap.openAsMap')!()

        expect(doc.save).toHaveBeenCalledTimes(1)
        expect(state.files.get('plain.um')).toBe(edited)
        const openCall = state.executed.find(c => c.command === 'vscode.openWith')
        expect(openCall?.args[1]).toBe('unimap.editor')
    })

    it('resolveEditor：若 .um document.isDirty 且内容非空，保留脏缓冲作为画布真源', async () => {
        // 磁盘上还是旧内容，但内存 TextDocument 有未保存脏缓冲
        state.files.set('dirty.um', '---\napp: Unimap\nid: doc-d\nname: 磁盘旧版\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((磁盘旧版))::id(r1)\n')
        await loadExtension()

        const dirtyText = '---\napp: Unimap\nid: doc-d\nname: 内存脏缓冲\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((内存脏缓冲))::id(r1)\n    新节点::id(n1)\n'
        const doc = makeDoc('dirty.um', dirtyText, {
            isDirty: true,
            // 即使 save 失败/未写入磁盘，画布也绝不能忽略脏缓冲
            onSave: async () => false,
        })
        const panel = makePanel(true)
        const provider = state.customEditors.get('unimap.editor')
        await provider.resolveCustomTextEditor(doc, panel)

        // 触发 webview RPC init 校验传给画布的文档内容
        await panel.emitMessage({ __onelookRpc: true, id: 1, op: 'init' })
        const initReply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === 1)
        expect(initReply?.ok).toBe(true)
        expect(initReply.result.unsaved).toBe(true)
        expect(initReply.result.document.document.root.text).toBe('内存脏缓冲')
        expect(initReply.result.document.document.root.children[0].text).toBe('新节点')
    })

    it('同 CLIENT_ID 宿主内双向通知：.um 画布 write → vaultFs 触发 Changed；vaultFs.writeFile → 隐藏画布收到 external-reload', async () => {
        state.files.set('sync.um', '---\napp: Unimap\nid: doc-sync\nname: 同步\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((同步))::id(r)\n')
        await loadExtension()

        const vaultFs = state.fsProviders.get('unimap-vault')
        const fsEvents: any[] = []
        vaultFs.onDidChangeFile((evs: any[]) => fsEvents.push(...evs))

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('sync.um', state.files.get('sync.um')!), panel)
        panel.messages.length = 0

        // 1) 画布经 RPC write 保存 -> 触发 vaultFs FileChangeType.Changed
        await panel.emitMessage({
            __onelookRpc: true,
            id: 7,
            op: 'write',
            args: {
                file: 'sync.um',
                content: {
                    version: '1.0.0',
                    app: 'Unimap',
                    created: 1,
                    modified: 2,
                    document: {
                        id: 'doc-sync',
                        name: '同步',
                        root: { id: 'r', text: '画布新标题', children: [] },
                        layout: 'mind',
                        theme: 'light',
                    },
                },
            },
        })
        await vi.waitFor(() => {
            expect(panel.messages.some((m: any) => m.__onelookRpc === true && m.id === 7 && m.ok === true)).toBe(true)
        })
        expect(fsEvents.some(e => e.uri.toString() === 'unimap-vault:/sync.um')).toBe(true)
        const writtenRaw = state.files.get('sync.um')!
        expect(writtenRaw).toContain('画布新标题')

        // 2) 文本通道经 vaultFs.writeFile 保存 -> 主动通知已打开画布 external-reload
        panel.messages.length = 0
        await vaultFs.writeFile(
            { scheme: 'unimap-vault', path: '/sync.um', toString: () => 'unimap-vault:/sync.um' },
            Buffer.from('---\napp: Unimap\nid: doc-sync\nname: 同步\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((文本最新))::id(r)\n', 'utf8'),
        )
        const reloadMsg = panel.messages.find((m: any) => m.__onelookCommand === true && m.action === 'external-reload')
        expect(reloadMsg).toBeDefined()
        expect(reloadMsg.payload.file).toBe('sync.um')

        // 3) 过了去重窗口后，经 workspace.onDidSaveTextDocument 保存同样主动通知画布 external-reload
        await new Promise(resolve => setTimeout(resolve, 90))
        panel.messages.length = 0
        for (const cb of state.saveTextDocListeners) {
            cb({
                uri: { scheme: 'unimap-vault', path: '/sync.um', fsPath: '/sync.um', toString: () => 'unimap-vault:/sync.um' },
            })
        }
        const reloadFromSaveEvent = panel.messages.find((m: any) => m.__onelookCommand === true && m.action === 'external-reload')
        expect(reloadFromSaveEvent).toBeDefined()
        expect(reloadFromSaveEvent.payload.file).toBe('sync.um')
    })

    it('其他客户端写入时，所有同路径画布立即进入画布内的版本检查，不按过期侧栏快照做决定', async () => {
        const raw = '---\napp: Unimap\nid: doc-split\n---\n\nmindmap\n  root((分栏))::id(r)\n'
        state.files.set('split.um', raw)
        await loadExtension()
        const panels = [makePanel(false), makePanel(true)]
        const provider = state.customEditors.get('unimap.editor')
        for (const panel of panels) {
            await provider.resolveCustomTextEditor(makeDoc('split.um', raw), panel)
            await panel.emitMessage({ __onelookState: true, state: { dirty: true } })
        }
        const gateway: any = await import('../src/gateway')
        for (const [callback] of gateway.onGatewayEvent.mock.calls) {
            callback({ type: 'rpc', ok: true, client: 'other-client', ns: 'vault', method: 'write', detail: { file: 'split.um' } })
        }
        for (const panel of panels) {
            expect(panel.messages.filter((m: any) => m.action === 'external-reload').map((m: any) => m.payload.file)).toEqual(['split.um'])
        }
    })

    it.each(['native', 'windows'])('导入外部格式只选择一次，转换后写入独立文件，同名原件与当前画布均不被替换 (%s)', async (style) => {
        const raw = 'mindmap\n  root((样例))'
        state.files.set('sample.um', raw)
        state.files.set('SAMPLE(1).um', '同名文件')
        await loadExtension()
        const vscode: any = await import('vscode')
        const panel = makePanel(true)
        await state.customEditors.get('unimap.editor').resolveCustomTextEditor(makeDoc('sample.um', raw), panel)
        await panel.emitMessage({ __onelookState: true, state: { dirty: true } })
        const file = path.join(tmpExtRoot, 'sample.opml')
        fs.writeFileSync(file, '<opml/>')
        const uriPath = style === 'windows' ? path.win32.join('D:\\临时 目录', 'sample.opml') : file
        vscode.window.showOpenDialog.mockResolvedValueOnce([{ path: uriPath, fsPath: file }])
        const task = state.commands.get('unimap.importMap')!()
        await vi.waitFor(() => expect(panel.messages.some((m: any) => m.action === 'convert-import')).toBe(true))
        const { payload } = panel.messages.find((m: any) => m.action === 'convert-import')
        expect(payload.name).toBe('sample.opml')
        expect(Buffer.from(payload.bytes).toString()).toBe('<opml/>')
        expect(payload.path).toBeUndefined()
        await panel.emitMessage({ __onelookConverted: true, requestId: payload.requestId, document: {
            id: 'new', name: 'sample', root: { id: 'n', text: '导入内容', children: [] },
            layout: 'mind', theme: 'light', type: 'mindmap', createdAt: 1, updatedAt: 1, version: '1.0.0',
        } })
        await task
        expect(state.files.get('sample.um')).toBe(raw)
        expect(state.files.get('sample(2).um')).toContain('导入内容')
        expect(state.files.get('SAMPLE(1).um')).toBe('同名文件')
        await panel.emitMessage({ __onelookRpc: true, id: 13, op: 'init' })
        expect(panel.messages.find((m: any) => m.id === 13).result.file).toBe('sample.um')
    })

    it('重命名前先保存相关画布，写入失败时不移动文件', async () => {
        const raw = 'mindmap\n  root((待保存))'
        state.files.set('before.um', raw)
        await loadExtension()
        const vscode: any = await import('vscode')
        const gateway: any = await import('../src/gateway')
        const rename = vi.fn(async () => ({ to: 'after.um' }))
        gateway.__mockClient.vault.rename = rename
        vscode.window.showInputBox = vi.fn(async () => 'after')
        const panel = makePanel(true)
        await state.customEditors.get('unimap.editor').resolveCustomTextEditor(makeDoc('before.um', raw), panel)
        panel.webview.postMessage.mockResolvedValueOnce(false)
        try {
            await state.commands.get('unimap.renameMap')!({path:'before.um'})
            expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ action: 'flush-save' }))
            expect(rename).not.toHaveBeenCalled()
        } finally {
            delete gateway.__mockClient.vault.rename
            delete vscode.window.showInputBox
        }
    })

    it('移动过程中出现新草稿，更新绑定但不关闭旧标签', async () => {
        const raw = 'mindmap\n  root((移动中))'
        state.files.set('before.um', raw)
        const ext = await loadExtension()
        const vscode: any = await import('vscode')
        const panel = makePanel(true)
        const doc = makeDoc('before.um', raw)
        await state.customEditors.get('unimap.editor').resolveCustomTextEditor(doc, panel)
        await panel.emitMessage({ __onelookState: true, state: { dirty: true } })
        const groups = vscode.window.tabGroups
        groups.all = [{ tabs: [{ input: { uri: doc.uri } }] }]
        groups.close = vi.fn(async () => true)
        try {
            await ext.handleMapRenamed('before.um', 'folder/before.um')
            expect(groups.close).not.toHaveBeenCalled()
            expect(panel.messages.find((m: any) => m.action === 'rename-file')?.payload.newPath).toBe('folder/before.um')
        } finally {
            groups.all = []
            delete groups.close
        }
    })

    it.each(['file', 'vscode-userdata'])('%s 关闭时保留本机恢复稿，保存旧版本不清除新内容，确认最新保存后删除', async scheme => {
        const storage = fs.mkdtempSync(path.join(tmpExtRoot,'profile-'))
        await loadExtension(storage, scheme)
        const original = '---\napp: Unimap\nid: same\n---\n\nmindmap\n  root((原稿))::id(r)\n'
        const open = async (file: string) => {
            if (!state.files.has(file)) state.files.set(file, original)
            const panel = makePanel()
            await state.customEditors.get('unimap.editor').resolveCustomTextEditor(makeDoc(file, state.files.get(file)!), panel)
            await panel.emitMessage({ __onelookRpc: true, id: 1, op: 'init' })
            return { panel, init: panel.messages.find((m: any) => m.id === 1).result }
        }
        const first = await open('alpha/test.um')
        const version = (text: string) => {
            const doc = structuredClone(first.init.document.document)
            doc.name = doc.root.text = text
            return doc
        }
        await first.panel.emitMessage({ __onelookDraft:true, document: version('第一次') })
        await first.panel.emitMessage({ __onelookDraft:true, document: version('第二次') })
        first.panel.dispose()
        expect(state.files.get('alpha/test.um')).toBe(original)
        expect((await open('beta/test.um')).init.recovery).toBeUndefined()
        const second = await open('alpha/test.um')
        expect(second.init.recovery?.root.text).toBe('第二次')
        const save = (panel: any, text: string) => panel.emitMessage({ __onelookRpc:true, id:2, op:'write',
            args:{file:'alpha/test.um',content:{...first.init.document,document:version(text)}} })
        await save(second.panel,'第一次')
        second.panel.dispose()
        const third = await open('alpha/test.um')
        expect(third.init.recovery?.root.text).toBe('第二次')
        await save(third.panel,'第二次')
        third.panel.dispose()
        expect((await open('alpha/test.um')).init.recovery).toBeUndefined()
        expect(fs.readdirSync(path.join(storage,'recovery-v1'))).toHaveLength(0)
    })

    it('文本保存失败与旧画布草稿并存，原生缓冲不能替换之前的恢复稿', async () => {
        const storage = fs.mkdtempSync(path.join(tmpExtRoot,'profile-'))
        const file = 'dual.um'
        const raw = 'mindmap\n  root((原文件))'
        state.files.set(file, raw)
        await loadExtension(storage)
        const open = async (dirty = false) => {
            const panel = makePanel()
            const doc = makeDoc(file, dirty ? 'mindmap\n  root((原生缓冲))' : raw,
                { isDirty: dirty, onSave: async () => false })
            await state.customEditors.get('unimap.editor').resolveCustomTextEditor(doc, panel)
            await panel.emitMessage({ __onelookRpc:true, id:1, op:'init' })
            return { panel, init: panel.messages.find((m: any) => m.id === 1).result }
        }
        const a = await open()
        const doc = a.init.document.document
        doc.root.text = '原画布草稿'
        await a.panel.emitMessage({ __onelookDraft:true, document:doc })
        a.panel.dispose()
        const b = await open(true)
        expect(b.init.unsaved).toBe(true)
        expect(b.init.recovery).toBeUndefined()
        await b.panel.emitMessage({ __onelookDraft:true, document:b.init.document.document })
        b.panel.dispose()
        expect((await open()).init.recovery.root.text).toBe('原画布草稿')
    })

    it('原画布不能在 Vault 换库后重载、另存副本或覆盖另一个同名文件', async () => {
        const storage = fs.mkdtempSync(path.join(tmpExtRoot,'profile-'))
        const file = 'protected.um'
        const raw = 'mindmap\n  root((原文件))'
        state.files.set(file, raw)
        await loadExtension(storage)
        const gateway: any = await import('../src/gateway')
        const panel = makePanel()
        await state.customEditors.get('unimap.editor').resolveCustomTextEditor(makeDoc(file,raw), panel)
        await panel.emitMessage({ __onelookRpc:true, id:1, op:'init' })
        const content = panel.messages.find((m: any) => m.id === 1).result.document
        const vault = gateway.__mockClient.vault
        const oldInfo = vault.info
        vault.info = async () => ({name:'Other',root:'/tmp/different-vault'})
        try {
            for (const [i,op] of ['read','write','writeCopy'].entries()) {
                await panel.emitMessage({ __onelookRpc:true, id:i+2, op, args:{ file, content } })
                expect(panel.messages.find((m: any) => m.id === i+2)?.error).toContain('Vault')
            }
            expect(state.files.get(file)).toEqual(raw)
        } finally { vault.info = oldInfo }
    })

    it('无法读取 .umt 时不允许把备用模板目录当成当前文件进行编辑', async () => {
        await loadExtension()
        const vscode: any = await import('vscode')
        const gateway: any = await import('../src/gateway')
        const create = vscode.window.createWebviewPanel
        create.mockClear()
        gateway.__mockClient.call = vi.fn(async () => { throw new Error('读取类型失败') })
        try {
            await state.commands.get('unimap.editNodeTypes')!()
            expect(create).not.toHaveBeenCalled()
            expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('读取类型失败'))
        } finally { delete gateway.__mockClient.call }
    })

    it('文本保存报错应保留原编辑器，不继续打开画布', async () => {
        state.activeTextEditor = { document: makeDoc('write.um', 'mindmap\n  root((未保存))', {
            isDirty: true, onSave: async () => { throw new Error('只读') },
        }) }
        await loadExtension()
        await state.commands.get('unimap.openAsMap')!()
        expect(state.executed.some(c => c.command === 'vscode.openWith')).toBe(false)
    })

    it('模板草稿尚未提交时禁止重载窗口，确认保存后恢复', async () => {
        await loadExtension()
        const vscode: any = await import('vscode')
        const gateway: any = await import('../src/gateway')
        const panel = makePanel(true)
        gateway.__mockClient.call = vi.fn(async () => ({
            config: { kind: 'unimap.types', version: 1, types: [] }, filePath: 'test.umt',
        }))
        vscode.window.createWebviewPanel.mockReturnValueOnce(panel)
        try {
            await state.commands.get('unimap.editNodeTypes')!()
            await panel.emitMessage({ type: 'dirty', value: true })
            await state.commands.get('unimap.saveAndReload')!()
            expect(state.executed.some(c => c.command === 'workbench.action.reloadWindow')).toBe(false)
            await panel.emitMessage({ type: 'dirty', value: false })
            await state.commands.get('unimap.saveAndReload')!()
            expect(state.executed.filter(c => c.command === 'workbench.action.reloadWindow')).toHaveLength(1)
        } finally {
            panel.dispose()
            delete gateway.__mockClient.call
        }
    })

    it('切到文本前只接受目标画布对应的保存回执，其他画布或普通洁净状态不能放行', async () => {
        await loadExtension()
        const provider = state.customEditors.get('unimap.editor')
        const panels = [makePanel(false), makePanel(true)]
        for (const [i, panel] of panels.entries()) {
            const file = 'guard-' + i + '.um'
            const raw = '---\napp: Unimap\nid: guard-' + i + '\n---\n\nmindmap\n  root((草稿))::id(r)\n'
            state.files.set(file, raw)
            await provider.resolveCustomTextEditor(makeDoc(file, raw), panel)
        }
        const [other, target] = panels
        const open = state.commands.get('unimap.openAsText')!()
        const id = target.messages.find((m: any) => m.action === 'flush-save')?.payload?.requestId
        await other.emitMessage({ __onelookFlush: true, requestId: id, ok: true })
        await target.emitMessage({ __onelookState: true, state: { dirty: false } })
        await target.emitMessage({ __onelookFlush: true, requestId: 'stale', ok: true })
        await target.emitMessage({ __onelookFlush: true, requestId: id, ok: false })
        await open
        expect(state.executed.some(c => c.command === 'vscode.openWith')).toBe(false)
        expect(id).toBeTruthy()
        const retry = state.commands.get('unimap.openAsPlainText')!()
        const requests = target.messages.filter((m: any) => m.action === 'flush-save')
        expect(requests[1].payload.requestId).not.toBe(id)
        await target.emitMessage({ __onelookFlush: true, requestId: requests[1].payload.requestId, ok: true })
        await retry
        expect(state.executed.filter(c => c.command === 'vscode.openWith')).toHaveLength(1)
    })

    it('重载必须等所有画布确认，发送失败、已关闭和超时都中止', async () => {
        await loadExtension()
        const provider = state.customEditors.get('unimap.editor')
        const panels = [makePanel(false), makePanel(true)]
        for (const [i, panel] of panels.entries()) {
            const file = 'reload-' + i + '.um'
            const raw = '---\napp: Unimap\nid: reload-' + i + '\n---\n\nmindmap\n  root((草稿))::id(r)\n'
            state.files.set(file, raw)
            await provider.resolveCustomTextEditor(makeDoc(file, raw), panel)
        }
        const reload = state.commands.get('unimap.saveAndReload')!
        const reloaded = () => state.executed.filter(c => c.command === 'workbench.action.reloadWindow')
        const ack = (p: any, ok: boolean) => p.emitMessage({ __onelookFlush: true, ok,
            requestId: p.messages.filter((m: any) => m.action === 'flush-save').at(-1)?.payload?.requestId })
        vi.useFakeTimers()
        try {
            const slow = reload()
            await ack(panels[0], true)
            await vi.advanceTimersByTimeAsync(1200)
            expect(reloaded()).toHaveLength(0)
            await ack(panels[1], false)
            await slow
            const missing = reload()
            await vi.advanceTimersByTimeAsync(60000)
            await missing
            expect(reloaded()).toHaveLength(0)
            panels[0].webview.postMessage.mockResolvedValueOnce(false)
            const unavailable = reload()
            await ack(panels[1], true)
            await unavailable
            const closed = reload()
            await ack(panels[0], true)
            panels[1].dispose()
            await closed
            expect(reloaded()).toHaveLength(0)
            const success = reload()
            await ack(panels[0], true)
            await success
            expect(reloaded()).toHaveLength(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('unimap.openAsText：切到原生纯文本视图前先向活跃 .um 画布发送 flush-save 并等待落盘完成，且打开 default 而非 mermaidEditor', async () => {
        state.files.set('flush.um', '---\napp: Unimap\nid: doc-flush\nname: 初始\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((初始))::id(r)\n')
        await loadExtension()

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('flush.um', state.files.get('flush.um')!), panel)
        panel.messages.length = 0
        state.executed.length = 0

        // 模拟画布收到 flush-save 后执行 RPC write 落盘
        const order: string[] = []
        const origPost = panel.webview.postMessage
        panel.webview.postMessage = vi.fn((msg: any) => {
            origPost(msg)
            if (msg?.__onelookCommand === true && msg.action === 'flush-save') {
                order.push('flush-save')
                setTimeout(() => {
                    order.push('write-start')
                    void panel.emitMessage({
                        __onelookRpc: true,
                        id: 99,
                        op: 'write',
                        args: {
                            file: 'flush.um',
                            content: {
                                version: '1.0.0',
                                app: 'Unimap',
                                created: 1,
                                modified: 2,
                                document: {
                                    id: 'doc-flush',
                                    name: '刷盘测试',
                                    root: { id: 'r', text: '刷盘后新内容', children: [] },
                                    layout: 'mind',
                                    theme: 'light',
                                },
                            },
                        },
                    }).then(() => panel.emitMessage({
                        __onelookFlush: true, requestId: msg.payload?.requestId, ok: true,
                    }))
                }, 15)
            }
            return Promise.resolve(true)
        })

        await state.commands.get('unimap.openAsText')!()

        expect(order).toEqual(['flush-save', 'write-start'])
        expect(state.files.get('flush.um')).toContain('刷盘后新内容')
        const openCall = state.executed.find(c => c.command === 'vscode.openWith')
        expect(openCall?.args[1]).toBe('default')
    })
})

describe('4. 废弃 singleEditorPanel 偷换：多文件各自忠实绑定独立面板与 URI', () => {
    it('同时打开 A.um 与 B.um：两个面板均存活且各自绑定对应文档，不触发 switch-doc 或误关闭', async () => {
        state.files.set('A.um', '---\napp: Unimap\nid: doc-a\nname: A\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((A))::id(ra)\n')
        state.files.set('B.um', '---\napp: Unimap\nid: doc-b\nname: B\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((B))::id(rb)\n    子项B::id(nb)\n')
        await loadExtension()

        const provider = state.customEditors.get('unimap.editor')
        const panelA = makePanel(true)
        const panelB = makePanel(true)

        await provider.resolveCustomTextEditor(makeDoc('A.um', state.files.get('A.um')!), panelA)
        await provider.resolveCustomTextEditor(makeDoc('B.um', state.files.get('B.um')!), panelB)

        expect(panelA.disposed).toBe(false)
        expect(panelB.disposed).toBe(false)
        expect(panelA.messages.find((m: any) => m.action === 'switch-doc')).toBeUndefined()

        // 验证两个面板各自 init 返回自身文档，绝不串味
        await panelA.emitMessage({ __onelookRpc: true, id: 10, op: 'init' })
        await panelB.emitMessage({ __onelookRpc: true, id: 11, op: 'init' })

        const replyA = panelA.messages.find((m: any) => m.__onelookRpc === true && m.id === 10)
        const replyB = panelB.messages.find((m: any) => m.__onelookRpc === true && m.id === 11)
        expect(replyA.result.file).toBe('A.um')
        expect(replyA.result.document.document.root.text).toBe('A')
        expect(replyB.result.file).toBe('B.um')
        expect(replyB.result.document.document.root.text).toBe('B')
    })
})

describe('5. package.json：版本号、快捷键严格防劫持、customEditors 严格分离与 editor/title 路由', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'))

    it('版本号已升至 2.0.0', () => {
        expect(pkg.version).toBe('2.0.0')
    })

    it('8 个裸字母/符号快捷键全部收紧 when 条件（绝不全局劫持纯文本输入）', () => {
        const expectedWhen =
            "activeCustomEditorId == 'unimap.editor' && unimap.editorActive && !editorTextFocus && !inputFocus && !unimap.textInputActive"
        const bareKeys = new Set(['b', 'p', 'shift+p', 'r', 'x', 'shift+x', '[', ']'])
        const matched = (pkg.contributes.keybindings as Array<{ key: string; when?: string }>).filter(k => bareKeys.has(k.key))
        expect(matched).toHaveLength(8)
        for (const kb of matched) {
            expect(kb.when).toBe(expectedWhen)
        }
    })

    it('customEditors 严格分离：unimap.editor 仅 *.um/*.olook，unimap.mermaidEditor 仅 *.mmd/*.mermaid，均为 default', () => {
        const editors = pkg.contributes.customEditors as Array<{
            viewType: string
            priority: string
            selector: Array<{ filenamePattern: string }>
        }>
        const umEditor = editors.find(e => e.viewType === 'unimap.editor')
        const mermaidEditor = editors.find(e => e.viewType === 'unimap.mermaidEditor')

        expect(umEditor?.priority).toBe('default')
        expect(umEditor?.selector.map(s => s.filenamePattern)).toEqual(['*.um', '*.olook'])

        expect(mermaidEditor?.priority).toBe('default')
        expect(mermaidEditor?.selector.map(s => s.filenamePattern)).toEqual(['*.mmd', '*.mermaid'])
    })

    it('editor/title 严格分离：.um/.olook 仅显示 openAsMap，.mmd/.mermaid 仅显示 openAsMermaidPreview', () => {
        const titleMenus = pkg.contributes.menus['editor/title'] as Array<{ command: string; when: string }>
        const openAsMap = titleMenus.find(m => m.command === 'unimap.openAsMap')
        const openPreview = titleMenus.find(m => m.command === 'unimap.openAsMermaidPreview')
        expect(openAsMap).toBeDefined()
        expect(openPreview).toBeDefined()

        expect(openAsMap!.when).toContain("resourceLangId == 'unimap'")
        expect(openAsMap!.when).toContain("resourceExtname == '.um'")
        expect(openAsMap!.when).toContain("resourceExtname == '.olook'")
        expect(openAsMap!.when).not.toContain('.mmd')
        expect(openAsMap!.when).not.toContain('.mermaid')

        expect(openPreview!.when).toContain("resourceLangId == 'mermaid'")
        expect(openPreview!.when).toContain("resourceExtname == '.mmd'")
        expect(openPreview!.when).toContain("resourceExtname == '.mermaid'")
        expect(openPreview!.when).not.toContain('.um')
        expect(openPreview!.when).not.toContain('.olook')
    })
})

describe('6. Track 2B：unimap.stageToActiveShelf、unidit.*Shelf RPC 与 WS unidit.shelf.updated 转发', () => {
    it('unimap.stageToActiveShelf 在无打开导图时提示信息，在有打开导图时转发 shelf-stage-external', async () => {
        const vscodeMod = await import('vscode')
        await loadExtension()

        // 1) 无打开导图：弹出提示
        await state.commands.get('unimap.stageToActiveShelf')!({ label: 'Attribute' })
        expect(vscodeMod.window.showInformationMessage).toHaveBeenCalledTimes(1)

        // 2) 打开导图后：转发 { type: 'action', action: 'shelf-stage-external', payload }
        state.files.set('shelf-test.um', '---\napp: Unimap\nid: doc-st\nname: ShelfTest\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((ShelfTest))::id(rs)\n')
        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('shelf-test.um', state.files.get('shelf-test.um')!), panel)
        panel.messages.length = 0

        const payload = { id: 'shelf_ext_1', label: 'Attribute', docId: 'doc-1', nodeId: 'node-1' }
        await state.commands.get('unimap.stageToActiveShelf')!(payload)

        const forwarded = panel.messages.find((m: any) => m.action === 'shelf-stage-external')
        expect(forwarded).toMatchObject({
            __onelookCommand: true,
            type: 'action',
            action: 'shelf-stage-external',
            payload,
        })
    })

    it('handleRpc 完整透传 unidit.listShelf / stageShelf / pinShelf / removeShelf / clearShelf 并转发 WS 事件', async () => {
        state.files.set('rpc-shelf.um', '---\napp: Unimap\nid: doc-rs\nname: RpcShelf\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((RpcShelf))::id(rr)\n')
        await loadExtension()

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('rpc-shelf.um', state.files.get('rpc-shelf.um')!), panel)
        panel.messages.length = 0

        await panel.emitMessage({ __onelookRpc: true, id: 101, op: 'unidit.stageShelf', args: { kind: 'unimap.node', label: 'Attribute' } })
        await panel.emitMessage({ __onelookRpc: true, id: 102, op: 'unidit.pinShelf', args: { id: 'shelf_mock_1', pinned: true } })
        await panel.emitMessage({ __onelookRpc: true, id: 103, op: 'unidit.listShelf', args: { tier: 'pinned' } })
        await panel.emitMessage({ __onelookRpc: true, id: 104, op: 'unidit.removeShelf', args: { id: 'shelf_mock_1' } })
        await panel.emitMessage({ __onelookRpc: true, id: 105, op: 'unidit.clearShelf', args: { tier: 'current' } })

        await vi.waitFor(() => {
            for (const id of [101, 102, 103, 104, 105]) {
                const reply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === id)
                expect(reply?.ok).toBe(true)
            }
        })

        // 验证 onGatewayEvent 订阅到的 unidit.shelf.updated 广播进已打开的 webview
        const gwMod: any = await import('../src/gateway')
        const onGatewayEventMock = gwMod.onGatewayEvent as ReturnType<typeof vi.fn>
        const shelfHandler = onGatewayEventMock.mock.calls
            .map((call: any[]) => call[0])
            .find((fn: any) => typeof fn === 'function')
        // Call all registered onGatewayEvent callbacks with unidit.shelf.updated
        panel.messages.length = 0
        for (const call of onGatewayEventMock.mock.calls) {
            call[0]({
                type: 'unidit.shelf.updated',
                payload: { action: 'pin', tier: 'pinned', itemId: 'shelf_mock_1' },
                ts: Date.now(),
            })
        }
        expect(shelfHandler).toBeDefined()
        const wsForwarded = panel.messages.find((m: any) => m.type === 'unidit-shelf-updated')
        expect(wsForwarded).toEqual({
            type: 'unidit-shelf-updated',
            payload: { action: 'pin', tier: 'pinned', itemId: 'shelf_mock_1' },
        })
    })
})

describe('7. Wave 1 增量类型化宿主桥接：unimap.assignNodeType / untypeNode 与 unidit.types.list RPC', () => {
    it('unimap.assignNodeType / unimap.untypeNode 转发命令至活跃导图 webview', async () => {
        state.files.set('typed-cmd.um', '---\napp: Unimap\nid: doc-tc\nname: TypedCmd\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((TypedCmd))::id(rt)\n')
        await loadExtension()

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('typed-cmd.um', state.files.get('typed-cmd.um')!), panel)
        panel.messages.length = 0

        await state.commands.get('unimap.assignNodeType')!()
        await state.commands.get('unimap.untypeNode')!()
        await state.commands.get('unimap.toggleEmptyEdgeTypes')!()

        expect(panel.messages.some((m: any) => m.__onelookCommand === true && m.action === 'assign-node-type')).toBe(true)
        expect(panel.messages.some((m: any) => m.__onelookCommand === true && m.action === 'untype-node')).toBe(true)
        expect(panel.messages.some((m: any) => m.__onelookCommand === true && m.action === 'toggle-empty-edge-types')).toBe(true)
    })

    it('unidit.types.list 与 init 在离线/无 RPC 时回退内置 4 模板，在线时返回 Gateway 类型目录', async () => {
        state.files.set('typed-rpc.um', '---\napp: Unimap\nid: doc-tr\nname: TypedRpc\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((TypedRpc))::id(rr)\n')
        await loadExtension()

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('typed-rpc.um', state.files.get('typed-rpc.um')!), panel)
        panel.messages.length = 0

        // 1) mockClient 未定义 .call：应优雅回退到内置 4 模板（concept / argument / paper-note / task）
        await panel.emitMessage({ __onelookRpc: true, id: 201, op: 'unidit.types.list' })
        await panel.emitMessage({ __onelookRpc: true, id: 202, op: 'init' })

        const fallbackReply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === 201)
        expect(fallbackReply?.ok).toBe(true)
        expect(fallbackReply.result.fallback).toBe(true)
        expect(fallbackReply.result.types.map((t: any) => t.id)).toEqual(['concept', 'argument', 'paper-note', 'task'])

        const initReply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === 202)
        expect(initReply?.ok).toBe(true)
        expect(initReply.result.typeCatalog.map((t: any) => t.id)).toEqual(['concept', 'argument', 'paper-note', 'task'])
        expect(initReply.result.settings.typedConfirmNodeThreshold).toBe(20)

        // 2) Gateway 在线提供 unidit.types.list：返回远端类型目录
        const gwMod: any = await import('../src/gateway')
        gwMod.__mockClient.call = vi.fn(async (ns: string, method: string) => {
            if (ns === 'unidit' && method === 'types.list') {
                return {
                    types: [
                        { id: 'custom-theorem', name: '定理', slots: [{ role: 'proof', label: '证明' }] },
                    ],
                }
            }
            return {}
        })

        panel.messages.length = 0
        await panel.emitMessage({ __onelookRpc: true, id: 203, op: 'unidit.types.list' })
        const liveReply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === 203)
        expect(liveReply?.ok).toBe(true)
        expect(liveReply.result.fallback).toBeUndefined()
        expect(liveReply.result.types).toHaveLength(1)
        expect(liveReply.result.types[0].id).toBe('custom-theorem')
        delete gwMod.__mockClient.call
    })
})

describe('8. Track 4：UniMap .umt 配置文件驱动节点类型、热重载与 UniDit 双向同步', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'))

    it('package.json 注册 unimap-types (.umt) 语言、JSON 语法委托与 3 个 .umt/UniDit 命令', () => {
        const lang = (pkg.contributes.languages as Array<{ id: string; aliases: string[]; extensions: string[] }>)
            .find(l => l.id === 'unimap-types')
        expect(lang).toBeDefined()
        expect(lang?.extensions).toContain('.umt')
        expect(lang?.aliases).toContain('UniMap Types')

        const grammar = (pkg.contributes.grammars as Array<{ language: string; scopeName: string; path: string }>)
            .find(g => g.language === 'unimap-types')
        expect(grammar).toBeDefined()
        expect(grammar?.scopeName).toBe('source.json.unimap-types')
        expect(fs.existsSync(path.resolve(__dirname, '..', grammar!.path))).toBe(true)

        const cmds = new Map<string, { title: string; icon?: string }>(
            pkg.contributes.commands.map((c: { command: string; title: string; icon?: string }) => [c.command, c]),
        )
        expect(cmds.get('unimap.openNodeTypesConfig')).toEqual({
            command: 'unimap.openNodeTypesConfig',
            title: 'UniMap: 打开节点类型配置 (.umt)',
            icon: '$(symbol-structure)',
        })
        expect(cmds.get('unimap.projectFromUnidit')).toEqual({
            command: 'unimap.projectFromUnidit',
            title: 'UniMap: 从 UniDit 标准型投影到 .umt',
            icon: '$(cloud-download)',
        })
        expect(cmds.get('unimap.extractToUnidit')).toEqual({
            command: 'unimap.extractToUnidit',
            title: 'UniMap: 从 .umt 提取为 UniDit 标准型 (.ud)',
            icon: '$(export)',
        })
    })

    it('优先从 unidit.umt.get 加载节点类型，保存 .umt 或远端 WS 事件时自动热重载广播 typeCatalog', async () => {
        state.files.set('umt-live.um', '---\napp: Unimap\nid: doc-umt\nname: UmtLive\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((UmtLive))::id(ru)\n')
        await loadExtension()

        const gwMod: any = await import('../src/gateway')
        let umtVersion = 1
        gwMod.__mockClient.call = vi.fn(async (ns: string, method: string) => {
            if (ns === 'unidit' && method === 'umt.get') {
                return {
                    filePath: '/mock/vault/UniMap/node-types.umt',
                    config: {
                        kind: 'unimap.types',
                        version: 1,
                        types: [
                            {
                                id: umtVersion === 1 ? 'hypothesis' : 'experiment',
                                name: umtVersion === 1 ? '假设' : '实验',
                                badgeColor: umtVersion === 1 ? '#3b82f6' : '#10b981',
                                slots: [{ role: 'evidence', label: '证据', targetType: '*' }],
                            },
                        ],
                    },
                }
            }
            return {}
        })

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('umt-live.um', state.files.get('umt-live.um')!), panel)
        panel.messages.length = 0

        // 1) init 优先加载 unidit.umt.get
        await panel.emitMessage({ __onelookRpc: true, id: 301, op: 'init' })
        const initReply = panel.messages.find((m: any) => m.__onelookRpc === true && m.id === 301)
        expect(initReply?.ok).toBe(true)
        expect(initReply.result.typeCatalog).toHaveLength(1)
        expect(initReply.result.typeCatalog[0].id).toBe('hypothesis')
        expect(initReply.result.typeCatalog[0].badgeColor).toBe('#3b82f6')

        // 2) 编辑并保存 node-types.umt → 自动热重载并广播 __onelookHost.typeCatalog
        umtVersion = 2
        panel.messages.length = 0
        for (const cb of state.saveTextDocListeners) {
            cb({
                uri: { scheme: 'file', fsPath: '/mock/vault/UniMap/node-types.umt', path: '/mock/vault/UniMap/node-types.umt' },
                fileName: '/mock/vault/UniMap/node-types.umt',
            })
        }
        await new Promise(resolve => setTimeout(resolve, 20))

        const hostPush = panel.messages.find((m: any) => m.__onelookHost === true && Array.isArray(m.typeCatalog))
        expect(hostPush).toBeDefined()
        expect(hostPush.typeCatalog[0].id).toBe('experiment')
        expect(hostPush.typeCatalog[0].badgeColor).toBe('#10b981')

        // 3) 远端 WS 事件（unidit.umt.save）同样触发热重载广播
        umtVersion = 1
        panel.messages.length = 0
        for (const call of gwMod.onGatewayEvent.mock.calls) {
            call[0]({
                type: 'rpc',
                ok: true,
                client: 'other-client',
                ns: 'unidit',
                method: 'umt.save',
                ts: Date.now(),
            })
        }
        await new Promise(resolve => setTimeout(resolve, 320))
        const wsPush = panel.messages.find((m: any) => m.__onelookHost === true && Array.isArray(m.typeCatalog))
        expect(wsPush).toBeDefined()
        expect(wsPush.typeCatalog[0].id).toBe('hypothesis')

        delete gwMod.__mockClient.call
    })

    it('unimap.openNodeTypesConfig / projectFromUnidit / extractToUnidit 完整链路', async () => {
        state.files.set('umt-cmd.um', '---\napp: Unimap\nid: doc-uc\nname: UmtCmd\nlayout: mind\ntheme: light\n---\n\nmindmap\n  root((UmtCmd))::id(rc)\n')
        await loadExtension()

        const vscodeMod: any = await import('vscode')
        const gwMod: any = await import('../src/gateway')
        const rpcCalls: Array<{ ns: string; method: string; params: any }> = []
        gwMod.__mockClient.call = vi.fn(async (ns: string, method: string, params?: any) => {
            rpcCalls.push({ ns, method, params })
            if (ns === 'unidit' && method === 'umt.get') {
                return {
                    filePath: 'UniMap/node-types.umt',
                    config: {
                        kind: 'unimap.types',
                        version: 1,
                        types: [
                            { id: 'concept', name: '概念', slots: [{ role: 'definition', label: '定义' }] },
                        ],
                    },
                }
            }
            if (ns === 'unidit' && method === 'types.list') {
                return {
                    types: [
                        { id: 'theorem', name: '定理', description: '数学定理', slots: [{ role: 'proof', label: '证明' }] },
                    ],
                }
            }
            if (ns === 'unidit' && method === 'types.project') {
                return { filePath: 'UniMap/node-types.umt' }
            }
            if (ns === 'unidit' && method === 'types.extract') {
                return { typeId: 'concept', saved: true }
            }
            return {}
        })

        const provider = state.customEditors.get('unimap.editor')
        const panel = makePanel(true)
        await provider.resolveCustomTextEditor(makeDoc('umt-cmd.um', state.files.get('umt-cmd.um')!), panel)

        // 1) openNodeTypesConfig -> unidit.umt.get + openTextDocument + showTextDocument
        await state.commands.get('unimap.openNodeTypesConfig')!()
        expect(rpcCalls.some(c => c.ns === 'unidit' && c.method === 'umt.get')).toBe(true)
        expect(vscodeMod.workspace.openTextDocument).toHaveBeenCalledTimes(1)
        expect(vscodeMod.window.showTextDocument).toHaveBeenCalledTimes(1)
        const openedUri = vscodeMod.workspace.openTextDocument.mock.calls[0][0]
        expect(path.normalize(openedUri.fsPath)).toBe(path.resolve('/tmp/test-vault', 'UniMap', 'node-types.umt'))

        // 2) projectFromUnidit -> QuickPick -> unidit.types.project -> 广播刷新 typeCatalog
        vscodeMod.window.showQuickPick.mockResolvedValueOnce({ label: '定理', description: 'theorem', typeId: 'theorem' })
        panel.messages.length = 0
        await state.commands.get('unimap.projectFromUnidit')!()
        expect(rpcCalls.some(
            c => c.ns === 'unidit' && c.method === 'types.project'
                && c.params?.typeId === 'theorem'
                && c.params?.target === 'umt'
                && c.params?.writeToWorkspace === true,
        )).toBe(true)
        expect(panel.messages.some((m: any) => m.__onelookHost === true && Array.isArray(m.typeCatalog))).toBe(true)

        // 3) extractToUnidit -> QuickPick -> unidit.types.extract
        vscodeMod.window.showQuickPick.mockResolvedValueOnce({ label: '概念', description: 'concept', typeId: 'concept' })
        await state.commands.get('unimap.extractToUnidit')!()
        expect(rpcCalls.some(
            c => c.ns === 'unidit' && c.method === 'types.extract'
                && c.params?.source === 'umt'
                && c.params?.filePath === 'UniMap/node-types.umt'
                && c.params?.typeId === 'concept'
                && c.params?.save === true,
        )).toBe(true)

        delete gwMod.__mockClient.call
    })
})
