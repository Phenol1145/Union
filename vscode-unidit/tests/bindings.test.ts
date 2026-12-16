import * as assert from 'node:assert'
import * as http from 'node:http'
import { describe, it } from 'node:test'
import type { UniditBindingRecord } from '@uni/gateway-client'
import { buildCodeLensDescriptors } from '../src/bindings/codeLensProvider'
import { UniditBindingManager } from '../src/bindings/manager'
import { resolveBindingRange } from '../src/bindings/rangeResolver'
import {
    bind,
    checkStale,
    detach,
    disposeGatewayClient,
    exportSidecar,
    extract,
    listBindings,
    listClusters,
    normalizeUniditServerEvent,
    propagateUnimap,
    pushBack,
    setServerUrl,
    subscribeUniditEvents,
    sync,
    updatePolicy,
    type UniditSubscribedEvent,
} from '../src/gateway'

function makeBinding(overrides: Partial<UniditBindingRecord> = {}): UniditBindingRecord {
    return {
        id: 'b_test_1',
        pointerId: 'unidit://binding/b_test_1',
        srcPointerId: 'ptr:01SRC',
        srcKind: 'markdown.section',
        dstFilePointerId: 'ptr:01DST',
        dstRelPath: 'docs/out.md',
        dstSyntax: '.md',
        anchorMode: 'slot',
        anchorSpec: {
            kind: 'slot',
            slotId: 'slot-1',
            syntax: '.md',
        },
        projection: 'markdown',
        projectionParams: {},
        policy: 'two-way-lens',
        status: 'clean',
        srcCanonicalHash: 'hash_src',
        dstCanonicalHash: 'hash_dst',
        snapshotId: 'snap_1',
        createdAt: 1000,
        updatedAt: 1000,
        ...overrides,
    }
}

describe('Module 3: Cross-Product Bindings (Track 2A)', () => {
    describe('resolveBindingRange', () => {
        it('resolves HTML/Markdown Track 2 slot markers', () => {
            const doc = [
                '# Title',
                '',
                '<!-- unidit:slot slot-md-1 -->',
                'Synced content line 1',
                'Synced content line 2',
                '<!-- /unidit:slot -->',
                '',
                'Footer',
            ].join('\n')

            const range = resolveBindingRange(
                doc,
                makeBinding({
                    anchorSpec: { kind: 'slot', slotId: 'slot-md-1', syntax: '.md' },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 2, endLine: 5 })
        })

        it('resolves TS/JS Track 2 slot markers', () => {
            const doc = [
                'export const header = 1;',
                '/* @unidit:slot slot-ts-1 */',
                'export function syncedFn(): number {',
                '  return 42;',
                '}',
                '/* /@unidit:slot */',
            ].join('\n')

            const range = resolveBindingRange(
                doc,
                makeBinding({
                    dstSyntax: '.ts',
                    anchorSpec: { kind: 'slot', slotId: 'slot-ts-1', syntax: '.ts' },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 1, endLine: 5 })
        })

        it('resolves TeX Track 2 slot markers', () => {
            const doc = [
                '\\section{Intro}',
                '% @unidit:slot slot-tex-1',
                'Some \\textbf{LaTeX} body.',
                '% /@unidit:slot',
                '\\end{document}',
            ].join('\n')

            const range = resolveBindingRange(
                doc,
                makeBinding({
                    dstSyntax: '.tex',
                    anchorSpec: { kind: 'slot', slotId: 'slot-tex-1', syntax: '.tex' },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 1, endLine: 3 })
        })

        it('resolves Track 1 Markdown heading semantic anchor (ignoring fenced code blocks)', () => {
            const doc = [
                '# Overview',
                '```md',
                '## Methods',
                '```',
                '## Methods',
                '### Setup',
                'Line A',
                'Line B',
                '## Results',
                'Done',
            ].join('\n')

            const range = resolveBindingRange(
                doc,
                makeBinding({
                    anchorMode: 'semantic',
                    dstRelPath: 'docs/paper.md',
                    anchorSpec: {
                        kind: 'md_heading',
                        path: 'Methods > Setup',
                    },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 5, endLine: 7 })
        })

        it('resolves Track 1 AST symbol semantic anchor (Class#method)', () => {
            const doc = [
                'export class Engine {',
                '  public init(): void {',
                '    console.log("hi");',
                '  }',
                '}',
            ].join('\n')

            const range = resolveBindingRange(
                doc,
                makeBinding({
                    anchorMode: 'semantic',
                    dstSyntax: '.ts',
                    dstRelPath: 'src/engine.ts',
                    anchorSpec: {
                        kind: 'ast_symbol',
                        path: 'Engine#init',
                    },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 1, endLine: 3 })
        })

        it('falls back to explicit 1-based startLine/endLine on semantic anchor', () => {
            const doc = ['line1', 'line2', 'line3', 'line4'].join('\n')
            const range = resolveBindingRange(
                doc,
                makeBinding({
                    anchorMode: 'semantic',
                    dstRelPath: 'docs/out.md',
                    anchorSpec: {
                        kind: 'md_heading',
                        path: 'docs/out.md',
                        startLine: 2,
                        endLine: 4,
                    },
                }),
            )
            assert.deepStrictEqual(range, { startLine: 1, endLine: 3 })
        })

        it('returns null when slot marker is missing', () => {
            const doc = 'No slot markers here.'
            const range = resolveBindingRange(doc, makeBinding())
            assert.strictEqual(range, null)
        })
    })

    describe('buildCodeLensDescriptors', () => {
        const doc = [
            '<!-- unidit:slot s-two-way -->',
            'body',
            '<!-- /unidit:slot -->',
            '<!-- unidit:slot s-stale -->',
            'stale body',
            '<!-- /unidit:slot -->',
            '<!-- unidit:slot s-pinned -->',
            'pinned body',
            '<!-- /unidit:slot -->',
            '<!-- unidit:slot s-one-way -->',
            'one-way body',
            '<!-- /unidit:slot -->',
        ].join('\n')

        it('builds expected commands and titles for clean two-way-lens', () => {
            const lenses = buildCodeLensDescriptors(
                [
                    makeBinding({
                        id: 'b1',
                        policy: 'two-way-lens',
                        status: 'clean',
                        anchorSpec: { kind: 'slot', slotId: 's-two-way', syntax: '.md' },
                    }),
                ],
                doc,
            )
            assert.deepStrictEqual(
                lenses.map(l => ({ title: l.title, command: l.command, startLine: l.startLine })),
                [
                    { title: 'UniDit: Two-way Lens | Sync', command: 'unidit.syncBinding', startLine: 0 },
                    { title: 'Push Back', command: 'unidit.pushBackBinding', startLine: 0 },
                    { title: 'Diff', command: 'unidit.diffBinding', startLine: 0 },
                    { title: 'Pin', command: 'unidit.pinBinding', startLine: 0 },
                    { title: 'Detach', command: 'unidit.detachBinding', startLine: 0 },
                ],
            )
        })

        it('builds expected commands and titles for stale and conflict bindings', () => {
            const staleLenses = buildCodeLensDescriptors(
                [
                    makeBinding({
                        id: 'b2',
                        policy: 'one-way-manual',
                        status: 'stale',
                        anchorSpec: { kind: 'slot', slotId: 's-stale', syntax: '.md' },
                    }),
                ],
                doc,
            )
            assert.deepStrictEqual(
                staleLenses.map(l => ({ title: l.title, command: l.command, startLine: l.startLine })),
                [
                    { title: 'UniDit: Stale (upstream changed) | Sync', command: 'unidit.syncBinding', startLine: 3 },
                    { title: 'Diff', command: 'unidit.diffBinding', startLine: 3 },
                    { title: 'Pin', command: 'unidit.pinBinding', startLine: 3 },
                    { title: 'Detach', command: 'unidit.detachBinding', startLine: 3 },
                ],
            )

            const conflictLenses = buildCodeLensDescriptors(
                [
                    makeBinding({
                        id: 'b2c',
                        policy: 'two-way-lens',
                        status: 'conflict',
                        anchorSpec: { kind: 'slot', slotId: 's-stale', syntax: '.md' },
                    }),
                ],
                doc,
            )
            assert.strictEqual(conflictLenses[0].title, 'UniDit: Conflict (both modified) | Sync')
            assert.ok(conflictLenses.some(l => l.command === 'unidit.pushBackBinding'))
        })

        it('builds expected commands and titles for pinned and clean one-way bindings', () => {
            const pinnedLenses = buildCodeLensDescriptors(
                [
                    makeBinding({
                        id: 'b3',
                        policy: 'pinned',
                        status: 'pinned',
                        anchorSpec: { kind: 'slot', slotId: 's-pinned', syntax: '.md' },
                    }),
                ],
                doc,
            )
            assert.deepStrictEqual(
                pinnedLenses.map(l => ({ title: l.title, command: l.command, args: l.arguments })),
                [
                    { title: 'UniDit: Pinned | Diff', command: 'unidit.diffBinding', args: ['b3'] },
                    { title: 'Switch to Manual', command: 'unidit.pinBinding', args: ['b3', 'one-way-manual'] },
                ],
            )

            const oneWayLenses = buildCodeLensDescriptors(
                [
                    makeBinding({
                        id: 'b4',
                        policy: 'one-way-auto',
                        status: 'clean',
                        anchorSpec: { kind: 'slot', slotId: 's-one-way', syntax: '.md' },
                    }),
                ],
                doc,
            )
            assert.deepStrictEqual(
                oneWayLenses.map(l => ({ title: l.title, command: l.command })),
                [
                    { title: 'UniDit: Bound (one-way-auto) | Check', command: 'unidit.checkStale' },
                    { title: 'Diff', command: 'unidit.diffBinding' },
                    { title: 'Pin', command: 'unidit.pinBinding' },
                    { title: 'Detach', command: 'unidit.detachBinding' },
                ],
            )
        })

        it('skips detached bindings and unmatched ranges', () => {
            const lenses = buildCodeLensDescriptors(
                [
                    makeBinding({ id: 'b5', status: 'detached', anchorSpec: { kind: 'slot', slotId: 's-two-way', syntax: '.md' } }),
                    makeBinding({ id: 'b6', status: 'clean', anchorSpec: { kind: 'slot', slotId: 'missing', syntax: '.md' } }),
                ],
                doc,
            )
            assert.strictEqual(lenses.length, 0)
        })
    })

    describe('UniditBindingManager (in-memory view model)', () => {
        it('caches bindings & clusters and gracefully handles offline gateway', async () => {
            const sample = makeBinding({ id: 'b_live', dstRelPath: 'docs/spec.md' })
            const staleUpdated = { ...sample, status: 'stale' as const }

            const onlineMgr = new UniditBindingManager({
                vaultInfo: async () => ({
                    root: '/vault',
                    workspaceRoot: '/ws',
                    name: 'demo',
                    initialized: true,
                    mapCount: 1,
                }),
                listBindings: async () => [sample],
                checkStale: async () => ({
                    checkedCount: 1,
                    staleCount: 1,
                    conflictCount: 0,
                    cleanCount: 0,
                    pinnedCount: 0,
                    entries: [
                        {
                            binding: staleUpdated,
                            previousStatus: 'clean',
                            currentStatus: 'stale',
                            srcChanged: true,
                            dstChanged: false,
                            currentSrcHash: 'h2',
                            currentDstHash: 'hdst',
                            reason: 'upstream canonical_hash changed',
                            snapshotRenderedText: 'old',
                            nextRenderedText: 'new',
                        },
                    ],
                }),
                listClusters: async () => [
                    {
                        rootKey: 'cluster_1',
                        size: 2,
                        members: [],
                    },
                ],
                listShelf: async () => [],
            })

            let fired = 0
            const sub = onlineMgr.onDidChangeBindings(() => {
                fired += 1
            })
            await onlineMgr.refreshAll()
            assert.strictEqual(fired, 1)
            assert.strictEqual(onlineMgr.isOnline(), true)
            assert.strictEqual(onlineMgr.getAllBindings().length, 1)
            assert.strictEqual(onlineMgr.getBindingsForFile('/vault/docs/spec.md')[0].status, 'stale')
            assert.strictEqual(onlineMgr.getStaleEntry('b_live')?.nextRenderedText, 'new')
            assert.strictEqual(onlineMgr.getClusters().length, 1)
            sub.dispose()
            onlineMgr.dispose()

            const offlineMgr = new UniditBindingManager({
                vaultInfo: async () => {
                    throw new Error('ECONNREFUSED')
                },
                listBindings: async () => {
                    throw new Error('ECONNREFUSED')
                },
                checkStale: async () => {
                    throw new Error('ECONNREFUSED')
                },
                listClusters: async () => {
                    throw new Error('ECONNREFUSED')
                },
                listShelf: async () => {
                    throw new Error('ECONNREFUSED')
                },
            })
            await offlineMgr.refreshAll()
            assert.strictEqual(offlineMgr.isOnline(), false)
            assert.match(offlineMgr.getLastError() ?? '', /ECONNREFUSED/)
            offlineMgr.dispose()
        })
    })

    describe('gateway.ts unidit.* RPC helpers & event normalization', () => {
        it('routes all 11 unidit.* RPC calls accurately via GatewayRemoteClient', async () => {
            const calls: Array<{ ns: string; method: string; params: Record<string, unknown> }> = []
            const sampleBinding = makeBinding()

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
                        extract: {
                            primitive: {
                                pointerId: 'ptr:01SRC',
                                srcKind: 'markdown.section',
                                label: 'Intro',
                                canonicalKind: 'markdown',
                                canonicalHash: 'h1',
                                canonicalJson: '{}',
                                canonicalForm: {},
                                text: '# Intro',
                            },
                            availableSyntaxes: ['.md', '.ts'],
                        },
                        bind: {
                            binding: sampleBinding,
                            snapshot: {
                                id: 'snap_1',
                                bindingId: sampleBinding.id,
                                canonicalHash: 'h1',
                                canonicalJson: '{}',
                                renderedText: '# Intro',
                                createdAt: 1000,
                            },
                            fragment: '# Intro',
                            insertedText: '<!-- unidit:slot slot-1 -->\n# Intro\n<!-- /unidit:slot -->',
                            applied: true,
                        },
                        listBindings: [sampleBinding],
                        updatePolicy: { ...sampleBinding, policy: 'pinned', status: 'pinned' },
                        checkStale: {
                            checkedCount: 1,
                            staleCount: 0,
                            conflictCount: 0,
                            cleanCount: 1,
                            pinnedCount: 0,
                            entries: [],
                        },
                        sync: { dryRun: false, syncedCount: 1, skippedCount: 0, conflictCount: 0, items: [] },
                        pushBack: {
                            binding: sampleBinding,
                            srcRelPath: 'src.md',
                            applied: true,
                            reversible: true,
                            previousSrcHash: 'h1',
                            nextSrcHash: 'h2',
                        },
                        detach: { binding: { ...sampleBinding, status: 'detached' }, strippedMarkersCount: 2 },
                        exportSidecar: {
                            version: '1.0.0',
                            exportedAt: 1000,
                            bindingCount: 1,
                            snapshotCount: 1,
                            bindings: [sampleBinding],
                            snapshots: [],
                        },
                        listClusters: [{ rootKey: 'c1', size: 2, members: [] }],
                        propagateUnimap: {
                            authorDocId: 'doc_1',
                            dryRun: false,
                            clustersEvaluated: 1,
                            updatedFiles: ['a.um'],
                            updatedNodeCount: 1,
                            staleBindings: [],
                            skippedPinnedCount: 0,
                            skippedDetachedCount: 0,
                            docNameSyncedFiles: [],
                        },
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
                const ext = await extract({ pointerId: 'ptr:01SRC', targetSyntax: '.md' })
                assert.strictEqual(ext.primitive.pointerId, 'ptr:01SRC')

                const bound = await bind({ srcPointerId: 'ptr:01SRC', dstRelPath: 'docs/out.md' })
                assert.strictEqual(bound.applied, true)

                const listed = await listBindings({ includeDetached: false })
                assert.strictEqual(listed.length, 1)

                const updated = await updatePolicy({ bindingId: 'b_test_1', policy: 'pinned' })
                assert.strictEqual(updated.status, 'pinned')

                const stale = await checkStale({ dstRelPath: 'docs/out.md' })
                assert.strictEqual(stale.cleanCount, 1)

                const synced = await sync({ bindingId: 'b_test_1' })
                assert.strictEqual(synced.syncedCount, 1)

                const pushed = await pushBack({ bindingId: 'b_test_1', editedFragment: 'updated' })
                assert.strictEqual(pushed.applied, true)

                const detached = await detach({ bindingId: 'b_test_1', stripSlotMarkers: true })
                assert.strictEqual(detached.strippedMarkersCount, 2)

                const sidecar = await exportSidecar({ includeDetached: false })
                assert.strictEqual(sidecar.bindingCount, 1)

                const clusters = await listClusters()
                assert.strictEqual(clusters.length, 1)

                const propagated = await propagateUnimap({ file: 'a.um' })
                assert.strictEqual(propagated.updatedNodeCount, 1)

                assert.deepStrictEqual(
                    calls.map(c => `${c.ns}.${c.method}`),
                    [
                        'unidit.extract',
                        'unidit.bind',
                        'unidit.listBindings',
                        'unidit.updatePolicy',
                        'unidit.checkStale',
                        'unidit.sync',
                        'unidit.pushBack',
                        'unidit.detach',
                        'unidit.exportSidecar',
                        'unidit.listClusters',
                        'unidit.propagateUnimap',
                    ],
                )
            } finally {
                disposeGatewayClient()
                setServerUrl('')
                await new Promise<void>(resolve => server.close(() => resolve()))
            }
        })

        it('normalizes and subscribes to Unidit WS events cleanly', () => {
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
                fn({ type: 'hello', clients: 1 })
                fn({
                    type: 'unidit.binding.stale',
                    bindingId: 'b1',
                    srcPointerId: 'ptr:1',
                    dstFilePointerId: 'ptr:2',
                    status: 'stale',
                    canonicalHash: 'h1',
                    ts: 1,
                })
                fn({
                    type: 'unidit.binding.synced',
                    bindingId: 'b1',
                    srcPointerId: 'ptr:1',
                    dstFilePointerId: 'ptr:2',
                    status: 'clean',
                    canonicalHash: 'h2',
                    ts: 2,
                })
                fn({
                    type: 'rpc',
                    ns: 'vault',
                    method: 'write',
                    ok: true,
                    detail: { file: 'a.um' },
                    ts: 3,
                })
                fn({
                    type: 'vault-switched',
                    payload: { root: '/v2', name: 'v2' },
                    ts: 4,
                })
            }

            assert.deepStrictEqual(
                received.map(r => r.type),
                ['unidit.binding.stale', 'unidit.binding.synced', 'vault.write', 'vault-switched'],
            )
            assert.strictEqual(normalizeUniditServerEvent({ type: 'bye' }), null)
            off()
            assert.strictEqual(listeners.size, 0)
        })
    })
})
