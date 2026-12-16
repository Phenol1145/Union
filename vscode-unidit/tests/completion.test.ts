import * as assert from 'node:assert'
import { describe, it } from 'node:test'
import { GatewayRemoteClient } from '@uni/gateway-client'
import { parseMatchContext, TurboCompletionEngine } from '../src/completion/completionEngine'
import { buildUnidatasetUri, formatMarkdownReference, parseUnidatasetUri } from '../src/completion/unidatasetProtocol'
import { pointerRowToEntity, VaultIndex } from '../src/completion/vaultIndex'
import { POINTER_ENTITY_SQL } from '../src/gateway'

describe('Module 1: Vault Knowledge Entity Turbo Completion', () => {
    describe('unidataset:// Protocol Parser & Builder', () => {
        it('should build valid unidataset URIs for different categories', () => {
            const graphUri = buildUnidatasetUri('graphs', 'flow-101', 'node=n_root')
            assert.strictEqual(graphUri, 'unidataset://graphs/flow-101#node=n_root')

            const docUri = buildUnidatasetUri('docs', 'whitepaper', 'section=sec_1')
            assert.strictEqual(docUri, 'unidataset://docs/whitepaper#section=sec_1')

            const codeUri = buildUnidatasetUri('code', 'ops-slice', 'L10-L30')
            assert.strictEqual(codeUri, 'unidataset://code/ops-slice#L10-L30')

            const litUri = buildUnidatasetUri('literature', 'vaswani2017', 'cite=vaswani2017attention')
            assert.strictEqual(litUri, 'unidataset://literature/vaswani2017#cite=vaswani2017attention')
        })

        it('should parse unidataset URIs correctly', () => {
            const parsed = parseUnidatasetUri('unidataset://graphs/flow-101#node=n_root&zoom=1.5')
            assert.ok(parsed)
            assert.strictEqual(parsed.category, 'graphs')
            assert.strictEqual(parsed.id, 'flow-101')
            assert.strictEqual(parsed.params.node, 'n_root')
            assert.strictEqual(parsed.params.zoom, '1.5')

            assert.strictEqual(parseUnidatasetUri('https://example.com'), null)
        })

        it('should format markdown reference links accurately', () => {
            const graphRef = formatMarkdownReference({
                id: 'g1',
                category: 'graphs',
                title: '注意力机制概念图',
                uri: 'unidataset://graphs/g1#node=n1',
            })
            assert.strictEqual(graphRef, '[注意力机制概念图](unidataset://graphs/g1#node=n1)')

            const litRef = formatMarkdownReference({
                id: 'l1',
                category: 'literature',
                title: 'Vaswani2017',
                subId: 'vaswani2017',
                uri: 'unidataset://literature/l1#cite=vaswani2017',
            })
            assert.strictEqual(litRef, '[@Vaswani2017](unidataset://literature/l1#cite=vaswani2017)')
        })
    })

    describe('Prefix & Trigger Context Matching', () => {
        it('should recognize wikilink trigger [[ with query', () => {
            const text = 'This links to [[attention'
            const ctx = parseMatchContext(text, text.length)
            assert.ok(ctx)
            assert.strictEqual(ctx.triggerKind, 'wikilink')
            assert.strictEqual(ctx.query, 'attention')
            assert.strictEqual(ctx.categoryFilter, undefined)
            assert.strictEqual(ctx.startColumn, 14)
            assert.strictEqual(ctx.endColumn, 25)
        })

        it('should recognize wikilink with category filter [[lit:vaswani', () => {
            const text = 'Read [[lit:vaswani'
            const ctx = parseMatchContext(text, text.length)
            assert.ok(ctx)
            assert.strictEqual(ctx.triggerKind, 'wikilink')
            assert.strictEqual(ctx.categoryFilter, 'literature')
            assert.strictEqual(ctx.query, 'vaswani')
        })

        it('should recognize tag trigger #', () => {
            const text = 'Categorized under #deep-learning'
            const ctx = parseMatchContext(text, text.length)
            assert.ok(ctx)
            assert.strictEqual(ctx.triggerKind, 'tag')
            assert.strictEqual(ctx.query, 'deep-learning')
        })

        it('should recognize citation trigger @', () => {
            const text = 'As stated by @he2016'
            const ctx = parseMatchContext(text, text.length)
            assert.ok(ctx)
            assert.strictEqual(ctx.triggerKind, 'citation')
            assert.strictEqual(ctx.query, 'he2016')
            assert.strictEqual(ctx.categoryFilter, 'literature')
        })

        it('should recognize category abbreviations grp:, doc:, tbl:, code:', () => {
            const cases = [
                { input: 'code:flash', cat: 'code', query: 'flash' },
                { input: 'tbl:metric', cat: 'tables', query: 'metric' },
                { input: 'grp:arch', cat: 'graphs', query: 'arch' },
                { input: 'doc:spec', cat: 'docs', query: 'spec' },
            ]

            for (const c of cases) {
                const ctx = parseMatchContext(c.input, c.input.length)
                assert.ok(ctx, `Expected match for ${c.input}`)
                assert.strictEqual(ctx.triggerKind, 'abbreviation')
                assert.strictEqual(ctx.categoryFilter, c.cat)
                assert.strictEqual(ctx.query, c.query)
            }
        })
    })

    describe('TurboCompletionEngine Candidates & Ranking', () => {
        const vaultIndex = new VaultIndex()
        const engine = new TurboCompletionEngine(vaultIndex)

        it('should return matched candidates on [[', () => {
            const line = 'See [[attention'
            const candidates = engine.computeCandidates(line, line.length)
            assert.ok(candidates.length > 0)
            const first = candidates[0]
            assert.match(first.label.toLowerCase(), /attention/)
            assert.match(first.insertText, /^\[.*\]\(unidataset:\/\/.*\)$/)
            assert.strictEqual(first.startColumn, 4)
            assert.strictEqual(first.endColumn, line.length)
        })

        it('should bias candidates towards literature when using @', () => {
            const line = 'Citation: @vaswani'
            const candidates = engine.computeCandidates(line, line.length)
            assert.ok(candidates.length > 0)
            assert.strictEqual(candidates[0].category, 'literature')
            assert.match(candidates[0].insertText, /unidataset:\/\/literature\//)
        })

        it('should filter candidates by category abbreviation code:', () => {
            const line = 'Refer to code:slice'
            const candidates = engine.computeCandidates(line, line.length)
            assert.ok(candidates.length > 0)
            assert.strictEqual(candidates[0].category, 'code')
            assert.match(candidates[0].insertText, /unidataset:\/\/code\//)
        })
    })

    describe('Pointer Kernel Entity Fusion & Offline Fallback', () => {
        it('should map supported Pointer Kernel node kinds to completion entities', () => {
            const paper = pointerRowToEntity({ id: 'ptr:01PAPER', kind: 'quote.paper', label: 'Scaling Laws for Neural LMs' })
            assert.ok(paper)
            assert.strictEqual(paper.category, 'literature')
            assert.strictEqual(paper.uri, 'ptr:01PAPER')

            const deck = pointerRowToEntity({ id: 'ptr:01DECK', kind: 'card.deck', label: '强化学习::核心牌组' })
            assert.ok(deck)
            assert.strictEqual(deck.category, 'cards')
            assert.strictEqual(deck.uri, 'ptr:01DECK')

            const doc = pointerRowToEntity({ id: 'ptr:01DOC', kind: 'office.doc', label: '季度架构评审报告.docx' })
            assert.ok(doc)
            assert.strictEqual(doc.category, 'docs')

            const tbl = pointerRowToEntity({ id: 'ptr:01TBL', kind: 'dataset.tables', label: '实验吞吐量指标表' })
            assert.ok(tbl)
            assert.strictEqual(tbl.category, 'tables')

            const grp = pointerRowToEntity({ id: 'ptr:01GRP', kind: 'dataset.graphs', label: '知识图谱总览' })
            assert.ok(grp)
            assert.strictEqual(grp.category, 'graphs')

            assert.strictEqual(pointerRowToEntity({ id: 'ptr:01UNK', kind: 'unknown.kind', label: 'Ignore Me' }), null)
            assert.strictEqual(pointerRowToEntity({ id: '', kind: 'quote.paper', label: 'Missing Id' }), null)
        })

        it('should fuse Pointer Kernel SQL nodes with dataset & seed entities during refresh', async () => {
            const index = new VaultIndex(undefined, {
                listDataset: async (category) => {
                    if (category === 'tables') {
                        return [{ id: 'tbl_live_1', title: '线上实时指标表', tags: ['live'] }]
                    }
                    return []
                },
                queryPointerNodes: async () => [
                    { id: 'ptr:01PAPER', kind: 'quote.paper', label: 'Pointer Paper: DeepSeek-R1' },
                    { id: 'ptr:01DECK', kind: 'card.deck', label: '算法面试高频牌组' },
                    { id: 'ptr:01DOC', kind: 'office.doc', label: '产品规划白皮书.docx' },
                    { id: 'ptr:01TBL', kind: 'dataset.tables', label: 'Pointer 评测基准表' },
                    { id: 'ptr:01GRP', kind: 'dataset.graphs', label: 'Pointer 多模态拓扑图' },
                    // 重复项应自动去重
                    { id: 'ptr:01PAPER', kind: 'quote.paper', label: 'Pointer Paper: DeepSeek-R1' },
                ],
            })

            const seedCount = index.getAll().length
            const total = await index.refresh()
            // 种子 + 1 条 dataset table + 5 条去重后的 Pointer 节点
            assert.strictEqual(total, seedCount + 1 + 5)

            const engine = new TurboCompletionEngine(index)

            // @ 引文应命中 Pointer quote.paper
            const paperHits = engine.computeCandidates('引用 @DeepSeek', '引用 @DeepSeek'.length)
            assert.ok(paperHits.some(c => c.entity.uri === 'ptr:01PAPER' && c.category === 'literature'))

            // card:/deck: 缩写与 [[ 应命中 Pointer card.deck
            const deckHits = engine.computeCandidates('复习 deck:算法面试', '复习 deck:算法面试'.length)
            assert.ok(deckHits.some(c => c.entity.uri === 'ptr:01DECK' && c.category === 'cards'))
            assert.strictEqual(deckHits[0].insertText, '[算法面试高频牌组](ptr:01DECK)')

            // doc: 应命中 Pointer office.doc
            const docHits = engine.computeCandidates('查看 doc:产品规划', '查看 doc:产品规划'.length)
            assert.ok(docHits.some(c => c.entity.uri === 'ptr:01DOC' && c.category === 'docs'))

            // tbl: 应同时命中 dataset.list 与 Pointer dataset.tables
            const tblHits = engine.computeCandidates('指标 tbl:评测', '指标 tbl:评测'.length)
            assert.ok(tblHits.some(c => c.entity.uri === 'ptr:01TBL' && c.category === 'tables'))

            // grp: 应命中 Pointer dataset.graphs
            const grpHits = engine.computeCandidates('导图 grp:多模态', '导图 grp:多模态'.length)
            assert.ok(grpHits.some(c => c.entity.uri === 'ptr:01GRP' && c.category === 'graphs'))

            // 原有种子与 dataset.list 仍保持完整可用
            const seedHits = engine.computeCandidates('See [[attention', 'See [[attention'.length)
            assert.ok(seedHits.length > 0)
            const liveTblHits = engine.computeCandidates('tbl:线上实时', 'tbl:线上实时'.length)
            assert.ok(liveTblHits.some(c => c.entity.id === 'tbl_live_1'))
        })

        it('should silently fall back to existing logic when Pointer SQL fails or gateway is offline', async () => {
            const index = new VaultIndex(undefined, {
                listDataset: async () => {
                    throw new Error('ECONNREFUSED: UniEngine Server offline')
                },
                queryPointerNodes: async () => {
                    throw new Error('NETWORK_ERROR: pointer.sql unavailable')
                },
            })

            const initialCount = index.getAll().length
            const refreshedCount = await index.refresh()
            assert.strictEqual(refreshedCount, initialCount)

            const engine = new TurboCompletionEngine(index)
            const hits = engine.computeCandidates('See [[attention', 'See [[attention'.length)
            assert.ok(hits.length > 0)
            assert.match(hits[0].insertText, /^\[.*\]\(unidataset:\/\/.*\)$/)
        })

        it('should preserve dataset entities when only Pointer SQL fails', async () => {
            const index = new VaultIndex(undefined, {
                listDataset: async (category) =>
                    category === 'docs' ? [{ id: 'doc_ok', title: '在线普通文档' }] : [],
                queryPointerNodes: async () => {
                    throw new Error('METHOD_NOT_FOUND: pointer.sql')
                },
            })

            const initialCount = index.getAll().length
            const refreshedCount = await index.refresh()
            assert.strictEqual(refreshedCount, initialCount + 1)

            const engine = new TurboCompletionEngine(index)
            const hits = engine.computeCandidates('doc:在线普通', 'doc:在线普通'.length)
            assert.ok(hits.some(c => c.entity.id === 'doc_ok'))
        })

        it('should send exact Pointer SQL query with Bearer token via @uni/gateway-client', async () => {
            assert.strictEqual(
                POINTER_ENTITY_SQL,
                "SELECT id, kind, label FROM nodes WHERE kind IN ('quote.paper', 'card.deck', 'office.doc', 'dataset.tables', 'dataset.graphs') ORDER BY updated_at DESC LIMIT 80",
            )

            let capturedAuth: string | undefined
            let capturedBody: any
            const mockFetch: typeof fetch = async (_url, init) => {
                const headers = (init?.headers ?? {}) as Record<string, string>
                capturedAuth = headers['Authorization']
                capturedBody = JSON.parse(String(init?.body ?? '{}'))
                return new Response(
                    JSON.stringify({
                        id: capturedBody.id,
                        ns: 'pointer',
                        method: 'sql',
                        ok: true,
                        result: [{ id: 'ptr:01TEST', kind: 'quote.paper', label: 'Test Paper' }],
                        durationMs: 1,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                )
            }

            const client = new GatewayRemoteClient({
                serverUrl: 'http://127.0.0.1:47290',
                token: 'secret-token-123',
                fetchFn: mockFetch,
            })
            const rows = await client.pointer.sql({ sql: POINTER_ENTITY_SQL })
            assert.strictEqual(capturedAuth, 'Bearer secret-token-123')
            assert.strictEqual(capturedBody.ns, 'pointer')
            assert.strictEqual(capturedBody.method, 'sql')
            assert.strictEqual(capturedBody.params.sql, POINTER_ENTITY_SQL)
            assert.strictEqual(rows.length, 1)
            client.dispose()
        })
    })
})
