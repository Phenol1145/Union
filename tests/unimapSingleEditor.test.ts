import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { harnessState, startHarnessVault } from './helpers/gatewayHarness'

const harnessClient = () => harnessState.current!.client

/**
 * 多标签导图编辑器忠实绑定契约（Wave 1 废弃 singleEditorPanel 偷换后）与 .um 智能补全验证：
 * - 每个 CustomTextEditor 面板忠实绑定自身 document.uri，多文件各自独立存活，绝不偷换 URI 或误销毁新面板
 * - unimap.openMap 始终经 vscode.openWith 打开目标虚拟文档（.um → unimap.editor，.mmd → unimap.mermaidEditor）
 * - unimap 语言补全：:: 指令 / frontmatter 枚举 / root / mindmap / frontmatter 模板
 */

const mockState = vi.hoisted(() => ({ vaultPath: '', activeTextEditor: undefined as any }))

const registeredCommands = new Map<string, (...args: any[]) => any>()
const registeredEditors = new Map<string, any>()
const registeredCompletionProviders: Array<{ selector: string; provider: any; triggerCharacters: string[] }> = []
const mockExecuted: Array<{ command: string; args: any[] }> = []

class FakeEventEmitter<T = void> {
    private handlers = new Set<(e: T) => void>()
    event = (cb: (e: T) => void) => {
        this.handlers.add(cb)
        return { dispose: () => this.handlers.delete(cb) }
    }
    fire(e: T) { for (const h of this.handlers) h(e) }
    dispose() { this.handlers.clear() }
}

vi.mock('../vscode-unimap/src/gateway', async () => {
    const h = await import('./helpers/gatewayHarness')
    return h.makeUnimapGatewayMock()
})

vi.mock('vscode', () => {
    class CompletionItem {
        label: any
        kind?: any
        insertText: any = undefined
        detail: any = undefined
        documentation: any = undefined
        filterText: any = undefined
        range: any = undefined
        constructor(label: any, kind?: any) {
            this.label = label
            this.kind = kind
        }
    }
    class SnippetString { constructor(public value: string) {} }
    class Uri {
        constructor(public scheme: string, public path: string, public fsPath: string, private readonly raw: string) {}
        toString() { return this.raw }
        static file(file: string) { return new Uri('file', file, file, `file://${file}`) }
        static parse(raw: string) {
            const scheme = raw.split(':')[0]
            const file = raw.slice(scheme.length + 1)
            return new Uri(scheme, file, file, raw)
        }
        static joinPath(base: Uri, ...rest: string[]) { return Uri.file(path.join(base.fsPath, ...rest)) }
    }
    class MarkdownString { constructor(public value?: string) {} }
    class Position { constructor(public line: number, public character: number) {} }
    class Range { constructor(public start: any, public end: any) {} }
    class RelativePattern { constructor(public base: any, public pattern: string) {} }
    class ThemeColor { constructor(public id: string) {} }
    class ThemeIcon { static Folder = new ThemeIcon('folder'); constructor(public id: string, public color?: any) {} }
    class TreeItem { description?: any; tooltip?: any; iconPath?: any; contextValue?: any; command?: any; resourceUri?: any; constructor(public label: string, public collapsibleState?: any) {} }
    class TreeItemCollapsibleStateHolder { static None = 0; static Collapsed = 1; static Expanded = 2 }
    return {
        version: '1.85.0-test',
        EventEmitter: FakeEventEmitter,
        CompletionItem,
        SnippetString,
        MarkdownString,
        Position,
        Range,
        RelativePattern,
        CompletionItemKind: { Function: 1, Reference: 2, Snippet: 3, Keyword: 4, EnumMember: 5 },
        ViewColumn: { Active: -1, One: 1, Beside: -2 },
        TreeItem,
        TreeItemCollapsibleState: TreeItemCollapsibleStateHolder,
        ThemeColor,
        ThemeIcon,
        Disposable: class { constructor(public cb: () => void) {} dispose() { this.cb() } },
        StatusBarAlignment: { Left: 1, Right: 2 },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        FileChangeType: { Changed: 0, Created: 1, Deleted: 2 },
        FileSystemError: Object.assign(
            class FileSystemErrorMock extends Error {
                constructor(public code: string, message: string) { super(message) }
            },
            (() => {
                const mk = (code: string) => (uri: any) =>
                    new (class extends Error { constructor(msg: string) { super(msg); (this as any).code = code } })(
                        `${code === 'FileNotFound' ? 'File not found' : code === 'FileExists' ? 'File exists' : 'Is a directory'}: ${uri?.toString?.() ?? uri}`)
                return {
                    FileNotFound: mk('FileNotFound'),
                    FileExists: mk('FileExists'),
                    IsADirectory: mk('IsADirectory'),
                }
            })(),
        ),
        Uri,
        window: {
            get activeTextEditor() { return mockState.activeTextEditor },
            activeColorTheme: { kind: 2 },
            showInformationMessage: vi.fn(),
            showErrorMessage: vi.fn(),
            showWarningMessage: vi.fn(),
            createTreeView: vi.fn(() => ({ dispose: vi.fn(), description: '', reveal: vi.fn() })),
            registerWebviewViewProvider: vi.fn(() => ({ dispose: vi.fn() })),
            registerCustomEditorProvider: vi.fn((viewType: string, provider: any) => {
                registeredEditors.set(viewType, provider)
                return { dispose: vi.fn() }
            }),
            createWebviewPanel: vi.fn(),
            createStatusBarItem: vi.fn(() => ({ text: '', tooltip: '', show: vi.fn(), dispose: vi.fn() })),
            tabGroups: {
                all: [],
                activeTabGroup: undefined,
                onDidChangeTabs: vi.fn(() => ({ dispose: vi.fn() })),
                onDidChangeTabGroups: vi.fn(() => ({ dispose: vi.fn() })),
            },
            onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: vi.fn() })),
        },
        workspace: {
            workspaceFolders: undefined,
            getConfiguration: vi.fn((section: string) => ({
                get: (key: string) =>
                    section === 'unimap' && key === 'vaultPath' ? mockState.vaultPath : undefined,
            })),
            createFileSystemWatcher: vi.fn(() => ({
                onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
                onDidCreate: vi.fn(() => ({ dispose: vi.fn() })),
                onDidDelete: vi.fn(() => ({ dispose: vi.fn() })),
                dispose: vi.fn(),
            })),
            registerTextDocumentContentProvider: vi.fn(() => ({ dispose: vi.fn() })),
            registerFileSystemProvider: vi.fn(() => ({ dispose: vi.fn() })),
            onDidChangeTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
            onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
        },
        commands: {
            registerCommand: vi.fn((cmd: string, handler: any) => {
                registeredCommands.set(cmd, handler)
                return { dispose: vi.fn() }
            }),
            executeCommand: vi.fn(async (command: string, ...args: any[]) => {
                mockExecuted.push({ command, args })
                const handler = registeredCommands.get(command)
                if (handler) return await handler(...args)
                return undefined
            }),
        },
        languages: {
            setTextDocumentLanguage: vi.fn(async (doc, languageId) => {
                doc.languageId = languageId
                return doc
            }),
            registerCompletionItemProvider: vi.fn((selector: string, provider: any, ...triggerCharacters: string[]) => {
                registeredCompletionProviders.push({ selector, provider, triggerCharacters })
                return { dispose: vi.fn() }
            }),
        },
    }
})

function makePanel() {
    const receiveHandlers = new Set<(msg: any) => any>()
    const disposeHandlers = new Set<() => any>()
    const panel: any = {
        title: '',
        revealed: 0,
        disposed: false,
        messages: [] as any[],
        active: false,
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
        onDidDispose: vi.fn((cb: any) => {
            disposeHandlers.add(cb)
            return { dispose: () => disposeHandlers.delete(cb) }
        }),
        onDidChangeViewState: vi.fn(() => ({ dispose: vi.fn() })),
        reveal: vi.fn(() => { panel.revealed += 1 }),
        dispose: vi.fn(() => {
            panel.disposed = true
            for (const h of disposeHandlers) h()
        }),
        async emitMessage(msg: any) {
            for (const h of receiveHandlers) {
                await h(msg)
            }
        },
    }
    return panel
}

function makeDoc(relPath: string, text: string) {
    const uriStr = `unimap-vault:/${relPath}`
    return { uri: { fsPath: uriStr, scheme: 'unimap-vault', path: `/${relPath}`, toString: () => uriStr }, getText: () => text, fileName: relPath }
}

async function seedMap(relPath: string, id: string, name: string) {
    const { harnessState: hs } = await import('./helpers/gatewayHarness')
    await hs.current!.client.vault.write({ file: relPath, document: JSON.parse(umWrapper(id, name)) })
}

function umWrapper(id: string, name: string): string {
    return JSON.stringify({
        version: '1.0.0',
        app: 'Unimap',
        created: Date.now(),
        modified: Date.now(),
        document: { id, name, root: { id: `root-${id}`, text: name, children: [] }, layout: 'mind', theme: 'light' },
    })
}

function makeTextDoc(lines: string[]) {
    return {
        lineCount: lines.length,
        getText: () => lines.join('\n'),
        lineAt: (n: number) => ({ text: lines[Math.max(0, Math.min(n, lines.length - 1))] }),
    }
}

const pos = (line: number, character: number) => ({
    line,
    character,
    translate: (deltaLine: number, deltaChar: number) => ({
        line: line + deltaLine,
        character: character + deltaChar,
    }),
})

let tmpExtRoot = ''

async function loadExtension() {
    const ext = await import('../vscode-unimap/src/extension' as any)
    const context = {
        extensionUri: { fsPath: tmpExtRoot, scheme: 'file' },
        subscriptions: [],
    }
    ext.activate(context)
    return ext
}

beforeAll(async () => {
    tmpExtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unimap-editor-test-'))
    const webviewDir = path.join(tmpExtRoot, 'media', 'webview')
    fs.mkdirSync(webviewDir, { recursive: true })
    fs.writeFileSync(path.join(webviewDir, 'index.html'), '<!DOCTYPE html><html><head></head><body></body></html>', 'utf8')
    fs.writeFileSync(path.join(webviewDir, 'sidebar.html'), '<!DOCTYPE html><html><head></head><body></body></html>', 'utf8')
    await startHarnessVault()
})

afterAll(async () => {
    await harnessState.current?.stop()
    if (tmpExtRoot) fs.rmSync(tmpExtRoot, { recursive: true, force: true })
})

beforeEach(async () => {
    vi.resetModules()
    registeredCommands.clear()
    registeredEditors.clear()
    registeredCompletionProviders.length = 0
    mockExecuted.length = 0
    mockState.activeTextEditor = undefined
    const c = harnessClient()
    for (const f of await c.vault.list({})) await c.vault.delete({ file: f })
})

describe('多标签导图编辑器：忠实绑定自身 document.uri，不偷换不误销毁', () => {
    it('resolveEditor 多文件各自独立存活：忠实绑定自身 URI，不发 switch-doc 且不销毁新面板', async () => {
        await seedMap('A导图.um', 'a', 'A导图')
        await seedMap('B导图.um', 'b', 'B导图')

        await loadExtension()
        const provider = registeredEditors.get('unimap.editor')
        expect(provider).toBeDefined()

        // 打开 A导图.um 与 B导图.um：两个 CustomTextEditor 面板各自忠实绑定自身 document.uri
        const panelA = makePanel()
        await provider.resolveCustomTextEditor(makeDoc('A导图.um', ''), panelA)

        const panelB = makePanel()
        await provider.resolveCustomTextEditor(makeDoc('B导图.um', ''), panelB)

        expect(panelA.disposed).toBe(false)
        expect(panelB.disposed).toBe(false)
        expect(panelA.title).not.toBe('B导图.um')
        expect(panelA.messages.find((m: any) => m.action === 'switch-doc')).toBeUndefined()
        expect(panelB.messages.find((m: any) => m.action === 'switch-doc')).toBeUndefined()

        // 验证两个面板各自 RPC init 返回自身文档，互不串味
        await panelA.emitMessage({ __onelookRpc: true, id: 1, op: 'init' })
        await panelB.emitMessage({ __onelookRpc: true, id: 2, op: 'init' })

        const replyA = panelA.messages.find((m: any) => m.__onelookRpc === true && m.id === 1)
        const replyB = panelB.messages.find((m: any) => m.__onelookRpc === true && m.id === 2)
        expect(replyA?.ok).toBe(true)
        expect(replyA.result.file).toBe('A导图.um')
        expect(replyA.result.document.document.id).toBe('a')
        expect(replyB?.ok).toBe(true)
        expect(replyB.result.file).toBe('B导图.um')
        expect(replyB.result.document.document.id).toBe('b')

        // 关闭面板 A 不影响面板 B 继续独立存活
        panelA.dispose()
        expect(panelA.disposed).toBe(true)
        expect(panelB.disposed).toBe(false)
        await panelB.emitMessage({ __onelookRpc: true, id: 3, op: 'init' })
        const replyBAfter = panelB.messages.find((m: any) => m.__onelookRpc === true && m.id === 3)
        expect(replyBAfter?.ok).toBe(true)
        expect(replyBAfter.result.file).toBe('B导图.um')
    })

    it('unimap.openMap 在已有窗口时仍走 vscode.openWith 打开目标文档，绝不偷换已有面板', async () => {
        await seedMap('map-a.um', 'a', 'map-a')
        await seedMap('map-c.um', 'c', 'map-c')

        await loadExtension()
        const provider = registeredEditors.get('unimap.editor')
        const panelA = makePanel()
        await provider.resolveCustomTextEditor(makeDoc('map-a.um', ''), panelA)
        panelA.messages.length = 0
        mockExecuted.length = 0

        await registeredCommands.get('unimap.openMap')!('map-c.um')

        // 走标准 vscode.openWith 打开目标虚拟文档，由 VSCode 原生标签页管理激活/新建
        const openWithCalls = mockExecuted.filter(c => c.command === 'vscode.openWith')
        expect(openWithCalls).toHaveLength(1)
        expect(openWithCalls[0].args[0]?.scheme).toBe('unimap-vault')
        expect(String(openWithCalls[0].args[0]?.path ?? '')).toContain('map-c.um')
        expect(openWithCalls[0].args[1]).toBe('unimap.editor')

        // 原面板 A 保持绑定 map-a.um，不触发 switch-doc 也不被篡改标题或销毁
        expect(panelA.disposed).toBe(false)
        expect(panelA.title).not.toBe('map-c.um')
        expect(panelA.messages.find((m: any) => m.action === 'switch-doc')).toBeUndefined()
        await panelA.emitMessage({ __onelookRpc: true, id: 4, op: 'init' })
        const replyA = panelA.messages.find((m: any) => m.__onelookRpc === true && m.id === 4)
        expect(replyA?.ok).toBe(true)
        expect(replyA.result.file).toBe('map-a.um')
    })

    it('无已打开面板时 unimap.openMap 正常走 vscode.openWith（.um → unimap.editor，.mmd → unimap.mermaidEditor）', async () => {
        await seedMap('fresh-a.um', 'a', 'fresh-a')

        await loadExtension()
        await registeredCommands.get('unimap.openMap')!('fresh-a.um')
        await registeredCommands.get('unimap.openMap')!('flow-b.mmd')

        const openWithCalls = mockExecuted.filter(c => c.command === 'vscode.openWith')
        expect(openWithCalls).toHaveLength(2)
        expect(String(openWithCalls[0].args[0]?.path ?? '')).toContain('fresh-a.um')
        expect(openWithCalls[0].args[1]).toBe('unimap.editor')
        expect(String(openWithCalls[1].args[0]?.path ?? '')).toContain('flow-b.mmd')
        expect(openWithCalls[1].args[1]).toBe('unimap.mermaidEditor')
    })

    it('目标文件在服务端不存在时隔离挂载空文档，不干扰已有面板', async () => {
        await seedMap('good.um', 'a', 'good')

        await loadExtension()
        const provider = registeredEditors.get('unimap.editor')
        const panelA = makePanel()
        await provider.resolveCustomTextEditor(makeDoc('good.um', ''), panelA)
        panelA.messages.length = 0

        const panelMissing = makePanel()
        await provider.resolveCustomTextEditor(makeDoc('missing.um', ''), panelMissing)

        // 已有面板 A 不受影响、不发 switch-doc、继续绑定 good.um
        expect(panelA.disposed).toBe(false)
        expect(panelA.messages.find((m: any) => m.action === 'switch-doc')).toBeUndefined()
        expect(panelA.title).not.toBe('missing.um')
        await panelA.emitMessage({ __onelookRpc: true, id: 5, op: 'init' })
        const replyA = panelA.messages.find((m: any) => m.__onelookRpc === true && m.id === 5)
        expect(replyA?.ok).toBe(true)
        expect(replyA.result.file).toBe('good.um')
        expect(replyA.result.document.document.id).toBe('a')

        // 缺失文件面板隔离初始化为 document: null
        await panelMissing.emitMessage({ __onelookRpc: true, id: 6, op: 'init' })
        const replyMissing = panelMissing.messages.find((m: any) => m.__onelookRpc === true && m.id === 6)
        expect(replyMissing?.ok).toBe(true)
        expect(replyMissing.result.file).toBe('missing.um')
        expect(replyMissing.result.document).toBeNull()
    })
})

describe('原生文本、UniMap 画布与 Mermaid 双栏的切换', () => {
    const openedEditors = () => mockExecuted
        .filter(c => c.command === 'vscode.openWith')
        .map(c => [c.args[0].toString(), c.args[1]])

    it.each([
        ['note.mmd', 'mindmap\n  root((中心))', 'unimap.mermaidEditor'],
        ['note.mermaid', 'flowchart TD\n  A --> B', 'unimap.mermaidEditor'],
        ['note.um', '---\nlayout: mind\n---\nflowchart TD\n  A --> B', 'default'],
        ['note.olook', 'sequenceDiagram\n  A->>B: hi', 'default'],
    ])('画布拒绝不兼容的 %s 后，按文件格式与内容转交同一 URI', async (file, text, editor) => {
        await loadExtension()
        const panel = makePanel()
        const doc = makeDoc(file, text)
        await registeredEditors.get('unimap.editor').resolveCustomTextEditor(doc, panel)
        expect(panel.disposed).toBe(true)
        expect(openedEditors()).toEqual([[`unimap-vault:/${file}`, editor]])
    })

    it('Mermaid 双栏忽略旧 openInCanvas 消息，openAsPlainText 打开同一文件的原生编辑器', async () => {
        await loadExtension()
        const panel = makePanel()
        const doc = makeDoc('note.mmd', 'mindmap\n  root((中心))')
        await registeredEditors.get('unimap.mermaidEditor').resolveCustomTextEditor(doc, panel)
        await panel.emitMessage({ __mmdEditor: true, type: 'openInCanvas' })
        expect(openedEditors()).toEqual([])
        await panel.emitMessage({ __mmdEditor: true, type: 'openAsPlainText', text: doc.getText(), seq: 1 })
        expect(openedEditors()).toEqual([['unimap-vault:/note.mmd', 'default']])
        panel.dispose()
    })

    it.each([
        ['note.um', 'unimap', 'unimap.openAsMap', 'unimap.editor', 'unimap.openAsMermaidPreview'],
        ['note.olook', 'unimap', 'unimap.openAsMap', 'unimap.editor', 'unimap.openAsMermaidPreview'],
        ['note.mmd', 'mermaid', 'unimap.openAsMermaidPreview', 'unimap.mermaidEditor', 'unimap.openAsMap'],
        ['note.mermaid', 'mermaid', 'unimap.openAsMermaidPreview', 'unimap.mermaidEditor', 'unimap.openAsMap'],
    ])('%s 以原生文本打开，只能在保存成功后切到对应编辑器', async (file, language, command, editor, wrongCommand) => {
        await loadExtension()
        const doc = {
            ...makeDoc(file, 'mindmap\n  root((草稿))'),
            languageId: 'plaintext',
            isDirty: true,
            save: vi.fn().mockResolvedValueOnce(false).mockImplementationOnce(async () => {
                doc.isDirty = false
                return true
            }),
        }
        mockState.activeTextEditor = { document: doc }
        const uri = `unimap-vault:/${file}`
        for (const textCommand of ['unimap.openAsText', 'unimap.openAsPlainText']) {
            doc.languageId = 'plaintext'
            await registeredCommands.get(textCommand)!({ path: file })
            expect(openedEditors()).toEqual([[uri, 'default']])
            expect(doc.languageId).toBe(language)
            mockExecuted.length = 0
        }
        await registeredCommands.get(wrongCommand)!()
        expect(doc.save).not.toHaveBeenCalled()
        expect(openedEditors()).toEqual([])
        await registeredCommands.get(command)!()
        expect(doc.save).toHaveBeenCalledTimes(1)
        expect(openedEditors()).toEqual([])
        await registeredCommands.get(command)!()
        expect(doc.save).toHaveBeenCalledTimes(2)
        expect(openedEditors()).toEqual([[uri, editor]])
    })

    it('openAsMap 拒绝 Vault 中的 .txt，即使内容为 mindmap 也不能保存或切换', async () => {
        await loadExtension()
        const doc = { ...makeDoc('notes.txt', 'mindmap\n  root((草稿))'), isDirty: true, save: vi.fn(async () => true) }
        mockState.activeTextEditor = { document: doc }
        await registeredCommands.get('unimap.openAsMap')!()
        expect(mockExecuted.filter(c => c.command === 'vscode.openWith')).toEqual([])
        expect(doc.save).not.toHaveBeenCalled()
    })
})

describe('.um 纯文本编辑：智能自动补全', () => {
    it('注册 unimap 语言补全（: 与 - 触发）', async () => {
        await loadExtension()
        const reg = registeredCompletionProviders.find(r => r.selector === 'unimap')
        expect(reg).toBeDefined()
        expect(reg!.triggerCharacters).toContain(':')
        expect(reg!.triggerCharacters).toContain('-')
    })

    it(':: 后提供 ref/code/math/style/progress 指令补全', async () => {
        await loadExtension()
        const reg = registeredCompletionProviders.find(r => r.selector === 'unimap')!
        const items = await reg.provider.provideCompletionItems(makeTextDoc(['主题 ::']), pos(0, 5))
        const labels = items.map((i: any) => i.label)
        for (const directive of ['::ref', '::code', '::math', '::style', '::progress']) {
            expect(labels).toContain(directive)
        }
        // 片段插入体包含完整指令语法
        const codeItem = items.find((i: any) => i.label === '::code')
        expect(codeItem.insertText.value).toContain('::code(')
        expect(codeItem.insertText.value).toContain('typescript')
        const styleItem = items.find((i: any) => i.label === '::style')
        expect(styleItem.insertText.value).toContain('color')
    })

    it('frontmatter 布局/主题/连线枚举补全', async () => {
        await loadExtension()
        const reg = registeredCompletionProviders.find(r => r.selector === 'unimap')!

        const layouts = await reg.provider.provideCompletionItems(makeTextDoc(['layout: mi']), pos(0, 9))
        expect(layouts.map((i: any) => i.label)).toEqual(['mind', 'tree', 'fishbone', 'org'])

        const themes = await reg.provider.provideCompletionItems(makeTextDoc(['theme: ']), pos(0, 7))
        expect(themes.map((i: any) => i.label)).toEqual(['light', 'dark', 'fresh'])

        const connections = await reg.provider.provideCompletionItems(makeTextDoc(['connection: str']), pos(0, 13))
        expect(connections.map((i: any) => i.label)).toEqual(['curve', 'straight', 'polyline'])
    })

    it('首行 --- 提供 frontmatter 模板，root/mindmap 提供片段', async () => {
        await loadExtension()
        const reg = registeredCompletionProviders.find(r => r.selector === 'unimap')!

        const fm = await reg.provider.provideCompletionItems(makeTextDoc(['---']), pos(0, 3))
        const fmItem = fm.find((i: any) => i.label === 'UniMap frontmatter 模板')
        expect(fmItem).toBeDefined()
        expect(fmItem.range).toMatchObject({ start: { line: 0, character: 0 }, end: { line: 0, character: 3 } })
        expect(fmItem.insertText.value).toMatch(/^---\n[\s\S]*\n---\n\$0$/)
        expect(fmItem.insertText.value).toContain('layout: ${1|mind,tree,fishbone,org|}')
        expect(fmItem.insertText.value).toContain('theme: ${2|light,dark,fresh|}')
        expect(fmItem.insertText.value).toContain('connection: ${3|curve,straight,polyline|}')

        const rootItems = await reg.provider.provideCompletionItems(makeTextDoc(['roo']), pos(0, 3))
        const rootItem = rootItems.find((i: any) => i.label === 'root((…))')
        expect(rootItem).toBeDefined()
        expect(rootItem.insertText.value).toBe('root(($1))')

        const mmItems = await reg.provider.provideCompletionItems(makeTextDoc(['mind']), pos(0, 4))
        expect(mmItems.map((i: any) => i.label)).toContain('mindmap')
    })
})
