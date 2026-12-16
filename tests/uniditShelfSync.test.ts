import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
    _resetGatewayStateForTest,
    configureGateway,
    gatewayVol,
    type UniditClearShelfInput,
    type UniditListShelfInput,
    type UniditPinShelfInput,
    type UniditRemoveShelfInput,
    type UniditShelfItem,
    type UniditStageShelfInput,
} from '@/services/gatewayVol'
import { _resetVsCodeStateForTest, vscodeVol } from '@/services/vscodeVol'
import {
    _resetPinnedShelfForTest,
    activeShelfItem,
    activateExternalShelfItem,
    addToShelf,
    clearShelf,
    hydrateCurrentShelfFromServer,
    pinShelfItemToUnidit,
    pinnedShelfState,
    refreshPinnedShelfItems,
    removeFromShelf,
    removeFromUniditPinnedShelf,
    shelf,
    unpinFromUniditShelf,
} from '@/services/shelf'

function createInMemoryShelfRpcHandler() {
    const store = new Map<string, UniditShelfItem>()
    let seq = 1
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []

    function findExisting(
        tier: 'current' | 'pinned',
        input: UniditStageShelfInput,
    ): UniditShelfItem | undefined {
        for (const item of store.values()) {
            if (item.tier !== tier) continue
            if (input.docId && input.nodeId && item.docId === input.docId && item.nodeId === input.nodeId && item.scope === (input.scope ?? 'node')) {
                return item
            }
            if (input.pointerId && item.pointerId === input.pointerId) {
                return item
            }
        }
        return undefined
    }

    function handle(method: string, params: Record<string, unknown> = {}): unknown {
        calls.push({ method, params })
        const now = Date.now()
        switch (method) {
            case 'stageShelf': {
                const input = params as unknown as UniditStageShelfInput
                const tier = input.tier === 'pinned' ? 'pinned' : 'current'
                const existing = findExisting(tier, input)
                if (existing) {
                    const updated: UniditShelfItem = {
                        ...existing,
                        kind: input.kind,
                        label: input.label,
                        pointerId: input.pointerId ?? existing.pointerId,
                        docName: input.docName ?? existing.docName,
                        relPath: input.relPath ?? existing.relPath,
                        nodeCount: input.nodeCount ?? existing.nodeCount,
                        previewText: input.previewText ?? existing.previewText,
                        meta: input.meta ?? existing.meta,
                        updatedAt: now,
                    }
                    store.set(updated.id, updated)
                    return { item: updated, created: false }
                }
                const id = `shelf_${seq++}`
                const item: UniditShelfItem = {
                    id,
                    tier,
                    kind: input.kind,
                    label: input.label,
                    pointerId: input.pointerId ?? null,
                    docId: input.docId ?? null,
                    docName: input.docName ?? null,
                    nodeId: input.nodeId ?? null,
                    relPath: input.relPath ?? null,
                    scope: input.scope === 'tree' ? 'tree' : 'node',
                    nodeCount: typeof input.nodeCount === 'number' ? input.nodeCount : null,
                    previewText: input.previewText ?? '',
                    meta: input.meta ?? {},
                    createdAt: now,
                    updatedAt: now,
                }
                store.set(id, item)
                return { item, created: true }
            }
            case 'listShelf': {
                const input = params as UniditListShelfInput
                const tier = input.tier ?? 'all'
                const items = Array.from(store.values())
                return tier === 'all' ? items : items.filter(i => i.tier === tier)
            }
            case 'pinShelf': {
                const input = params as unknown as UniditPinShelfInput
                const existing = store.get(input.id)
                if (!existing) throw new Error(`Not found: ${input.id}`)
                const nextTier = input.pinned === false ? 'current' : 'pinned'
                const updated: UniditShelfItem = { ...existing, tier: nextTier, updatedAt: now }
                store.set(updated.id, updated)
                return { item: updated }
            }
            case 'removeShelf': {
                const input = params as unknown as UniditRemoveShelfInput
                const removed = store.delete(input.id)
                return { removed, id: input.id }
            }
            case 'clearShelf': {
                const input = params as UniditClearShelfInput
                const tier = input.tier ?? 'current'
                let removedCount = 0
                for (const [id, item] of Array.from(store.entries())) {
                    if (tier === 'all' || item.tier === tier) {
                        store.delete(id)
                        removedCount += 1
                    }
                }
                return { removedCount, tier }
            }
            default:
                throw new Error(`Unsupported method: ${method}`)
        }
    }

    return { store, calls, handle }
}

describe('Unidit Two-Tier Persistent Shelf Sync', () => {
    beforeEach(() => {
        _resetVsCodeStateForTest()
        _resetGatewayStateForTest()
        _resetPinnedShelfForTest()
        shelf.items = []
        shelf.activeIndex = 0
        shelf.visible = true
    })

    afterEach(() => {
        vi.restoreAllMocks()
        _resetVsCodeStateForTest()
        _resetGatewayStateForTest()
        _resetPinnedShelfForTest()
        shelf.items = []
        shelf.activeIndex = 0
    })

    it('stages y / addToShelf items to unidit.stageShelf({ tier: "current" }) asynchronously', async () => {
        const backend = createInMemoryShelfRpcHandler()
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input)
            if (url.endsWith('/health')) {
                return new Response(JSON.stringify({ ok: true, service: 'uniengine', vaultName: 'Vault' }), { status: 200 })
            }
            const req = JSON.parse(String(init?.body ?? '{}')) as { ns: string; method: string; params: Record<string, unknown> }
            const result = backend.handle(req.method, req.params)
            return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: fetchMock as unknown as typeof fetch })
        expect(await gatewayVol.probe()).toBe(true)

        const added = addToShelf('doc-attr', 'node-attr-1', 'SchemaMap', 'Attribute', {
            relPath: 'models/SchemaMap.um',
            pointerId: 'ptr_attr_1',
        })
        expect(added.created).toBe(true)
        expect(shelf.items).toHaveLength(1)

        await vi.waitFor(() => {
            expect(backend.calls.some(c => c.method === 'stageShelf')).toBe(true)
        })

        const stageCall = backend.calls.find(c => c.method === 'stageShelf')!
        expect(stageCall.params).toMatchObject({
            tier: 'current',
            kind: 'unimap.node',
            label: 'Attribute',
            docId: 'doc-attr',
            docName: 'SchemaMap',
            nodeId: 'node-attr-1',
            relPath: 'models/SchemaMap.um',
            pointerId: 'ptr_attr_1',
            scope: 'node',
        })
        await vi.waitFor(() => {
            expect(shelf.items[0]?.serverShelfId).toBe('shelf_1')
        })
    })

    it('promotes an Attribute item to "pinned" tier and hydrates pinnedShelfState.items', async () => {
        const backend = createInMemoryShelfRpcHandler()
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const req = JSON.parse(String(init?.body ?? '{}')) as { ns: string; method: string; params: Record<string, unknown> }
            const result = backend.handle(req.method, req.params)
            return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: fetchMock as unknown as typeof fetch })

        addToShelf('doc-schema', 'node-attr', 'DomainModel', 'Attribute', {
            relPath: 'DomainModel.um',
        })
        await vi.waitFor(() => {
            expect(shelf.items[0]?.serverShelfId).toBe('shelf_1')
        })

        const pinned = await pinShelfItemToUnidit(0)
        expect(pinned).not.toBeNull()
        expect(pinned!.tier).toBe('pinned')
        expect(pinned!.label).toBe('Attribute')
        expect(pinnedShelfState.items).toHaveLength(1)
        expect(pinnedShelfState.items[0]).toMatchObject({
            id: 'shelf_1',
            tier: 'pinned',
            label: 'Attribute',
            docId: 'doc-schema',
            nodeId: 'node-attr',
        })

        // Simulate fresh session hydration
        _resetPinnedShelfForTest()
        expect(pinnedShelfState.items).toHaveLength(0)
        await refreshPinnedShelfItems()
        expect(pinnedShelfState.items).toHaveLength(1)
        expect(pinnedShelfState.items[0]!.label).toBe('Attribute')
    })

    it('clearShelf invokes { tier: "current" } and never wipes "pinned" items', async () => {
        const backend = createInMemoryShelfRpcHandler()
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const req = JSON.parse(String(init?.body ?? '{}')) as { ns: string; method: string; params: Record<string, unknown> }
            const result = backend.handle(req.method, req.params)
            return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: fetchMock as unknown as typeof fetch })

        // Item 0: Attribute (will be pinned)
        addToShelf('doc-1', 'node-attr', 'Map1', 'Attribute')
        // Item 1: TempNode (stays in current)
        addToShelf('doc-1', 'node-tmp', 'Map1', 'TempNode')
        await vi.waitFor(() => {
            expect(shelf.items[0]?.serverShelfId).toBe('shelf_1')
            expect(shelf.items[1]?.serverShelfId).toBe('shelf_2')
        })

        await pinShelfItemToUnidit(0)
        expect(pinnedShelfState.items).toHaveLength(1)

        // Removing item 0 from local current slot must not delete its pinned server record
        removeFromShelf(0)
        expect(backend.store.has('shelf_1')).toBe(true)

        // Clear all remaining current slots
        clearShelf()
        expect(shelf.items).toHaveLength(0)

        await vi.waitFor(() => {
            expect(backend.calls.some(c => c.method === 'clearShelf')).toBe(true)
        })
        const clearCall = backend.calls.find(c => c.method === 'clearShelf')!
        expect(clearCall.params).toEqual({ tier: 'current' })

        // Pinned item remains intact on server
        expect(backend.store.get('shelf_1')?.tier).toBe('pinned')
        expect(backend.store.has('shelf_2')).toBe(false)
        await refreshPinnedShelfItems()
        expect(pinnedShelfState.items).toHaveLength(1)
        expect(pinnedShelfState.items[0]!.label).toBe('Attribute')
    })

    it('activates a pinned item via activateExternalShelfItem into active paste slot', async () => {
        const pinnedRecord: UniditShelfItem = {
            id: 'shelf_pinned_attr',
            tier: 'pinned',
            kind: 'unimap.node',
            label: 'Attribute',
            pointerId: null,
            docId: 'doc-domain',
            docName: 'DomainModel',
            nodeId: 'node-attr-42',
            relPath: 'DomainModel.um',
            scope: 'node',
            nodeCount: null,
            previewText: 'Attribute',
            meta: {},
            createdAt: 1000,
            updatedAt: 2000,
        }
        pinnedShelfState.items = [pinnedRecord]

        // Add another item first so activeIndex = 0
        addToShelf('doc-other', 'node-other', 'OtherMap', 'OtherNode', { stageToServer: false })
        expect(activeShelfItem()?.text).toBe('OtherNode')

        // Activate pinned item by id
        const activated = activateExternalShelfItem('shelf_pinned_attr')
        expect(activated).not.toBeNull()
        expect(activated!.created).toBe(true)
        expect(shelf.activeIndex).toBe(1)
        expect(activeShelfItem()).toMatchObject({
            docId: 'doc-domain',
            nodeId: 'node-attr-42',
            docName: 'DomainModel',
            text: 'Attribute',
            serverShelfId: 'shelf_pinned_attr',
        })
    })

    it('supports unpinFromUniditShelf, removeFromUniditPinnedShelf, and hydrateCurrentShelfFromServer', async () => {
        const backend = createInMemoryShelfRpcHandler()
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            const req = JSON.parse(String(init?.body ?? '{}')) as { ns: string; method: string; params: Record<string, unknown> }
            const result = backend.handle(req.method, req.params)
            return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
        })
        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: fetchMock as unknown as typeof fetch })

        // Pre-populate server current + pinned items
        backend.handle('stageShelf', {
            tier: 'current',
            kind: 'unimap.node',
            label: 'ExternalStaged',
            docId: 'doc-ext',
            docName: 'ExtMap',
            nodeId: 'node-ext-1',
            scope: 'node',
        })
        const pinnedRes = backend.handle('stageShelf', {
            tier: 'pinned',
            kind: 'unimap.node',
            label: 'PinnedEntity',
            docId: 'doc-ext',
            docName: 'ExtMap',
            nodeId: 'node-pin-1',
            scope: 'node',
        }) as { item: UniditShelfItem }

        await hydrateCurrentShelfFromServer()
        expect(shelf.items.some(i => i.text === 'ExternalStaged' && i.serverShelfId === 'shelf_1')).toBe(true)

        await refreshPinnedShelfItems()
        expect(pinnedShelfState.items).toHaveLength(1)

        await unpinFromUniditShelf(pinnedRes.item.id)
        expect(pinnedShelfState.items).toHaveLength(0)
        expect(backend.store.get(pinnedRes.item.id)?.tier).toBe('current')

        // Re-pin and remove permanently
        await backend.handle('pinShelf', { id: pinnedRes.item.id, pinned: true })
        await refreshPinnedShelfItems()
        expect(pinnedShelfState.items).toHaveLength(1)

        const removed = await removeFromUniditPinnedShelf(pinnedRes.item.id)
        expect(removed).toBe(true)
        expect(pinnedShelfState.items).toHaveLength(0)
        expect(backend.store.has(pinnedRes.item.id)).toBe(false)
    })

    it('routes shelf RPCs through vscodeVol and handles unidit-shelf-updated + action messages', async () => {
        const hadWindow = 'window' in globalThis
        const origWindow = (globalThis as { window?: unknown }).window
        const fakeWindow = new EventTarget()
        if (!hadWindow) {
            ;(globalThis as { window: unknown }).window = fakeWindow
        }

        try {
            const rpcCalls: Array<{ op: string; args?: Record<string, unknown> }> = []
            const postedHandler = vi.fn((msg: { __onelookRpc?: boolean; id: number; op: string; args?: Record<string, unknown> }) => {
                if (!msg.__onelookRpc) return
                rpcCalls.push({ op: msg.op, args: msg.args })
                queueMicrotask(() => {
                    let result: unknown = null
                    if (msg.op === 'config') result = { ok: true, vol: 'TestVault' }
                    else if (msg.op === 'init') result = { mode: 'panel' }
                    else if (msg.op === 'unidit.listShelf') {
                        result = [{
                            id: 'shelf_vs_1',
                            tier: 'pinned',
                            kind: 'unimap.node',
                            label: 'Attribute',
                            pointerId: null,
                            docId: 'doc-v',
                            docName: 'VMap',
                            nodeId: 'n-v',
                            relPath: 'VMap.um',
                            scope: 'node',
                            nodeCount: null,
                            previewText: 'Attribute',
                            meta: {},
                            createdAt: 1,
                            updatedAt: 2,
                        }]
                    } else if (msg.op === 'unidit.stageShelf') {
                        result = {
                            item: {
                                id: 'shelf_vs_2',
                                tier: 'current',
                                kind: 'unimap.node',
                                label: 'NodeX',
                                pointerId: null,
                                docId: 'doc-v',
                                docName: 'VMap',
                                nodeId: 'n-x',
                                relPath: null,
                                scope: 'node',
                                nodeCount: null,
                                previewText: 'NodeX',
                                meta: {},
                                createdAt: 1,
                                updatedAt: 2,
                            },
                            created: true,
                        }
                    }
                    const ev = new MessageEvent('message', {
                        data: { __onelookRpc: true, id: msg.id, ok: true, result },
                    })
                    window.dispatchEvent(ev)
                })
            })

            ;(globalThis as { __onelookVsCodeApi?: unknown }).__onelookVsCodeApi = { postMessage: postedHandler }
            const ok = await vscodeVol.probe()
            expect(ok).toBe(true)

            const items = await refreshPinnedShelfItems()
            expect(items).toHaveLength(1)
            expect(rpcCalls.some(c => c.op === 'unidit.listShelf')).toBe(true)

            const shelfUpdatedEvents: unknown[] = []
            const commandEvents: unknown[] = []
            const onShelfUpdated = (e: Event) => shelfUpdatedEvents.push((e as CustomEvent).detail)
            const onCommand = (e: Event) => commandEvents.push((e as CustomEvent).detail)
            window.addEventListener('onelook:unidit-shelf-updated', onShelfUpdated)
            window.addEventListener('onelook:command', onCommand)

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'unidit-shelf-updated', payload: { action: 'pin', tier: 'pinned', itemId: 'shelf_vs_1' } },
            }))
            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'action', action: 'shelf-stage-external', payload: { docId: 'd1', nodeId: 'n1', label: 'Attr' } },
            }))

            expect(shelfUpdatedEvents).toHaveLength(1)
            expect(commandEvents).toEqual([
                { action: 'shelf-stage-external', payload: { docId: 'd1', nodeId: 'n1', label: 'Attr' } },
            ])

            window.removeEventListener('onelook:unidit-shelf-updated', onShelfUpdated)
            window.removeEventListener('onelook:command', onCommand)
        } finally {
            delete (globalThis as { __onelookVsCodeApi?: unknown }).__onelookVsCodeApi
            if (!hadWindow) {
                delete (globalThis as { window?: unknown }).window
            } else {
                ;(globalThis as { window?: unknown }).window = origWindow
            }
        }
    })

    it('sidebar BottomPanel renders clean Chinese labels without colored Unicode emojis', () => {
        const sidebarSrc = fs.readFileSync(path.resolve(__dirname, '../src/sidebar/main.ts'), 'utf8')
        const emojiRe = /\p{Extended_Pictographic}/u
        expect(emojiRe.test(sidebarSrc)).toBe(false)
        expect(sidebarSrc).toContain('当前缓存槽位')
        expect(sidebarSrc).toContain('暂无收集的节点块')
        expect(sidebarSrc).toContain("button('固定', 'shelf-pin'")
        expect(sidebarSrc).toContain('Unidit 长期缓存 (关闭 VSCode 不丢失)')
        expect(sidebarSrc).toContain("button('使用', 'shelf-activate-pinned'")
        expect(sidebarSrc).toContain("button('取消固定', 'shelf-unpin'")
    })
})
