import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    filenameFor,
    makeWrapper,
    olookFilenameFor,
    parseOlookFile,
    parseUmFile,
    serializeOlookFile,
    serializeUmFile,
} from '../dist/codec/index.js'
import {
    createMindMapDocument,
    createMindMapNode,
    type FlowDocument,
    type MindMapDocument,
} from '../dist/model/index.js'

function sampleDoc(): MindMapDocument {
    return createMindMapDocument({
        id: 'doc-1234',
        name: '项目规划 Roadmap',
        root: createMindMapNode({
            id: 'root',
            text: '中心主题',
            children: [
                createMindMapNode({ id: 'n1', text: '分支一' }),
                createMindMapNode({
                    id: 'n2',
                    text: '分支二',
                    data: { priority: 5, tags: ['x'] },
                    style: { fontSize: 18 },
                    children: [createMindMapNode({ id: 'n2-1', text: '孙节点' })],
                }),
            ],
        }),
    })
}

describe('.um codec：roundtrip', () => {
    /** DSL 解析会为子节点回填 parentId，JSON 基线需同样注入后比较 */
    function withParentIds(doc: MindMapDocument): MindMapDocument {
        const clone = JSON.parse(JSON.stringify(doc)) as MindMapDocument
        const walk = (node: MindMapDocument['root'], parentId?: string): void => {
            if (parentId) node.parentId = parentId
            for (const child of node.children) walk(child, node.id)
        }
        walk(clone.root)
        return clone
    }

    test('serialize → parse 重建出等价包装与文档（默认 DSL）', () => {
        const doc = sampleDoc()
        const raw = serializeUmFile(doc, { modified: 12345 })
        assert.ok(raw.startsWith('---'))
        const parsed = parseUmFile(raw, 'test.um')

        assert.strictEqual(parsed.app, 'Unimap')
        assert.strictEqual(parsed.version, '1.0.0')
        assert.strictEqual(parsed.created, doc.createdAt)
        assert.strictEqual(parsed.modified, 12345)
        assert.deepStrictEqual(parsed.document, withParentIds(doc))
    })

    test('pretty JSON 序列化同样可解析（format: json 向下兼容）', () => {
        const doc = sampleDoc()
        const raw = serializeUmFile(doc, { format: 'json', pretty: 2 })
        assert.ok(raw.startsWith('{') && raw.includes('\n'))
        assert.deepStrictEqual(parseUmFile(raw).document, JSON.parse(JSON.stringify(doc)))
    })

    test('makeWrapper 字段完整', () => {
        const doc = sampleDoc()
        const wrapper = makeWrapper(doc)
        assert.strictEqual(wrapper.app, 'Unimap')
        assert.strictEqual(wrapper.created, doc.createdAt)
        assert.ok(wrapper.modified > 0)
        assert.strictEqual(wrapper.document, doc)
    })

    test('流程图文档 roundtrip', () => {
        const flow: FlowDocument = {
            id: 'flow1',
            type: 'flowchart',
            name: '登录流程',
            nodes: [{ id: 's', kind: 'start', text: '开始' }],
            edges: [],
            createdAt: 1,
            updatedAt: 2,
            version: '1.0.0',
        }
        const parsed = parseUmFile(serializeUmFile(flow, { modified: 9 }))
        assert.deepStrictEqual(parsed.document, flow)
    })
})

describe('.um codec：解析校验', () => {
    test('非 Unimap/OneLook app 抛错并携带文件名', () => {
        const raw = JSON.stringify({ app: 'Other', version: '1', created: 0, modified: 0, document: {} })
        assert.throws(() => parseUmFile(raw, 'bad.um'), /无效的 Unimap 文件: bad\.um/)
    })

    test('缺 document 抛错', () => {
        const raw = JSON.stringify({ app: 'Unimap', version: '1', created: 0, modified: 0 })
        assert.throws(() => parseUmFile(raw), /无效的 Unimap 文件/)
    })

    test('非法 JSON 抛错', () => {
        assert.throws(() => parseUmFile('{not json', 'broken.um'), /无效的 Unimap 文件/)
    })
})

describe('.olook codec（向后兼容别名）', () => {
    test('parseOlookFile 解析旧版 OneLook 包装', () => {
        const doc = sampleDoc()
        const raw = JSON.stringify({
            version: '1.0.0',
            app: 'OneLook',
            created: doc.createdAt,
            modified: 42,
            document: doc,
        })
        const parsed = parseOlookFile(raw, 'legacy.olook')
        assert.strictEqual(parsed.app, 'OneLook')
        assert.deepStrictEqual(parsed.document, JSON.parse(JSON.stringify(doc)))
    })

    test('serializeOlookFile 写 OneLook 标识且可被 parseUmFile 读回', () => {
        const doc = sampleDoc()
        const raw = serializeOlookFile(doc, { modified: 7 })
        const parsed = parseUmFile(raw)
        assert.strictEqual(parsed.app, 'OneLook')
        const clone = JSON.parse(JSON.stringify(doc)) as MindMapDocument
        const walk = (node: MindMapDocument['root'], parentId?: string): void => {
            if (parentId) node.parentId = parentId
            for (const child of node.children) walk(child, node.id)
        }
        walk(clone.root)
        assert.deepStrictEqual(parsed.document, clone)
    })
})

describe('文件名生成', () => {
    test('干净语义名 + .um 扩展名（不含 id 后缀）', () => {
        assert.strictEqual(filenameFor(sampleDoc()), '项目规划_Roadmap.um')
    })

    test('特殊字符被清洗', () => {
        const doc = createMindMapDocument({ id: 'ABC12345', name: 'a/b\\c:d*e?' })
        const name = filenameFor(doc)
        assert.strictEqual(name, 'a_b_c_d_e.um')
        assert.ok(!/[\\/:*?]/.test(name))
    })

    test('olookFilenameFor 使用 .olook 扩展名', () => {
        const name = olookFilenameFor(sampleDoc())
        assert.ok(name.endsWith('.olook'))
        assert.ok(!name.endsWith('.um'))
    })
})
