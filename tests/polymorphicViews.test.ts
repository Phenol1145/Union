import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMindMapDocument, createMindMapNode, type MindMapNode, type NodeData } from '@uni/unimap-engine'
import {
    _resetGatewayStateForTest,
    configureGateway,
    getProductInfoRpc,
    listPointerProjectionsRpc,
    type GatewayHealthInfo,
    type PointerProjectionResult,
    type ProductBakeResult,
    type ProductInfoResult,
} from '@/services/gatewayVol'
import { _resetVsCodeStateForTest, vscodeVol } from '@/services/vscodeVol'
import {
    _resetPolymorphicViewsForTest,
    bakeDocumentToProduct,
    bakePointerToProduct,
    ensureNodeProjection,
    getNodeProjectionState,
    getProductInfo,
    getProjectionCacheKey,
    isPointerRefNode,
    listPointerProjections,
    projectionCache,
    switchNodeProjection,
} from '@/services/polymorphicViews'

function makePointerNode(overrides: Partial<MindMapNode> = {}): MindMapNode {
    return createMindMapNode({
        id: 'ptr-node-1',
        text: 'Original Material Title',
        data: {
            note: 'Keep this material note intact',
            pointerRef: {
                pointerId: 'ptr_01JTESTPOINTER001',
                alias: 'vault://notes/spec.md',
                projection: 'card',
                params: { b: 2, a: 1 },
            },
        },
        ...overrides,
    })
}

function makeProjectionResult(
    pointerId: string,
    projection: PointerProjectionResult['projection'],
): PointerProjectionResult {
    return {
        pointerId,
        kind: 'vault.file',
        label: 'Spec Document',
        canonicalHash: 'abc123def456',
        projection,
        availableProjections: ['badge', 'card', 'tree', 'table', 'markdown'],
        summaryText: `Summary for ${pointerId} (${projection})`,
        markdown: `# Spec Document\n\nProjected as ${projection}`,
        payload: projection === 'table'
            ? { columns: ['key', 'val'], rows: [['kind', 'vault.file']], totalRows: 1 }
            : { id: pointerId, kind: 'vault.file', label: 'Spec Document', memberCount: 3 },
        resolvedAt: 1700000000000,
    }
}

describe('polymorphicViews service (Transition State & Bake-to-Product)', () => {
    beforeEach(() => {
        _resetPolymorphicViewsForTest()
        _resetGatewayStateForTest()
        _resetVsCodeStateForTest()
        delete (globalThis as Record<string, unknown>).acquireVsCodeApi
        delete (globalThis as Record<string, unknown>).__onelookVsCodeApi
    })

    afterEach(() => {
        vi.restoreAllMocks()
        _resetPolymorphicViewsForTest()
        _resetGatewayStateForTest()
        _resetVsCodeStateForTest()
    })

    it('detects pointerRef nodes and builds deterministic cache keys', () => {
        const ptrNode = makePointerNode()
        const plainNode = createMindMapNode({ id: 'plain-1', text: 'Plain' })

        expect(isPointerRefNode(ptrNode)).toBe(true)
        expect(isPointerRefNode(plainNode)).toBe(false)
        expect(isPointerRefNode(null)).toBe(false)

        const k1 = getProjectionCacheKey({
            pointerId: 'ptr_1',
            projection: 'card',
            params: { z: true, a: { y: 2, x: 1 } },
        })
        const k2 = getProjectionCacheKey({
            pointerId: 'ptr_1',
            projection: 'card',
            params: { a: { x: 1, y: 2 }, z: true },
        })
        expect(k1).toBe(k2)

        const health: GatewayHealthInfo = {
            ok: true,
            workspaceRoot: '/tmp/ws',
            productRoot: '/tmp/ws/.unimap-products',
        }
        expect(health.workspaceRoot).toBe('/tmp/ws')
        expect(health.productRoot).toBe('/tmp/ws/.unimap-products')
    })

    it('fetches, caches, deduplicates, and force-refreshes projections via gatewayVol', async () => {
        let rpcCalls = 0
        const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
            rpcCalls += 1
            const body = JSON.parse(String(init?.body ?? '{}')) as {
                ns: string
                method: string
                params: Record<string, unknown>
            }
            if (body.ns === 'pointer' && body.method === 'project') {
                const res = makeProjectionResult(
                    String(body.params.idOrAlias),
                    (body.params.projection as PointerProjectionResult['projection']) ?? 'card',
                )
                return new Response(JSON.stringify({ ok: true, result: res }), { status: 200 })
            }
            if (body.ns === 'pointer' && body.method === 'listProjections') {
                return new Response(
                    JSON.stringify({
                        ok: true,
                        result: {
                            pointerId: String(body.params.idOrAlias),
                            kind: 'vault.file',
                            label: 'Spec Document',
                            defaultProjection: 'card',
                            available: ['badge', 'card', 'markdown'],
                        },
                    }),
                    { status: 200 },
                )
            }
            if (body.ns === 'product' && body.method === 'info') {
                const info: ProductInfoResult = {
                    workspaceRoot: '/vault/ws',
                    vaultRoot: '/vault/ws',
                    productRoot: '/vault/products',
                    exists: true,
                    artifactCount: 4,
                }
                return new Response(JSON.stringify({ ok: true, result: info }), { status: 200 })
            }
            return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'nope' } }), { status: 404 })
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: mockFetch as unknown as typeof fetch })

        const node = makePointerNode()
        const [first, second] = await Promise.all([
            ensureNodeProjection(node),
            ensureNodeProjection(node),
        ])

        expect(rpcCalls).toBe(1)
        expect(first?.status).toBe('ready')
        expect(second?.result?.projection).toBe('card')
        expect(getNodeProjectionState(node)?.result?.label).toBe('Spec Document')

        // Cache hit without force
        await ensureNodeProjection(node)
        expect(rpcCalls).toBe(1)

        // Force refresh triggers new RPC
        await ensureNodeProjection(node, true)
        expect(rpcCalls).toBe(2)

        const avail = await listPointerProjectionsRpc('ptr_01JTESTPOINTER001')
        expect(avail.available).toContain('card')

        const info = await getProductInfoRpc()
        expect(info.productRoot).toBe('/vault/products')

        // Node Material & Transition State remain free of cached rendered HTML/markdown
        expect(node.text).toBe('Original Material Title')
        expect(node.data?.note).toBe('Keep this material note intact')
        expect(JSON.stringify(node)).not.toContain('Projected as card')
        expect(Object.keys(projectionCache.value).length).toBe(1)
    })

    it('records error state gracefully when gateway projection fails', async () => {
        const failFetch = vi.fn(async () => {
            throw new Error('connect ECONNREFUSED')
        })
        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: failFetch as unknown as typeof fetch })

        const node = makePointerNode()
        const state = await ensureNodeProjection(node)

        expect(state?.status).toBe('error')
        expect(state?.error).toContain('ECONNREFUSED')
        expect(node.text).toBe('Original Material Title')
    })

    it('switchNodeProjection mutates only pointerRef.projection and preserves underlying Material', () => {
        const node = makePointerNode()
        let updatedData: Partial<NodeData> | null = null

        const nextSpec = switchNodeProjection(node, 'table', (_id, data) => {
            updatedData = data
            node.data = { ...(node.data ?? {}), ...data }
        })

        expect(nextSpec).toEqual({
            pointerId: 'ptr_01JTESTPOINTER001',
            alias: 'vault://notes/spec.md',
            projection: 'table',
            params: { b: 2, a: 1 },
        })
        expect(updatedData).toEqual({ pointerRef: nextSpec })
        expect(node.data?.pointerRef?.projection).toBe('table')
        expect(node.text).toBe('Original Material Title')
        expect(node.data?.note).toBe('Keep this material note intact')
    })

    it('routes projection and bake calls through vscodeVol when VSCode host is active', async () => {
        const rpcCalls: Array<{ op: string; args?: Record<string, unknown> }> = []
        const listeners: Array<(ev: MessageEvent) => void> = []

        ;(globalThis as Record<string, unknown>).window = {
            addEventListener: (_type: string, fn: (ev: MessageEvent) => void) => {
                listeners.push(fn)
            },
            dispatchEvent: () => true,
        }

        const replyFromHost = (id: number, result: unknown) => {
            for (const fn of listeners) {
                fn({ data: { __onelookRpc: true, id, ok: true, result } } as MessageEvent)
            }
        }

        ;(globalThis as Record<string, unknown>).__onelookVsCodeApi = {
            postMessage: (msg: { __onelookRpc?: boolean; id: number; op: string; args?: Record<string, unknown> }) => {
                if (!msg.__onelookRpc) return
                rpcCalls.push({ op: msg.op, args: msg.args })
                queueMicrotask(() => {
                    if (msg.op === 'config') {
                        replyFromHost(msg.id, { ok: true, vol: 'TestVault' })
                    } else if (msg.op === 'init') {
                        replyFromHost(msg.id, { mode: 'panel', inVault: true })
                    } else if (msg.op === 'pointer.project') {
                        replyFromHost(
                            msg.id,
                            makeProjectionResult(String(msg.args?.idOrAlias), (msg.args?.projection as PointerProjectionResult['projection']) ?? 'card'),
                        )
                    } else if (msg.op === 'pointer.listProjections') {
                        replyFromHost(msg.id, {
                            pointerId: String(msg.args?.idOrAlias),
                            kind: 'vault.file',
                            label: 'Spec Document',
                            defaultProjection: 'card',
                            available: ['badge', 'card', 'markdown'],
                        })
                    } else if (msg.op === 'product.info') {
                        replyFromHost(msg.id, {
                            workspaceRoot: '/ws',
                            vaultRoot: '/ws',
                            productRoot: '/ws/products',
                            exists: true,
                            artifactCount: 2,
                        })
                    } else if (msg.op === 'product.bake') {
                        const outRelPath = msg.args?.targetType === 'pointer' ? 'spec-ptr.md' : 'doc-baked.md'
                        const res: ProductBakeResult = {
                            content: '# Baked Content',
                            outRelPath,
                            absPath: `/ws/products/${outRelPath}`,
                            manifest: {
                                workspaceRoot: '/ws',
                                productRoot: '/ws/products',
                                outRelPath,
                                absPath: `/ws/products/${outRelPath}`,
                                format: (msg.args?.format as ProductBakeResult['manifest']['format']) ?? 'markdown',
                                sourceType: msg.args?.targetType as 'pointer' | 'unimap_doc',
                                sourceId: String(msg.args?.idOrAlias ?? 'doc-1'),
                                canonicalHash: 'hash-1',
                                resolvedRefsCount: 1,
                                bakedAt: 1700000001000,
                                contentHash: 'sha256-1',
                            },
                        }
                        replyFromHost(msg.id, res)
                    }
                })
            },
        }

        const active = await vscodeVol.probe()
        expect(active).toBe(true)

        const node = makePointerNode()
        const state = await ensureNodeProjection(node)
        expect(state?.status).toBe('ready')
        expect(state?.result?.projection).toBe('card')

        const avail = await listPointerProjections('ptr_01JTESTPOINTER001')
        expect(avail.defaultProjection).toBe('card')

        const prodInfo = await getProductInfo()
        expect(prodInfo.productRoot).toBe('/ws/products')

        const doc = createMindMapDocument({
            id: 'doc-bake-1',
            name: 'BakedMap',
            root: createMindMapNode({ id: 'root-1', text: 'Root', children: [node] }),
        })
        const bakedDoc = await bakeDocumentToProduct(doc, { format: 'markdown', writeManifest: true })
        expect(bakedDoc.outRelPath).toBe('doc-baked.md')
        expect(bakedDoc.absPath).toBe('/ws/products/doc-baked.md')
        expect(bakedDoc.manifest.productRoot).toBe('/ws/products')

        const bakedPtr = await bakePointerToProduct('ptr_01JTESTPOINTER001', { projection: 'card', format: 'markdown' })
        expect(bakedPtr.outRelPath).toBe('spec-ptr.md')
        expect(bakedPtr.absPath).toBe('/ws/products/spec-ptr.md')

        const ops = rpcCalls.map(c => c.op)
        expect(ops).toContain('pointer.project')
        expect(ops).toContain('pointer.listProjections')
        expect(ops).toContain('product.info')
        expect(ops).toContain('product.bake')
    })
})
