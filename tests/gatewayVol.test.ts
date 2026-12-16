import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { startUniEngineServer } from '../packages/uniengine/dist/gateway/server.js'
import {
    GatewayRpcError,
    _resetGatewayStateForTest,
    configureGateway,
    gatewayConnected,
    gatewayHealth,
    gatewayLastError,
    gatewayVol,
} from '@/services/gatewayVol'
import { _resetVsCodeStateForTest, isVsCodeEnv, setDesktopStandalone } from '@/services/vscodeVol'
import { activeDatasetVol, documentService, getActiveVol, resetVolBackend } from '@/services/db'
import { fetchDoiMetadata } from '@/services/citation/fetch'
import type { MindMapDocument } from '@/types'

type RunningServer = Awaited<ReturnType<typeof startUniEngineServer>>

async function cleanupDir(dir: string): Promise<void> {
    if (!dir) return
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 }).catch(() => undefined)
}

function makeMindMap(id: string, name: string): MindMapDocument {
    const now = Date.now()
    return {
        id,
        name,
        type: 'mindmap',
        root: {
            id: `root-${id}`,
            text: name,
            isExpanded: true,
            children: [
                {
                    id: `child-${id}-1`,
                    text: '子节点 A',
                    isExpanded: true,
                    children: [],
                },
            ],
        },
        layout: 'mind',
        theme: 'light',
        version: '1.0.0',
        createdAt: now,
        updatedAt: now,
    }
}

describe('gatewayVol & UniEngine Gateway integration', () => {
    let vaultRoot = ''
    let server: RunningServer | null = null
    let baseUrl = ''

    beforeAll(async () => {
        vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'union-phase4-vault-'))
        server = await startUniEngineServer({
            host: '127.0.0.1',
            port: 0,
            vaultRoot,
            kernelsDbPath: ':memory:',
            isolated: true,
        })
        baseUrl = `http://127.0.0.1:${server.port}`
    })

    afterAll(async () => {
        if (server) {
            await server.dispose()
            await server.gateway.dispose()
            server = null
        }
        if (vaultRoot) {
            await cleanupDir(vaultRoot)
        }
    })

    beforeEach(() => {
        _resetVsCodeStateForTest()
        _resetGatewayStateForTest()
        resetVolBackend()
        delete (globalThis as Record<string, unknown>).acquireVsCodeApi
        delete (globalThis as Record<string, unknown>).__onelookVsCodeApi
    })

    afterEach(() => {
        vi.restoreAllMocks()
        _resetGatewayStateForTest()
        _resetVsCodeStateForTest()
        resetVolBackend()
    })

    it('probes /health, connects gatewayVol, and populates reactive health metadata', async () => {
        configureGateway({ url: baseUrl, persist: false })
        const ok = await gatewayVol.probe()

        expect(ok).toBe(true)
        expect(gatewayVol.active).toBe(true)
        expect(gatewayConnected.value).toBe(true)
        expect(gatewayHealth.value?.ok).toBe(true)
        expect(gatewayHealth.value?.service).toBe('uniengine-gateway')
        expect(gatewayHealth.value?.vaultRoot).toBe(vaultRoot)
        expect(gatewayLastError.value).toBeNull()
    })

    it('reads, writes, renames, and deletes maps through vault.* RPC and db.ts priority chain', async () => {
        // Desktop 独立模式：即使存在残留 VSCode 全局符号也不探测 vscodeVol，直连 gatewayVol
        setDesktopStandalone(true)
        ;(globalThis as Record<string, unknown>).__onelookVsCodeApi = { postMessage: vi.fn() }
        expect(isVsCodeEnv()).toBe(false)

        configureGateway({ url: baseUrl, persist: false })
        const doc = makeMindMap('gw-doc-1', '架构蓝图')

        await documentService.save(doc)
        expect(getActiveVol()).toBe(gatewayVol)
        expect(activeDatasetVol()).toBe(gatewayVol)

        const files = await gatewayVol.listMaps()
        expect(files).toContain('架构蓝图.um')

        const fetched = await documentService.get('gw-doc-1')
        expect(fetched?.id).toBe('gw-doc-1')
        expect(fetched?.name).toBe('架构蓝图')

        const renamed = await gatewayVol.renameMap('架构蓝图.um', 'Union架构蓝图')
        expect(renamed.to).toBe('Union架构蓝图.um')
        gatewayVol.invalidateIndex()

        const readBack = await gatewayVol.readMap('Union架构蓝图.um')
        expect(readBack.document.name).toBe('Union架构蓝图')

        const deleted = await gatewayVol.deleteMap('Union架构蓝图.um')
        expect(deleted.deleted).toBe(true)
        expect(await gatewayVol.listMaps()).not.toContain('Union架构蓝图.um')
    })

    it('persists datasets via dataset.save / dataset.list / dataset.delete', async () => {
        configureGateway({ url: baseUrl, persist: false })
        await gatewayVol.probe()

        const tableData = {
            id: 'tbl-phase4',
            name: '网关测试表',
            columns: [{ id: 'c1', name: '名称' }],
            rows: [{ id: 'r1', cells: { c1: 'Union' } }],
            createdAt: 1000,
            updatedAt: 2000,
        }
        await gatewayVol.saveDataset('tables', 'tbl-phase4', tableData)

        const listed = await gatewayVol.listDatasets<{ id: string; name: string }>('tables')
        expect(listed.some(item => item.id === 'tbl-phase4' && item.name === '网关测试表')).toBe(true)

        const delRes = await gatewayVol.deleteDataset('tables', 'tbl-phase4')
        expect(delRes.deleted).toBe(true)
    })

    it('executes Pointer Kernel RPCs (createAtom, compose, decompose, whereUsed, cypher, sql, syncPointers)', async () => {
        configureGateway({ url: baseUrl, persist: false })
        await gatewayVol.probe()

        const atomA = await gatewayVol.rpc<{ id: string; kind: string; label: string }>(
            'pointer',
            'createAtom',
            { kind: 'note.atom', label: '原子概念 A' },
        )
        const atomB = await gatewayVol.rpc<{ id: string; kind: string; label: string }>(
            'pointer',
            'createAtom',
            { kind: 'note.atom', label: '原子概念 B' },
        )
        expect(atomA.id).toMatch(/^ptr:/)
        expect(atomB.id).toMatch(/^ptr:/)

        const composed = await gatewayVol.rpc<{ id: string; kind: string; label: string }>(
            'pointer',
            'compose',
            {
                kind: 'knowledge.pack',
                label: '组合知识包',
                members: [atomA.id, atomB.id],
                internalEdges: [{ src: atomA.id, dst: atomB.id, relType: 'RELATES' }],
            },
        )
        expect(composed.id).toMatch(/^ptr:/)

        const decomposed = await gatewayVol.rpc<{
            root: { id: string; label: string }
            members: Array<{ node: { id: string; label: string } }>
            internalEdges: Array<{ srcId: string; dstId: string; relType: string }>
        }>('pointer', 'decompose', { idOrAlias: composed.id, depth: 1 })

        expect(decomposed.root.id).toBe(composed.id)
        expect(decomposed.members.map(m => m.node.id)).toEqual([atomA.id, atomB.id])
        expect(decomposed.internalEdges.some(e => e.relType === 'RELATES')).toBe(true)

        const usedBy = await gatewayVol.rpc<Array<{ id: string }>>('pointer', 'whereUsed', {
            idOrAlias: atomA.id,
        })
        expect(usedBy.map(n => n.id)).toContain(composed.id)

        const cypherRows = await gatewayVol.rpc<Array<{ a: { id: string }; b: { id: string } }>>(
            'pointer',
            'cypher',
            { query: 'MATCH (a)-[r:CONTAINS]->(b) RETURN a, b LIMIT 20' },
        )
        expect(cypherRows.some(r => r.a.id === composed.id && r.b.id === atomA.id)).toBe(true)

        const sqlRows = await gatewayVol.rpc<Array<{ id: string; kind: string }>>(
            'pointer',
            'sql',
            { sql: 'SELECT id, kind FROM nodes WHERE id = ?', params: [composed.id] },
        )
        expect(sqlRows).toHaveLength(1)
        expect(sqlRows[0].kind).toBe('knowledge.pack')

        // 写一篇导图后验证 vault.syncPointers 对齐
        await gatewayVol.writeMap('同步验证.um', makeMindMap('sync-doc-1', '同步验证'))
        const syncRes = await gatewayVol.syncPointers()
        expect(syncRes.rootPointerId).toMatch(/^ptr:/)
        expect(syncRes.filesSynced).toBeGreaterThanOrEqual(1)
    })

    it('executes cards.* and quote.* and agents/db RPCs cleanly', async () => {
        configureGateway({ url: baseUrl, persist: false })
        await gatewayVol.probe()

        const deck = await gatewayVol.rpc<{ id: string; name: string }>('cards', 'upsertDeck', {
            name: 'Union::Phase4',
        })
        expect(deck.name).toBe('Union::Phase4')

        await gatewayVol.rpc('cards', 'upsertNote', {
            modelId: 'basic',
            deckId: deck.id,
            fields: { Front: '什么是 Pointer Kernel?', Back: '全局唯一标识与 compose/decompose 内核' },
        })

        const decks = await gatewayVol.rpc<Array<{ id: string; totalCount: number }>>('cards', 'listDecks')
        expect(decks.some(d => d.id === deck.id && d.totalCount >= 1)).toBe(true)

        const queue = await gatewayVol.rpc<Array<{ deck: { id: string } }>>('cards', 'getQueue', {
            deckId: deck.id,
            limit: 10,
        })
        expect(queue.length).toBeGreaterThanOrEqual(1)

        const stats = await gatewayVol.rpc<{ breakdown: { total: number } }>('cards', 'stats', { days: 7 })
        expect(stats.breakdown.total).toBeGreaterThanOrEqual(1)

        // Quote Subengine：创建论文与摘录 + 引用格式化
        const excerptRes = await gatewayVol.rpc<{
            paper: { id: string }
            excerpt: { id: string; quoteText: string }
        }>('quote', 'createExcerpt', {
            paper: {
                title: 'Attention Is All You Need',
                authors: ['Ashish Vaswani', 'Noam Shazeer'],
                year: 2017,
                venue: 'NeurIPS',
                doi: '10.48550/arXiv.1706.03762',
            },
            quoteText: 'We propose a new simple network architecture, the Transformer.',
            page: '1',
        })
        expect(excerptRes.excerpt.id).toMatch(/^ptr:/)

        const excerpts = await gatewayVol.rpc<Array<{ id: string }>>('quote', 'listExcerpts', {
            query: 'Transformer',
        })
        expect(excerpts.some(e => e.id === excerptRes.excerpt.id)).toBe(true)

        const formatted = await gatewayVol.rpc<{ text: string; style: string }>('quote', 'formatCitation', {
            paperIdOrAlias: excerptRes.paper.id,
            style: 'apa',
        })
        expect(formatted.style).toBe('apa')
        expect(formatted.text).toContain('Attention Is All You Need')

        // Agents & Memory
        const telemetry = await gatewayVol.rpc<{ global?: { totalSessionCount: number } }>(
            'agents',
            'getTelemetry',
            {},
        )
        expect(typeof telemetry.global?.totalSessionCount).toBe('number')

        const memories = await gatewayVol.rpc<unknown[]>('db', 'queryMemory', {})
        expect(Array.isArray(memories)).toBe(true)
    })

    it('enforces Bearer + auth.token authentication against protected UniEngine Gateway', async () => {
        const authVault = await fs.mkdtemp(path.join(os.tmpdir(), 'union-phase4-auth-'))
        const secret = 'union-phase4-bearer-token'
        const authServer = await startUniEngineServer({
            host: '127.0.0.1',
            port: 0,
            vaultRoot: authVault,
            kernelsDbPath: ':memory:',
            token: secret,
            isolated: true,
        })
        const authUrl = `http://127.0.0.1:${authServer.port}`

        try {
            // 未携带 token：/health 可达，但 /rpc 必须被 401 UNAUTHORIZED 拦截
            configureGateway({ url: authUrl, token: '', persist: false })
            expect(await gatewayVol.probe()).toBe(true)
            await expect(gatewayVol.vaultInfo()).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'UNAUTHORIZED' && err.status === 401,
            )

            // 错误 token：同样被 401 UNAUTHORIZED 拦截
            configureGateway({ url: authUrl, token: 'wrong-token', persist: false })
            await expect(gatewayVol.vaultInfo()).rejects.toSatisfy(
                (err: unknown) => err instanceof GatewayRpcError && err.code === 'UNAUTHORIZED' && err.status === 401,
            )

            // 正确 token：Bearer 头 + auth.token 校验通过
            const connected = await gatewayVol.connect({ url: authUrl, token: secret, persist: false })
            expect(connected).toBe(true)
            const info = await gatewayVol.vaultInfo()
            expect(info.root).toBe(authVault)
        } finally {
            await authServer.dispose()
            await authServer.gateway.dispose()
            await cleanupDir(authVault)
        }
    })

    it('routes fetchDoiMetadata via Gateway quote.resolveDoi when online and falls back to fetch when offline', async () => {
        configureGateway({ url: baseUrl, persist: false })
        await gatewayVol.probe()

        const rpcSpy = vi.spyOn(gatewayVol, 'rpc').mockResolvedValueOnce({
            title: 'Gateway Resolved Paper',
            authors: ['Ada Lovelace', 'Alan Turing'],
            year: 2026,
            venue: 'Union Journal',
            itemType: 'journal-article',
            doi: '10.1000/union-test',
            citeKey: 'lovelace2026gateway',
        })
        const globalFetchSpy = vi.spyOn(globalThis, 'fetch')

        const entry = await fetchDoiMetadata('10.1000/union-test', () => 'src-1')
        expect(rpcSpy).toHaveBeenCalledWith('quote', 'resolveDoi', { doi: '10.1000/union-test' })
        expect(globalFetchSpy).not.toHaveBeenCalled()
        expect(entry.title).toBe('Gateway Resolved Paper')
        expect(entry.origin).toBe('gateway-quote')
        expect(entry.authors).toHaveLength(2)

        // 离线后自动回退原 fetch（CrossRef）
        gatewayVol.disconnect()
        globalFetchSpy.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    message: {
                        type: 'journal-article',
                        title: ['Offline Crossref Fallback'],
                        author: [{ family: 'Shannon', given: 'Claude' }],
                        issued: { 'date-parts': [[1948]] },
                        DOI: '10.1000/fallback',
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        )
        const fallback = await fetchDoiMetadata('10.1000/fallback', () => 'src-2')
        expect(globalFetchSpy).toHaveBeenCalledTimes(1)
        expect(fallback.title).toBe('Offline Crossref Fallback')
        expect(fallback.origin).toBe('crossref')
    })

    it('gracefully degrades to offline mode when unconfigured or Gateway is unreachable', async () => {
        // 1. 未配置且非 Desktop 独立模式：直接跳过网络探测
        expect(await gatewayVol.probe()).toBe(false)
        expect(gatewayVol.active).toBe(false)
        expect(gatewayConnected.value).toBe(false)

        // 2. 启动临时服务再立即关闭以获得必不可达端口
        const deadVault = await fs.mkdtemp(path.join(os.tmpdir(), 'union-phase4-dead-'))
        const tempServer = await startUniEngineServer({
            host: '127.0.0.1',
            port: 0,
            vaultRoot: deadVault,
            kernelsDbPath: ':memory:',
            isolated: true,
        })
        const deadUrl = `http://127.0.0.1:${tempServer.port}`
        await tempServer.dispose()
        await tempServer.gateway.dispose()
        await cleanupDir(deadVault)

        const ok = await gatewayVol.connect({ url: deadUrl, persist: false, timeoutMs: 500 })
        expect(ok).toBe(false)
        expect(gatewayVol.active).toBe(false)
        expect(gatewayConnected.value).toBe(false)
        expect(gatewayLastError.value).toContain(deadUrl)
        expect(getActiveVol()).toBeNull()
    })
})
