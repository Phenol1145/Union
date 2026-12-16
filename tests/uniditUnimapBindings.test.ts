import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMindMapDocument, createMindMapNode, type MindMapDocument } from '@uni/unimap-engine'
import {
    _resetGatewayStateForTest,
    configureGateway,
    gatewayVol,
    type UniditBindingRecord,
    type UniditClusterGroup,
    type UniditDetachResult,
    type UniditPropagateUnimapResult,
    type UniditSyncResult,
} from '@/services/gatewayVol'
import { _resetVsCodeStateForTest, vscodeVol } from '@/services/vscodeVol'
import {
    _resetUniditBindingsForTest,
    checkUniditStale,
    detachRefBinding,
    getNodeBindingInfo,
    listUniditBindings,
    listUniditClusters,
    refreshUniditBindingsForDoc,
    setRefBindingPolicy,
    syncRefBinding,
    uniditBindingsState,
} from '@/services/uniditBindings'
import { documentService } from '@/services/db'
import { syncVaultReferences } from '@/services/vault'

function makeSampleDocs(): { srcDoc: MindMapDocument; dstDoc: MindMapDocument } {
    const srcNode = createMindMapNode({
        id: 'node-src-1',
        text: 'Updated Authoritative Title',
        data: { note: 'Authoritative note' },
    })
    const srcDoc = createMindMapDocument({
        id: 'doc-src',
        name: 'SourceMap',
        root: createMindMapNode({
            id: 'root-src',
            text: 'SourceMap',
            children: [srcNode],
        }),
    })

    const dstRefNode = createMindMapNode({
        id: 'node-dst-1',
        text: 'Old Mirror Title',
        data: {
            ref: { docId: 'doc-src', nodeId: 'node-src-1', docName: 'SourceMap' },
            note: 'Old note',
        },
    })
    const dstDoc = createMindMapDocument({
        id: 'doc-dst',
        name: 'TargetMap',
        root: createMindMapNode({
            id: 'root-dst',
            text: 'TargetMap',
            children: [dstRefNode],
        }),
    })

    return { srcDoc, dstDoc }
}

function makeBindingRecord(overrides: Partial<UniditBindingRecord> = {}): UniditBindingRecord {
    return {
        id: 'umref:doc-src:node-src-1::doc-dst:node-dst-1',
        pointerId: 'ptr_bind_1',
        srcPointerId: 'ptr_src_1',
        srcKind: 'unimap.node',
        dstFilePointerId: 'ptr_file_dst',
        dstRelPath: 'TargetMap.um',
        dstSyntax: '.um',
        anchorMode: 'semantic',
        anchorSpec: {
            kind: 'unimap_node',
            path: 'TargetMap.um',
            docId: 'doc-dst',
            nodeId: 'node-dst-1',
        },
        projection: 'unimap.node',
        projectionParams: {
            srcDocId: 'doc-src',
            srcNodeId: 'node-src-1',
            dstDocId: 'doc-dst',
            dstNodeId: 'node-dst-1',
        },
        policy: 'two-way-lens',
        status: 'clean',
        srcCanonicalHash: 'hash-src-1',
        dstCanonicalHash: 'hash-dst-1',
        snapshotId: 'snap-1',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        ...overrides,
    }
}

function makeClusterGroup(binding: UniditBindingRecord): UniditClusterGroup {
    return {
        rootKey: 'doc-dst:node-dst-1',
        size: 2,
        members: [
            {
                key: 'doc-dst:node-dst-1',
                docId: 'doc-dst',
                nodeId: 'node-dst-1',
                relPath: 'TargetMap.um',
                docName: 'TargetMap',
                text: 'Updated Authoritative Title',
                isRef: true,
                ref: { docId: 'doc-src', nodeId: 'node-src-1', docName: 'SourceMap' },
                bindingId: binding.id,
                policy: binding.policy,
                status: binding.status,
            },
            {
                key: 'doc-src:node-src-1',
                docId: 'doc-src',
                nodeId: 'node-src-1',
                relPath: 'SourceMap.um',
                docName: 'SourceMap',
                text: 'Updated Authoritative Title',
                isRef: false,
            },
        ],
    }
}

describe('Unidit Unimap bindings integration (Track 2B)', () => {
    beforeEach(() => {
        _resetUniditBindingsForTest()
        _resetGatewayStateForTest()
        _resetVsCodeStateForTest()
        delete (globalThis as Record<string, unknown>).acquireVsCodeApi
        delete (globalThis as Record<string, unknown>).__onelookVsCodeApi
    })

    afterEach(() => {
        vi.restoreAllMocks()
        _resetUniditBindingsForTest()
        _resetGatewayStateForTest()
        _resetVsCodeStateForTest()
    })

    it('delegates syncVaultReferences to unidit.propagateUnimap when Gateway RPC is online and skips redundant fanOutClusters', async () => {
        const { srcDoc, dstDoc } = makeSampleDocs()
        const binding = makeBindingRecord({ policy: 'one-way-manual', status: 'stale' })
        const cluster = makeClusterGroup(binding)
        const rpcCalls: Array<{ ns: string; method: string; params: Record<string, unknown> }> = []

        const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
            if (url.endsWith('/health')) {
                return new Response(
                    JSON.stringify({ ok: true, service: 'uniengine', version: '0.1.0', vaultName: 'Vault' }),
                    { status: 200 },
                )
            }
            const body = JSON.parse(String(init?.body ?? '{}')) as {
                ns: string
                method: string
                params: Record<string, unknown>
            }
            rpcCalls.push({ ns: body.ns, method: body.method, params: body.params })

            if (body.ns === 'unidit' && body.method === 'propagateUnimap') {
                const res: UniditPropagateUnimapResult = {
                    authorDocId: 'doc-src',
                    authorFile: 'SourceMap.um',
                    dryRun: false,
                    clustersEvaluated: 1,
                    updatedFiles: [],
                    updatedNodeCount: 0,
                    staleBindings: [binding.id],
                    skippedPinnedCount: 0,
                    skippedDetachedCount: 0,
                    docNameSyncedFiles: [],
                }
                return new Response(JSON.stringify({ ok: true, result: res }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'listBindings') {
                return new Response(JSON.stringify({ ok: true, result: [binding] }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'listClusters') {
                return new Response(JSON.stringify({ ok: true, result: [cluster] }), { status: 200 })
            }
            return new Response(
                JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'unexpected rpc' } }),
                { status: 404 },
            )
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: mockFetch as unknown as typeof fetch })
        expect(await gatewayVol.probe()).toBe(true)

        const getAllSpy = vi.spyOn(documentService, 'getAll').mockResolvedValue([srcDoc, dstDoc])
        const saveSpy = vi.spyOn(documentService, 'save').mockResolvedValue(undefined)

        await syncVaultReferences(srcDoc)

        expect(getAllSpy).toHaveBeenCalledTimes(1)
        expect(saveSpy).not.toHaveBeenCalled()
        expect(dstDoc.root.children[0]!.text).toBe('Old Mirror Title')

        expect(rpcCalls.map(c => `${c.ns}.${c.method}`)).toEqual([
            'unidit.propagateUnimap',
            'unidit.listBindings',
            'unidit.listClusters',
        ])
        expect(rpcCalls[0]!.params).toEqual({ docId: 'doc-src' })

        const dstInfo = getNodeBindingInfo('doc-dst', 'node-dst-1')
        expect(dstInfo.directBinding?.id).toBe(binding.id)
        expect(dstInfo.status).toBe('stale')
        expect(dstInfo.policy).toBe('one-way-manual')
        expect(dstInfo.cluster?.size).toBe(2)

        const srcInfo = getNodeBindingInfo('doc-src', 'node-src-1')
        expect(srcInfo.bindings).toHaveLength(1)
        expect(srcInfo.bindings[0]!.id).toBe(binding.id)
    })

    it('falls back cleanly to local fanOutClusters when Gateway RPC is unreachable or throws network error', async () => {
        const { srcDoc, dstDoc } = makeSampleDocs()

        const failingFetch = vi.fn(async () => {
            throw new Error('connect ECONNREFUSED 127.0.0.1:47290')
        })
        configureGateway({
            url: 'http://127.0.0.1:47290',
            persist: false,
            fetchFn: failingFetch as unknown as typeof fetch,
        })

        vi.spyOn(documentService, 'getAll').mockResolvedValue([srcDoc, dstDoc])
        const saveSpy = vi.spyOn(documentService, 'save').mockResolvedValue(undefined)

        await syncVaultReferences(srcDoc)

        expect(failingFetch).toHaveBeenCalledTimes(1)
        expect(saveSpy).toHaveBeenCalledTimes(1)
        expect(saveSpy).toHaveBeenCalledWith(dstDoc)
        expect(dstDoc.root.children[0]!.text).toBe('Updated Authoritative Title')
        expect(dstDoc.root.children[0]!.data?.note).toBe('Authoritative note')
    })

    it('routes updatePolicy, sync, detach, listBindings, listClusters, and checkStale cleanly via gatewayVol and vscodeVol', async () => {
        const bindingClean = makeBindingRecord()
        const bindingManual = makeBindingRecord({ policy: 'one-way-manual', status: 'stale' })
        const bindingDetached = makeBindingRecord({ policy: 'one-way-manual', status: 'detached' })
        const gwCalls: Array<{ ns: string; method: string; params: Record<string, unknown> }> = []

        const gwFetch = vi.fn(async (_url: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as {
                ns: string
                method: string
                params: Record<string, unknown>
            }
            gwCalls.push({ ns: body.ns, method: body.method, params: body.params })

            if (body.ns === 'unidit' && body.method === 'listBindings') {
                return new Response(JSON.stringify({ ok: true, result: [bindingClean] }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'listClusters') {
                return new Response(JSON.stringify({ ok: true, result: [makeClusterGroup(bindingClean)] }), {
                    status: 200,
                })
            }
            if (body.ns === 'unidit' && body.method === 'updatePolicy') {
                return new Response(JSON.stringify({ ok: true, result: bindingManual }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'sync') {
                const syncRes: UniditSyncResult = {
                    dryRun: false,
                    syncedCount: 1,
                    skippedCount: 0,
                    conflictCount: 0,
                    items: [
                        {
                            bindingId: bindingManual.id,
                            dstRelPath: 'TargetMap.um',
                            status: 'clean',
                            changed: true,
                            previousHash: 'h1',
                            nextHash: 'h2',
                            nextText: 'Updated Authoritative Title',
                        },
                    ],
                }
                return new Response(JSON.stringify({ ok: true, result: syncRes }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'detach') {
                const detachRes: UniditDetachResult = {
                    binding: bindingDetached,
                    dstRelPath: 'TargetMap.um',
                    strippedMarkersCount: 0,
                }
                return new Response(JSON.stringify({ ok: true, result: detachRes }), { status: 200 })
            }
            if (body.ns === 'unidit' && body.method === 'checkStale') {
                return new Response(
                    JSON.stringify({
                        ok: true,
                        result: {
                            checkedCount: 1,
                            staleCount: 0,
                            conflictCount: 0,
                            cleanCount: 1,
                            pinnedCount: 0,
                            entries: [],
                        },
                    }),
                    { status: 200 },
                )
            }
            return new Response(
                JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_FOUND', message: 'unexpected' } }),
                { status: 404 },
            )
        })

        configureGateway({ url: 'http://127.0.0.1:47290', persist: false, fetchFn: gwFetch as unknown as typeof fetch })

        expect(await refreshUniditBindingsForDoc('doc-dst')).toBe(true)
        expect(getNodeBindingInfo('doc-dst', 'node-dst-1').policy).toBe('two-way-lens')

        const updatedPolicy = await setRefBindingPolicy(bindingClean.id, 'one-way-manual')
        expect(updatedPolicy.policy).toBe('one-way-manual')
        expect(uniditBindingsState.bindingsById[bindingClean.id]?.policy).toBe('one-way-manual')

        const synced = await syncRefBinding(bindingClean.id)
        expect(synced.syncedCount).toBe(1)

        const stale = await checkUniditStale({ bindingId: bindingClean.id })
        expect(stale.cleanCount).toBe(1)

        const detached = await detachRefBinding(bindingClean.id)
        expect(detached.binding.status).toBe('detached')
        expect(getNodeBindingInfo('doc-dst', 'node-dst-1').status).toBe('detached')

        expect(gwCalls.map(c => `${c.ns}.${c.method}`)).toEqual([
            'unidit.listBindings',
            'unidit.listClusters',
            'unidit.updatePolicy',
            'unidit.sync',
            'unidit.listBindings',
            'unidit.listClusters',
            'unidit.checkStale',
            'unidit.detach',
        ])

        // Now switch to active VSCode host bridge and confirm routing goes through vscodeVol
        _resetUniditBindingsForTest()
        const vsCalls: Array<{ op: string; args?: Record<string, unknown> }> = []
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
                vsCalls.push({ op: msg.op, args: msg.args })
                queueMicrotask(() => {
                    if (msg.op === 'config') {
                        replyFromHost(msg.id, { ok: true, vol: 'TestVault' })
                    } else if (msg.op === 'init') {
                        replyFromHost(msg.id, { mode: 'panel', inVault: true })
                    } else if (msg.op === 'unidit.listBindings') {
                        replyFromHost(msg.id, [bindingClean])
                    } else if (msg.op === 'unidit.listClusters') {
                        replyFromHost(msg.id, [makeClusterGroup(bindingClean)])
                    } else if (msg.op === 'unidit.updatePolicy') {
                        replyFromHost(msg.id, { ...bindingClean, policy: msg.args?.policy })
                    } else if (msg.op === 'unidit.sync') {
                        replyFromHost(msg.id, {
                            dryRun: false,
                            syncedCount: 1,
                            skippedCount: 0,
                            conflictCount: 0,
                            items: [],
                        })
                    } else if (msg.op === 'unidit.detach') {
                        replyFromHost(msg.id, {
                            binding: bindingDetached,
                            dstRelPath: 'TargetMap.um',
                            strippedMarkersCount: 0,
                        })
                    }
                })
            },
        }

        expect(await vscodeVol.probe()).toBe(true)

        const vsBindings = await listUniditBindings({ includeDetached: true })
        expect(vsBindings).toHaveLength(1)
        const vsClusters = await listUniditClusters()
        expect(vsClusters).toHaveLength(1)
        const vsPol = await setRefBindingPolicy(bindingClean.id, 'pinned')
        expect(vsPol.policy).toBe('pinned')
        const vsSync = await syncRefBinding(bindingClean.id)
        expect(vsSync.syncedCount).toBe(1)
        const vsDetach = await detachRefBinding(bindingClean.id)
        expect(vsDetach.binding.status).toBe('detached')

        expect(vsCalls.map(c => c.op)).toEqual([
            'config',
            'init',
            'unidit.listBindings',
            'unidit.listClusters',
            'unidit.updatePolicy',
            'unidit.sync',
            'unidit.listBindings',
            'unidit.listClusters',
            'unidit.detach',
        ])
    })
})
