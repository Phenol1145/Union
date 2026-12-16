import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
    parseProtocolUri,
    buildDatasetUri,
    buildBlockUri,
    buildUnimapUri,
    resolveDatasetFile,
    resolveDatasetAsync,
    saveDatasetWithFallback,
    createLiveBinding,
    type DatasetReadRpcLike
} from '../src/core/protocol'

describe('Unidoc Protocol Engine', () => {
    it('should parse unidataset tables URI correctly', () => {
        const uri = 'unidataset://tables/quarterly_kpi?view=matrix&limit=20'
        const res = parseProtocolUri(uri)

        assert.equal(res.scheme, 'unidataset')
        assert.equal(res.category, 'tables')
        assert.equal(res.targetId, 'quarterly_kpi')
        assert.equal(res.query.view, 'matrix')
        assert.equal(res.query.limit, '20')
    })

    it('should parse unidataset literature URI with hash anchor', () => {
        const uri = 'unidataset://literature/attention_2017#section_3'
        const res = parseProtocolUri(uri)

        assert.equal(res.scheme, 'unidataset')
        assert.equal(res.category, 'literature')
        assert.equal(res.targetId, 'attention_2017')
        assert.equal(res.anchor, 'section_3')
    })

    it('should parse unidoc block URI correctly', () => {
        const uri = 'unidoc://block/research_q4/blk_conclusion'
        const res = parseProtocolUri(uri)

        assert.equal(res.scheme, 'unidoc')
        assert.equal(res.category, 'block')
        assert.equal(res.targetId, 'research_q4')
        assert.equal(res.subId, 'blk_conclusion')
    })

    it('should parse unimap node URI correctly', () => {
        const uri = 'unimap://node/arch_map/node_gateway'
        const res = parseProtocolUri(uri)

        assert.equal(res.scheme, 'unimap')
        assert.equal(res.category, 'map')
        assert.equal(res.targetId, 'arch_map')
        assert.equal(res.subId, 'node_gateway')
    })

    it('should handle shorthand URIs without double slash', () => {
        const res1 = parseProtocolUri('unidataset:graphs/knowledge_mesh')
        assert.equal(res1.scheme, 'unidataset')
        assert.equal(res1.category, 'graphs')
        assert.equal(res1.targetId, 'knowledge_mesh')

        const res2 = parseProtocolUri('unidoc:block/docA/blkB')
        assert.equal(res2.scheme, 'unidoc')
        assert.equal(res2.targetId, 'docA')
        assert.equal(res2.subId, 'blkB')
    })

    it('should construct dataset, block and map URIs correctly', () => {
        const datasetUri = buildDatasetUri('code', 'main_ts', { start: '10', end: '40' }, 'anchor1')
        assert.equal(datasetUri, 'unidataset://code/main_ts?start=10&end=40#anchor1')

        const blockUri = buildBlockUri('doc123', 'blk456')
        assert.equal(blockUri, 'unidoc://block/doc123/blk456')

        const mapUri = buildUnimapUri('map_main', 'root')
        assert.equal(mapUri, 'unimap://node/map_main/root')
    })

    it('should resolve dataset file path safely within vault root', () => {
        const parsed = parseProtocolUri('unidataset://tables/finance_metrics')
        const vaultRoot = '/tmp/test_vault'
        const resolved = resolveDatasetFile(vaultRoot, parsed)

        assert.ok(resolved)
        assert.match(resolved.filePath, /\.unimap[/\\]datasets[/\\]tables[/\\]finance_metrics\.json$/)
    })

    it('should create live binding contract with auto-derived fields', () => {
        const binding = createLiveBinding('unidataset://code/parser_ts?start=15&end=60')
        assert.equal(binding.protocolUri, 'unidataset://code/parser_ts?start=15&end=60')
        assert.equal(binding.category, 'code')
        assert.equal(binding.targetId, 'parser_ts')
        assert.equal(binding.anchor, '15-60')
        assert.equal(binding.bidirectional, true)
    })

    it('resolveDatasetAsync：Gateway 在线时优先经 dataset.read 读取 kernels.db 权威数据（即使本地无旧 JSON）', async () => {
        const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-proto-gw-'))
        try {
            const calls: Array<{ category: string; id: string }> = []
            const stubClient: DatasetReadRpcLike = {
                read: async (params) => {
                    calls.push(params)
                    return {
                        id: 'kpi_phase5',
                        name: 'Phase 5 KPI',
                        columns: ['Metric', 'Value'],
                        rows: [['Latency', '1.8ms']]
                    }
                }
            }

            // 本地磁盘无任何 JSON 文件（模拟 Phase 5 新建并仅存于 kernels.db 的数据集）
            const res = await resolveDatasetAsync(tmpVault, 'unidataset://tables/kpi_phase5?view=matrix', {
                datasetClient: stubClient
            })

            assert.equal(res.exists, true)
            assert.equal(res.source, 'gateway')
            assert.equal(res.category, 'tables')
            assert.equal(res.id, 'kpi_phase5')
            assert.deepEqual(calls, [{ category: 'tables', id: 'kpi_phase5' }])
            assert.equal((res.data as { name: string }).name, 'Phase 5 KPI')
        } finally {
            fs.rmSync(tmpVault, { recursive: true, force: true })
        }
    })

    it('resolveDatasetAsync：Gateway 离线或不可达时平滑降级回退读取本地旧 JSON 文件', async () => {
        const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-proto-fallback-'))
        try {
            const legacyFile = path.join(tmpVault, '.unimap', 'datasets', 'tables', 'legacy_kpi.json')
            fs.mkdirSync(path.dirname(legacyFile), { recursive: true })
            fs.writeFileSync(
                legacyFile,
                JSON.stringify({ id: 'legacy_kpi', name: 'Legacy Local Table', rows: [['a', '1']] }),
                'utf8'
            )

            const offlineClient: DatasetReadRpcLike = {
                read: async () => {
                    throw new Error('ECONNREFUSED 127.0.0.1:47290')
                }
            }

            const res = await resolveDatasetAsync(tmpVault, 'unidataset://tables/legacy_kpi', {
                datasetClient: offlineClient
            })

            assert.equal(res.exists, true)
            assert.equal(res.source, 'local')
            assert.equal(res.filePath, legacyFile)
            assert.equal((res.data as { name: string }).name, 'Legacy Local Table')
            assert.ok(res.gatewayError instanceof Error)
        } finally {
            fs.rmSync(tmpVault, { recursive: true, force: true })
        }
    })

    it('resolveDatasetAsync：Gateway 未命中且本地无旧 JSON 时返回 exists=false / source=none', async () => {
        const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-proto-miss-'))
        try {
            const notFoundClient: DatasetReadRpcLike = {
                read: async () => {
                    const err = new Error('数据集不存在') as Error & { code: string }
                    err.code = 'NOT_FOUND'
                    throw err
                }
            }
            const res = await resolveDatasetAsync(tmpVault, 'unidataset://tables/does_not_exist', {
                datasetClient: notFoundClient
            })
            assert.equal(res.exists, false)
            assert.equal(res.source, 'none')
            assert.equal(res.data, null)
        } finally {
            fs.rmSync(tmpVault, { recursive: true, force: true })
        }
    })

    it('saveDatasetWithFallback：在线优先写回 Gateway dataset.save，离线降级写回本地 JSON', async () => {
        const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'unidoc-proto-save-'))
        try {
            const savedPayloads: Array<{ category: string; id: string; data: unknown }> = []
            const onlineClient: DatasetReadRpcLike = {
                read: async () => null,
                save: async (params) => {
                    savedPayloads.push(params)
                    return { id: params.id }
                }
            }

            const r1 = await saveDatasetWithFallback(
                tmpVault,
                'unidataset://tables/sync_tbl',
                { columns: ['A'], rows: [['1']] },
                { datasetClient: onlineClient }
            )
            assert.equal(r1.ok, true)
            assert.equal(r1.source, 'gateway')
            assert.equal(savedPayloads.length, 1)
            assert.equal(savedPayloads[0].category, 'tables')
            assert.equal(savedPayloads[0].id, 'sync_tbl')

            // 离线降级本地落盘
            const offlineClient: DatasetReadRpcLike = {
                read: async () => null,
                save: async () => {
                    throw new Error('NETWORK_ERROR')
                }
            }
            const r2 = await saveDatasetWithFallback(
                tmpVault,
                'unidataset://tables/offline_tbl',
                { columns: ['B'], rows: [['2']] },
                { datasetClient: offlineClient }
            )
            assert.equal(r2.ok, true)
            assert.equal(r2.source, 'local')
            assert.ok(r2.filePath && fs.existsSync(r2.filePath))
            const written = JSON.parse(fs.readFileSync(r2.filePath!, 'utf8')) as { columns: string[] }
            assert.deepEqual(written.columns, ['B'])
        } finally {
            fs.rmSync(tmpVault, { recursive: true, force: true })
        }
    })
})
