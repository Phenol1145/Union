import * as assert from 'node:assert'
import * as http from 'node:http'
import { describe, it } from 'node:test'
import type { UniditClusterGroup, UniditShelfItem } from '@uni/gateway-client'
import { UniditBindingManager } from '../src/bindings/manager'
import {
    buildExtractInputFromShelfItem,
    buildPinnedShelfNodes,
} from '../src/bindings/pinnedShelfView'
import {
    clearShelf,
    disposeGatewayClient,
    listShelf,
    normalizeUniditServerEvent,
    pinShelf,
    removeShelf,
    setServerUrl,
    stageShelf,
    subscribeUniditEvents,
    type UniditSubscribedEvent,
} from '../src/gateway'

function makeShelfItem(overrides: Partial<UniditShelfItem> = {}): UniditShelfItem {
    return {
        id: 'shelf_01',
        tier: 'current',
        kind: 'unimap.node',
        label: 'Attribute',
        pointerId: null,
        docId: 'doc_1',
        docName: 'CoreOntology',
        nodeId: 'n_attr',
        relPath: 'maps/ontology.um',
        scope: 'node',
        nodeCount: null,
        previewText: '- Attribute\n  - type: string',
        meta: {},
        createdAt: 1000,
        updatedAt: 2000,
        ...overrides,
    }
}

describe('Module 3: Long-Term Sidecar Cache & Shelf (Track 2A)', () => {
    describe('buildPinnedShelfNodes', () => {
        it('builds pinned and current groups with expected labels, descriptions, tooltips, and contextValues', () => {
            const pinned = makeShelfItem({
                id: 'shelf_pin_1',
                tier: 'pinned',
                label: 'Attribute',
                docName: 'DomainModel',
                previewText: 'Attribute subtree preview',
            })
            const current = makeShelfItem({
                id: 'shelf_cur_1',
                tier: 'current',
                label: 'verifyToken',
                kind: 'code.function',
                docName: null,
                relPath: 'src/auth.ts',
                docId: null,
                nodeId: null,
                pointerId: 'ptr:fn_verify',
                previewText: 'export function verifyToken() {}',
            })

            const groups = buildPinnedShelfNodes([pinned], [current], true)
            assert.strictEqual(groups.length, 2)

            assert.strictEqual(groups[0].kind, 'group-pinned')
            assert.strictEqual(groups[0].label, 'Pinned')
            assert.strictEqual(groups[0].description, '1')
            assert.strictEqual(groups[0].icon, 'pin')
            assert.strictEqual(groups[0].children.length, 1)

            const pinnedChild = groups[0].children[0]
            assert.strictEqual(pinnedChild.kind, 'shelf-item')
            if (pinnedChild.kind === 'shelf-item') {
                assert.strictEqual(pinnedChild.label, 'Attribute')
                assert.strictEqual(pinnedChild.description, 'DomainModel')
                assert.strictEqual(pinnedChild.contextValue, 'shelf:pinned')
                assert.strictEqual(pinnedChild.icon, 'pin')
                assert.match(pinnedChild.tooltip, /Attribute \[pinned\]/)
                assert.match(pinnedChild.tooltip, /Attribute subtree preview/)
            }

            assert.strictEqual(groups[1].kind, 'group-current')
            assert.strictEqual(groups[1].label, 'Session')
            assert.strictEqual(groups[1].description, '1')
            assert.strictEqual(groups[1].icon, 'layers')
            assert.strictEqual(groups[1].children.length, 1)

            const currentChild = groups[1].children[0]
            assert.strictEqual(currentChild.kind, 'shelf-item')
            if (currentChild.kind === 'shelf-item') {
                assert.strictEqual(currentChild.label, 'verifyToken')
                assert.strictEqual(currentChild.description, 'code.function')
                assert.strictEqual(currentChild.contextValue, 'shelf:current')
                assert.strictEqual(currentChild.icon, 'layers')
            }
        })

        it('renders online empty placeholders and offline placeholders cleanly', () => {
            const onlineEmpty = buildPinnedShelfNodes([], [], true)
            assert.strictEqual(onlineEmpty[0].description, '0')
            assert.strictEqual(onlineEmpty[0].children[0].kind, 'shelf-placeholder')
            assert.strictEqual(onlineEmpty[0].children[0].label, 'No pinned items')
            assert.strictEqual(onlineEmpty[1].children[0].label, 'Nothing staged')

            const offlineEmpty = buildPinnedShelfNodes([], [], false)
            assert.strictEqual(offlineEmpty[0].description, 'offline')
            assert.strictEqual(offlineEmpty[1].description, 'offline')
            assert.strictEqual(offlineEmpty[0].children[0].label, 'Refresh to reconnect')
            assert.strictEqual(offlineEmpty[1].children[0].label, 'Refresh to reconnect')
        })
    })

    describe('buildExtractInputFromShelfItem', () => {
        it('resolves pointerId, relPath+nodeId, and docId+nodeId via cluster lookup or alias fallback', () => {
            const withPtr = makeShelfItem({ pointerId: 'ptr:abc', relPath: 'docs/a.md', nodeId: null })
            assert.deepStrictEqual(buildExtractInputFromShelfItem(withPtr, '.md'), {
                pointerId: 'ptr:abc',
                targetSyntax: '.md',
            })

            const withRelAndNode = makeShelfItem({ pointerId: null, relPath: 'maps/m.um', nodeId: 'n1' })
            assert.deepStrictEqual(buildExtractInputFromShelfItem(withRelAndNode, '.md'), {
                vaultRelPath: 'maps/m.um',
                nodeId: 'n1',
                targetSyntax: '.md',
            })

            const clusters: UniditClusterGroup[] = [
                {
                    rootKey: 'doc_cluster:n_attr',
                    size: 1,
                    members: [
                        {
                            key: 'doc_cluster:n_attr',
                            docId: 'doc_cluster',
                            nodeId: 'n_attr',
                            relPath: 'maps/cluster.um',
                            docName: 'ClusterMap',
                            text: 'Attribute',
                            isRef: false,
                        },
                    ],
                },
            ]
            const docOnlyWithCluster = makeShelfItem({
                pointerId: null,
                relPath: null,
                docId: 'doc_cluster',
                nodeId: 'n_attr',
            })
            assert.deepStrictEqual(
                buildExtractInputFromShelfItem(docOnlyWithCluster, '.md', clusters),
                {
                    vaultRelPath: 'maps/cluster.um',
                    nodeId: 'n_attr',
                    targetSyntax: '.md',
                },
            )

            const docOnlyFallback = makeShelfItem({
                pointerId: null,
                relPath: null,
                docId: 'doc_missing',
                nodeId: 'n_9',
            })
            assert.deepStrictEqual(buildExtractInputFromShelfItem(docOnlyFallback, '.um', clusters), {
                idOrAlias: 'unidit://um/doc_missing#n_9',
                nodeId: 'n_9',
                targetSyntax: '.um',
            })

            const withMetaRange = makeShelfItem({
                pointerId: null,
                relPath: 'src/app.ts',
                nodeId: null,
                meta: { startLine: 10, endLine: 20, symbol: 'App#run' },
            })
            assert.deepStrictEqual(buildExtractInputFromShelfItem(withMetaRange, '.ts'), {
                vaultRelPath: 'src/app.ts',
                symbol: 'App#run',
                startLine: 10,
                endLine: 20,
                targetSyntax: '.ts',
            })
        })
    })

    describe('UniditBindingManager shelf hydration', () => {
        it('separates pinned and current shelf items on refreshAll()', async () => {
            const pinned = makeShelfItem({ id: 's_pin', tier: 'pinned', label: 'Attribute' })
            const current = makeShelfItem({ id: 's_cur', tier: 'current', label: 'TempNode' })
            let requestedTier: string | undefined

            const mgr = new UniditBindingManager({
                vaultInfo: async () => ({
                    root: '/vault',
                    workspaceRoot: '/ws',
                    name: 'demo',
                    initialized: true,
                    mapCount: 1,
                }),
                listBindings: async () => [],
                checkStale: async () => ({
                    checkedCount: 0,
                    staleCount: 0,
                    conflictCount: 0,
                    cleanCount: 0,
                    pinnedCount: 0,
                    entries: [],
                }),
                listClusters: async () => [],
                listShelf: async params => {
                    requestedTier = params?.tier
                    return [pinned, current]
                },
            })

            await mgr.refreshAll()
            assert.strictEqual(requestedTier, 'all')
            assert.strictEqual(mgr.isOnline(), true)
            assert.deepStrictEqual(mgr.getPinnedShelfItems().map(i => i.id), ['s_pin'])
            assert.deepStrictEqual(mgr.getCurrentShelfItems().map(i => i.id), ['s_cur'])
            mgr.dispose()
        })
    })

    describe('gateway.ts shelf RPCs & unidit.shelf.updated WS event', () => {
        it('routes listShelf, stageShelf, pinShelf, removeShelf, and clearShelf over HTTP RPC', async () => {
            const calls: Array<{ ns: string; method: string; params: Record<string, unknown> }> = []
            const sampleCurrent = makeShelfItem({ id: 'shelf_1', tier: 'current' })
            const samplePinned = makeShelfItem({ id: 'shelf_1', tier: 'pinned' })

            const server = http.createServer((req, res) => {
                const chunks: Buffer[] = []
                req.on('data', c => chunks.push(c))
                req.on('end', () => {
                    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                        id: string
                        ns: string
                        method: string
                        params?: Record<string, unknown>
                    }
                    calls.push({ ns: body.ns, method: body.method, params: body.params ?? {} })

                    const resultByMethod: Record<string, unknown> = {
                        listShelf: [samplePinned, sampleCurrent],
                        stageShelf: { item: sampleCurrent, created: true },
                        pinShelf: { item: samplePinned },
                        removeShelf: { removed: true, id: 'shelf_1' },
                        clearShelf: { removedCount: 1, tier: 'current' },
                    }

                    res.writeHead(200, { 'Content-Type': 'application/json' })
                    res.end(
                        JSON.stringify({
                            id: body.id,
                            ns: body.ns,
                            method: body.method,
                            ok: true,
                            result: resultByMethod[body.method],
                            durationMs: 1,
                        }),
                    )
                })
            })

            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address() as { port: number }
            setServerUrl(`http://127.0.0.1:${addr.port}`)

            try {
                const listed = await listShelf({ tier: 'all' })
                assert.strictEqual(listed.length, 2)

                const staged = await stageShelf({
                    kind: 'unimap.node',
                    label: 'Attribute',
                    docId: 'doc_1',
                    nodeId: 'n_attr',
                })
                assert.strictEqual(staged.created, true)
                assert.strictEqual(staged.item.id, 'shelf_1')

                const pinnedRes = await pinShelf({ id: 'shelf_1', pinned: true })
                assert.strictEqual(pinnedRes.item.tier, 'pinned')

                const removedRes = await removeShelf({ id: 'shelf_1' })
                assert.strictEqual(removedRes.removed, true)

                const clearedRes = await clearShelf({ tier: 'current' })
                assert.strictEqual(clearedRes.removedCount, 1)

                assert.deepStrictEqual(
                    calls.map(c => `${c.ns}.${c.method}`),
                    [
                        'unidit.listShelf',
                        'unidit.stageShelf',
                        'unidit.pinShelf',
                        'unidit.removeShelf',
                        'unidit.clearShelf',
                    ],
                )
            } finally {
                disposeGatewayClient()
                setServerUrl('')
                await new Promise<void>(resolve => server.close(() => resolve()))
            }
        })

        it('normalizes and subscribes to unidit.shelf.updated events', () => {
            const listeners = new Set<(ev: any) => void>()
            const fakeClient = {
                onEvent: (fn: (ev: any) => void) => {
                    listeners.add(fn)
                    return () => listeners.delete(fn)
                },
            }

            const received: UniditSubscribedEvent[] = []
            const off = subscribeUniditEvents(ev => received.push(ev), fakeClient as any)

            for (const fn of listeners) {
                fn({
                    type: 'unidit.shelf.updated',
                    payload: {
                        action: 'pin',
                        tier: 'pinned',
                        itemId: 'shelf_1',
                    },
                    ts: 100,
                })
            }

            assert.strictEqual(received.length, 1)
            assert.strictEqual(received[0].type, 'unidit.shelf.updated')
            if (received[0].type === 'unidit.shelf.updated') {
                assert.strictEqual(received[0].payload.action, 'pin')
                assert.strictEqual(received[0].payload.tier, 'pinned')
                assert.strictEqual(received[0].payload.itemId, 'shelf_1')
            }

            const direct = normalizeUniditServerEvent({
                type: 'unidit.shelf.updated',
                payload: { action: 'stage', tier: 'current', itemId: 'shelf_2' },
                ts: 200,
            })
            assert.strictEqual(direct?.type, 'unidit.shelf.updated')

            off()
            assert.strictEqual(listeners.size, 0)
        })
    })
})
