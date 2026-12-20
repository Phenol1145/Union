import * as assert from 'node:assert'
import * as http from 'node:http'
import { after, before, beforeEach, describe, it } from 'node:test'

// Mock `vscode` at module-load time, like vscode-unimap's `vi.mock('vscode')`, then drive the real
// registered commands and the types tree loader through `activate()`. The gateway is a loopback
// HTTP server, so the test behaves the same against tsc output and the esbuild bundle (which inlines
// the gateway client and copies the `vscode` namespace through an ESM interop wrapper).

// Callable, constructible sink for APIs inside a namespace that the test does not inspect.
function sink(): any {
    return new Proxy(function () {}, {
        get(_target, key) {
            if (key === 'then') return undefined
            if (key === Symbol.iterator) return () => [][Symbol.iterator]()
            if (key === Symbol.toPrimitive) return () => ''
            return sink()
        },
        set: () => true,
        apply: () => sink(),
        construct: () => sink(),
    })
}
// Namespace with explicit members and an absorbing fallback for everything else.
function namespace<T extends object>(members: T): T {
    return new Proxy(members, { get: (target: any, key) => key in target ? target[key] : sink() })
}

class Plain {
    args: unknown[]
    constructor(...args: unknown[]) { this.args = args }
}
class EventEmitter {
    event = () => ({ dispose() {} })
    fire() {}
    dispose() {}
}

const state = {
    commands: new Map<string, (...args: any[]) => unknown>(),
    executed: [] as { command: string; args: unknown[] }[],
    providers: new Map<string, any>(),
    unimapInstalled: true,
    serverUrl: '',
}

const enumeration = namespace({}) as Record<string, number>
// Every top-level member is an own enumerable property, so bundler interop helpers copy them all.
const vscodeMock = {
    commands: {
        registerCommand(id: string, fn: (...args: any[]) => unknown) {
            state.commands.set(id, fn)
            return { dispose() {} }
        },
        async executeCommand(command: string, ...args: unknown[]) {
            state.executed.push({ command, args })
            return true
        },
    },
    extensions: { getExtension: (id: string) => id === 'union.unimap' && state.unimapInstalled ? { id } : undefined },
    window: namespace({
        createTreeView(id: string, options: { treeDataProvider: unknown }) {
            state.providers.set(id, options.treeDataProvider)
            return sink()
        },
        activeTextEditor: undefined,
        visibleTextEditors: [],
        // The user cancels every fallback prompt, so a non-delegated command stops without side effects.
        showInputBox: async () => undefined,
        showQuickPick: async () => undefined,
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
    }),
    workspace: namespace({
        workspaceFolders: undefined,
        textDocuments: [],
        getConfiguration: (section?: string) => ({
            get: (key: string, fallback?: unknown) =>
                section === 'unidit' && key === 'serverUrl' ? state.serverUrl : fallback,
            update: async () => {},
            has: () => false,
        }),
        findFiles: async () => [],
    }),
    languages: namespace({}),
    env: namespace({}),
    EventEmitter,
    Disposable: Plain, TreeItem: Plain, ThemeIcon: Plain, ThemeColor: Plain, MarkdownString: Plain,
    Range: Plain, Position: Plain, Selection: Plain, CodeLens: Plain, CompletionItem: Plain,
    CompletionList: Plain, InlineCompletionItem: Plain, InlineCompletionList: Plain,
    Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }), parse: (value: string) => ({ value }) },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    TextEditorRevealType: { Default: 0, InCenter: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    CompletionItemKind: enumeration,
    OverviewRulerLane: enumeration,
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const NodeModule = require('node:module') as { _load: (request: string, ...rest: unknown[]) => unknown }
const load = NodeModule._load
NodeModule._load = function (request: string, ...rest: unknown[]) {
    if (request === 'vscode') return vscodeMock
    return load.call(this, request, ...rest)
}

type Rpc = { ns: string; method: string; params: unknown }
const shared = { workspace: '/synthetic', config: { types: [{ id: 'shared', name: '共享', slots: [] }] } }
const legacy = { types: [{ id: 'legacy', name: '旧目录', slots: [] }] }
const gateway = {
    calls: [] as Rpc[],
    editor: (): { result?: unknown; error?: { code: string; message: string } } => ({ result: shared }),
}
const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/rpc') {
        res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
    }
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
        const { id, ns, method, params } = JSON.parse(body)
        gateway.calls.push({ ns, method, params })
        // Every other activation RPC gets an empty success, so no fallback path is triggered by noise.
        let reply: { result?: unknown; error?: { code: string; message: string } } = { result: null }
        if (ns === 'unidit.editor' && method === 'get') reply = gateway.editor()
        else if (ns === 'unidit' && method === 'types.list') reply = { result: legacy }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(reply.error
            ? { id, ns, method, ok: false, error: reply.error }
            : { id, ns, method, ok: true, result: reply.result }))
    })
})
server.on('upgrade', (_req, socket) => socket.destroy())

let extension: { activate(context: unknown): void; deactivate(): void }
const editorCalls = () => gateway.calls.filter(c => c.ns === 'unidit.editor')
const listTypesCalls = () => gateway.calls.filter(c => c.ns === 'unidit' && c.method === 'types.list').length
const delegated = () => state.executed.filter(e => e.command === 'unimap.editNodeTypes')
const typesTree = () => state.providers.get('unidit.types') as { refresh(): Promise<void>; getTypes(): { id: string }[] }
const fail = (code: string) => () => ({ error: { code, message: code } })

before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    state.serverUrl = 'http://127.0.0.1:' + address.port
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    extension = require('../src/extension')
    extension.activate({ subscriptions: [], extensionUri: { fsPath: '/ext' }, extensionPath: '/ext', globalState: sink(), workspaceState: sink() })
    // Activation refreshes the tree asynchronously. Finish this initial RPC before
    // beforeEach clears the call log for the first command.
    const deadline = Date.now() + 5000
    while (!typesTree().getTypes().some(type => type.id === 'shared')) {
        if (Date.now() >= deadline) assert.fail('Activation did not load the shared type catalog')
        await new Promise(resolve => setTimeout(resolve, 10))
    }
})

after(async () => {
    try { extension?.deactivate() } catch { /* mocked runtime */ }
    NodeModule._load = load
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
})

describe('UniDit delegates type editing to the shared UniMap editor', () => {
    beforeEach(() => {
        state.executed.length = 0
        state.unimapInstalled = true
        gateway.calls.length = 0
        gateway.editor = () => ({ result: shared })
    })

    it('edit forwards typeId, workspace and endpoint to unimap.editNodeTypes', async () => {
        await state.commands.get('unidit.types.edit')!({ kind: 'type', type: { id: 'shared' } })
        assert.deepStrictEqual(editorCalls().map(c => [c.method, c.params]), [['get', {}]])
        assert.strictEqual(delegated().length, 1)
        assert.deepStrictEqual(delegated()[0].args, [{
            typeId: 'shared', workspace: '/synthetic', endpoint: state.serverUrl,
            create: false, addSlot: false, role: undefined,
        }])
    })

    it('create, add-slot and edit-slot keep the same workspace and endpoint', async () => {
        await state.commands.get('unidit.types.create')!()
        await state.commands.get('unidit.types.addSlot')!('shared')
        await state.commands.get('unidit.types.editSlot')!({ type: { id: 'shared' }, slot: { role: 'title' } })
        const endpoint = state.serverUrl
        const [create, addSlot, editSlot] = delegated().map(e => e.args[0] as Record<string, unknown>)
        assert.deepStrictEqual(create, { typeId: undefined, workspace: '/synthetic', endpoint, create: true, addSlot: false, role: undefined })
        assert.deepStrictEqual(addSlot, { typeId: 'shared', workspace: '/synthetic', endpoint, create: false, addSlot: true, role: undefined })
        assert.deepStrictEqual(editSlot, { typeId: 'shared', workspace: '/synthetic', endpoint, create: false, addSlot: false, role: 'title' })
    })

    it('the types tree lists the shared catalog and does not call listTypes', async () => {
        await typesTree().refresh()
        assert.deepStrictEqual(typesTree().getTypes().map(t => t.id), ['shared'])
        assert.strictEqual(listTypesCalls(), 0)
    })

    it('METHOD_NOT_FOUND falls back to listTypes and never opens the shared editor', async () => {
        gateway.editor = fail('METHOD_NOT_FOUND')
        await typesTree().refresh()
        assert.deepStrictEqual(typesTree().getTypes().map(t => t.id), ['legacy'])
        assert.strictEqual(listTypesCalls(), 1)
        await state.commands.get('unidit.types.edit')!('legacy')
        assert.strictEqual(delegated().length, 0)
    })

    it('a missing union.unimap extension skips the editor RPC and falls back to listTypes', async () => {
        state.unimapInstalled = false
        await typesTree().refresh()
        assert.deepStrictEqual(typesTree().getTypes().map(t => t.id), ['legacy'])
        assert.strictEqual(listTypesCalls(), 1)
        await state.commands.get('unidit.types.edit')!('legacy')
        assert.strictEqual(delegated().length, 0)
        assert.deepStrictEqual(editorCalls(), [])
    })

    it('other gateway errors are not mistaken for an absent editor', async () => {
        gateway.editor = fail('INTERNAL')
        await typesTree().refresh()
        assert.strictEqual(listTypesCalls(), 0)
        assert.deepStrictEqual(typesTree().getTypes(), [])
    })
})
