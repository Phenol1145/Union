import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import {
    parseDocument,
    serializeDocument,
    extractOutline,
    extractReferencedResources
} from '../src/core/document'
import { UnidocDocument } from '../src/core/types'

describe('Unidoc Document & Live Block Engine', () => {
    it('should parse native .udoc JSON format', () => {
        const udocJson = JSON.stringify({
            version: 1,
            id: 'doc_101',
            title: 'Q4 研发战略总览',
            createdAt: 1730000000000,
            updatedAt: 1730000000000,
            blocks: [
                {
                    id: 'blk_h1',
                    type: 'heading',
                    content: 'Q4 研发战略总览',
                    meta: { level: 1 }
                },
                {
                    id: 'blk_p1',
                    type: 'paragraph',
                    content: '这是首个长文说明段落。'
                },
                {
                    id: 'blk_table',
                    type: 'live-table',
                    content: '',
                    meta: { caption: '交付周期对比' },
                    live: {
                        protocolUri: 'unidataset://tables/delivery_cycle',
                        category: 'tables',
                        targetId: 'delivery_cycle',
                        bidirectional: true
                    }
                }
            ]
        })

        const doc = parseDocument(udocJson, 'test.udoc')
        assert.equal(doc.title, 'Q4 研发战略总览')
        assert.equal(doc.blocks.length, 3)
        assert.equal(doc.blocks[0].type, 'heading')
        assert.equal(doc.blocks[2].type, 'live-table')
        assert.equal(doc.blocks[2].live?.protocolUri, 'unidataset://tables/delivery_cycle')
    })

    it('should parse markdown with custom live block container directives', () => {
        const mdText = `# 全局架构调研

本章节探讨分布式图谱与长文活块的拓扑结合。

:::live-table{src="unidataset://tables/cluster_metrics" caption="集群吞吐指标"}
:::

:::live-literature{src="unidataset://literature/attention_paper" caption="Transformer 原著"}
:::

\`\`\`typescript
export function computeTopology(): void {
    console.log("running");
}
\`\`\`

> 核心洞见：活块驱动的实时研究报告才是知识生产力的未来。
`

        const doc = parseDocument(mdText, 'research.md')
        assert.equal(doc.title, '全局架构调研')
        assert.ok(doc.blocks.length >= 5)

        const liveTable = doc.blocks.find((b) => b.type === 'live-table')
        assert.ok(liveTable)
        assert.equal(liveTable?.live?.protocolUri, 'unidataset://tables/cluster_metrics')
        assert.equal(liveTable?.meta?.caption, '集群吞吐指标')

        const liveLit = doc.blocks.find((b) => b.type === 'live-literature')
        assert.ok(liveLit)
        assert.equal(liveLit?.live?.protocolUri, 'unidataset://literature/attention_paper')

        const codeBlock = doc.blocks.find((b) => b.type === 'code')
        assert.ok(codeBlock)
        assert.equal(codeBlock?.meta?.language, 'typescript')
    })

    it('should round-trip serialize document back to markdown preserving live blocks', () => {
        const initialDoc: UnidocDocument = {
            version: 1,
            id: 'doc_rt',
            title: 'Roundtrip Test',
            createdAt: 1000,
            updatedAt: 1000,
            blocks: [
                {
                    id: 'b1',
                    type: 'heading',
                    content: '章节标题',
                    meta: { level: 2 }
                },
                {
                    id: 'b2',
                    type: 'paragraph',
                    content: '这是段落内容。'
                },
                {
                    id: 'b3',
                    type: 'live-code',
                    content: '// cached slice',
                    meta: { caption: '入口函数' },
                    live: {
                        protocolUri: 'unidataset://code/entry_point?start=1&end=20',
                        category: 'code',
                        targetId: 'entry_point',
                        bidirectional: true
                    }
                }
            ]
        }

        const serializedMd = serializeDocument(initialDoc, 'markdown')
        assert.match(serializedMd, /## 章节标题/)
        assert.match(serializedMd, /:::live-code\{src="unidataset:\/\/code\/entry_point\?start=1&end=20" caption="入口函数"\}/)

        // 再度反向解析
        const parsedAgain = parseDocument(serializedMd, 'test.md')
        assert.equal(parsedAgain.blocks.length, 3)
        assert.equal(parsedAgain.blocks[0].type, 'heading')
        assert.equal(parsedAgain.blocks[2].type, 'live-code')
        assert.equal(parsedAgain.blocks[2].live?.protocolUri, 'unidataset://code/entry_point?start=1&end=20')
    })

    it('should extract outline hierarchy and referenced resources', () => {
        const doc: UnidocDocument = {
            version: 1,
            id: 'doc_outline',
            title: '大纲与资源测试',
            createdAt: 1000,
            updatedAt: 1000,
            blocks: [
                { id: 'h1', type: 'heading', content: '第一章 绪论', meta: { level: 1 } },
                { id: 'p1', type: 'paragraph', content: '介绍内容' },
                { id: 'h2', type: 'heading', content: '1.1 背景与动机', meta: { level: 2 } },
                {
                    id: 'l1',
                    type: 'live-table',
                    meta: { caption: '性能对照表' },
                    live: {
                        protocolUri: 'unidataset://tables/perf_benchmark',
                        category: 'tables',
                        targetId: 'perf_benchmark',
                        bidirectional: true
                    }
                },
                {
                    id: 'l2',
                    type: 'live-graph',
                    meta: { caption: '系统拓扑网' },
                    live: {
                        protocolUri: 'unidataset://graphs/system_topology',
                        category: 'graphs',
                        targetId: 'system_topology',
                        bidirectional: true
                    }
                }
            ]
        }

        const outline = extractOutline(doc)
        assert.equal(outline.length, 4) // 2 headings + 2 live blocks
        assert.equal(outline[0].title, '第一章 绪论')
        assert.equal(outline[1].title, '1.1 背景与动机')
        assert.equal(outline[2].isLiveBlock, true)

        const resources = extractReferencedResources(doc)
        assert.equal(resources.length, 2)
        assert.equal(resources[0].category, 'tables')
        assert.equal(resources[0].targetId, 'perf_benchmark')
        assert.equal(resources[1].category, 'graphs')
        assert.equal(resources[1].targetId, 'system_topology')
    })
})
