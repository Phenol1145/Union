import { test, describe } from 'node:test'
import assert from 'node:assert'
import {
    isUmDsl,
    parsePointerRefDsl,
    parseUmDsl,
    parseUmFile,
    POLYMORPHIC_PROJECTIONS,
    serializePureMermaidMindmap,
    serializeUmDsl,
    serializeUmFile,
} from '../dist/index.js'
import { matchMermaidDiagramHeader } from '../dist/codec/index.js'
import {
    createMindMapDocument,
    createMindMapNode,
    type FlowDocument,
    type MindMapDocument,
    type MindMapNode,
    type PointerRefSpec,
} from '../dist/index.js'

function richDoc(): MindMapDocument {
    return createMindMapDocument({
        id: 'doc-dsl',
        name: 'English',
        root: createMindMapNode({
            id: 'root-1',
            text: 'English',
            children: [
                createMindMapNode({ id: 'n1', text: 'Title' }),
                createMindMapNode({
                    id: 'n2',
                    text: '多行\n文本 "引用"',
                    isExpanded: false,
                    position: { x: 1831.954, y: -1126.75 },
                    style: { background: '#3b82f6', fontSize: 18, fontWeight: 'bold' },
                    data: {
                        progress: 0,
                        ref: { docId: 'd1', nodeId: 'n9', docName: '概率论' },
                        tags: ['a b', 'c'],
                        note: '备注: 带分号; 与冒号:',
                        table: { header: ['x'], rows: [['1']] },
                    },
                    children: [createMindMapNode({ id: 'n2-1', text: '子节点' })],
                }),
                createMindMapNode({ id: 'n3', text: '数学(一)' }),
                createMindMapNode({ id: 'n4', text: '((形状))' }),
                createMindMapNode({ id: 'n5', text: '' }),
                createMindMapNode({ id: 'n6', text: '# 注释样' }),
                createMindMapNode({ id: 'n7', text: '算法', data: { code: { language: 'python' } } }),
                createMindMapNode({ id: 'n8', text: '空样式', style: {} }),
                createMindMapNode({
                    id: 'n9',
                    text: '概要',
                    summary: { startIndex: 0, endIndex: 2, text: '概要文本' },
                }),
            ],
        }),
        rainbowBranch: true,
        connectionStyle: 'curve',
        lastCodeLanguage: 'python',
    })
}

/** JSON 语义等价基线（parentId 由 DSL 解析自动回填） */
function jsonBaseline(doc: MindMapDocument): MindMapDocument {
    const clone = JSON.parse(JSON.stringify(doc)) as MindMapDocument
    const walk = (node: MindMapNode, parentId?: string): void => {
        if (parentId) node.parentId = parentId
        for (const child of node.children) walk(child, node.id)
    }
    walk(clone.root)
    return clone
}

describe('isUmDsl 嗅探', () => {
    test('frontmatter / mindmap 头 / BOM / 前置空行 均识别为 DSL', () => {
        assert.strictEqual(isUmDsl('---\napp: Unimap\n---\n\nmindmap\n'), true)
        assert.strictEqual(isUmDsl('mindmap\n  root((x))'), true)
        assert.strictEqual(isUmDsl('\n\n  mindmap'), true)
        assert.strictEqual(isUmDsl('\uFEFF---\nx: 1\n---'), true)
    })

    test('unimap 头为标准思维导图格式（mindmap 别名注册）', () => {
        assert.strictEqual(matchMermaidDiagramHeader('unimap'), 'mindmap')
        assert.strictEqual(matchMermaidDiagramHeader('unimap\n  root((x))'), 'mindmap')
        assert.strictEqual(isUmDsl('unimap\n  root((x))'), true)
        const w = parseUmDsl('unimap\n  root((核心))\n    分支\n', 'u.mmd')
        assert.ok(isMindMapDocument(w.document))
        assert.strictEqual(w.document.root.text, '核心')
        assert.strictEqual(w.document.root.children.length, 1)
    })

    test('JSON 与乱内容识别为非 DSL', () => {
        assert.strictEqual(isUmDsl('{"app":"Unimap"}'), false)
        assert.strictEqual(isUmDsl(''), false)
        assert.strictEqual(isUmDsl('random text'), false)
    })
})

describe('serializeUmDsl / parseUmDsl：无损往返', () => {
    test('富文档 DSL 往返 deepStrictEqual（含全部指令）', () => {
        const doc = richDoc()
        const dsl = serializeUmDsl(doc, { modified: 42 })
        const w = parseUmDsl(dsl, 'English.um')
        assert.strictEqual(w.app, 'Unimap')
        assert.strictEqual(w.version, '1.0.0')
        assert.strictEqual(w.created, doc.createdAt)
        assert.strictEqual(w.modified, 42)
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
    })

    test('解析后再序列化幂等（wrapper 输入）', () => {
        const doc = richDoc()
        const dsl = serializeUmDsl(doc, { modified: 42 })
        const w = parseUmDsl(dsl, 'x.um')
        const again = serializeUmDsl(w)
        assert.strictEqual(again, dsl)
    })

    test('文档版本与包装版本不一致时 docVersion 显式落盘', () => {
        const doc = richDoc()
        doc.version = '0.1.0'
        const w = parseUmDsl(serializeUmDsl(doc, { modified: doc.updatedAt }), 'x.um')
        assert.strictEqual(w.document.version, '0.1.0')
        assert.strictEqual(w.version, '1.0.0')
    })

    test('缺文档版本字段往返保持缺失（docVersion: null）', () => {
        const doc = richDoc()
        delete (doc as Partial<MindMapDocument>).version
        const w = parseUmDsl(serializeUmDsl(doc), 'x.um')
        assert.strictEqual('version' in w.document, false)
    })

    test('包装字段偏离文档时间戳时 created/modified 显式落盘', () => {
        const doc = richDoc()
        const w = parseUmDsl(serializeUmDsl({
            version: '2.0.0',
            app: 'OneLook',
            created: 111,
            modified: 222,
            document: doc,
        }), 'x.um')
        assert.strictEqual(w.app, 'OneLook')
        assert.strictEqual(w.version, '2.0.0')
        assert.strictEqual(w.created, 111)
        assert.strictEqual(w.modified, 222)
    })

    test('type: mindmap 缺省时不注入', () => {
        const doc = richDoc()
        delete (doc as Partial<MindMapDocument>).type
        const w = parseUmDsl(serializeUmDsl(doc), 'x.um')
        assert.strictEqual('type' in w.document, false)
    })

    test('特殊文本引用形态往返（换行/引号/形态括号/空文本/注释头）', () => {
        const texts = ['a\nb', 'he said "hi"', '((x))', '', '#hash', '%%pct', ' lead', 'trail ', 'a::b', 'root((fake))', '[x]']
        const doc = createMindMapDocument({
            id: 'd', name: 'T',
            root: createMindMapNode({
                id: 'r', text: 'T',
                children: texts.map((t, i) => createMindMapNode({ id: `c${i}`, text: t })),
            }),
        })
        const w = parseUmDsl(serializeUmDsl(doc), 'x.um')
        assert.deepStrictEqual(w.document.root.children.map(c => c.text), texts)
    })

    test('根节点特殊文本引用形态往返', () => {
        for (const rootText of ['多\n行', '含))括号', '带"引号"', '']) {
            const doc = createMindMapDocument({
                id: 'd', name: 'T',
                root: createMindMapNode({ id: 'r', text: rootText, children: [] }),
            })
            const w = parseUmDsl(serializeUmDsl(doc), 'x.um')
            assert.strictEqual(w.document.root.text, rootText)
        }
    })

    test('FlowDocument：标准 Mermaid flowchart TD 体 + %% @pos 保留往返', () => {
        const flow: FlowDocument = {
            id: 'flow1', type: 'flowchart', name: '登录流程',
            nodes: [
                { id: 's', kind: 'start', text: '开始', position: { x: 1.5, y: -2 } },
                { id: 'p', kind: 'process', text: '校验[表单]' },
                { id: 'd', kind: 'decision', text: '通过?' },
                { id: 'e2', kind: 'end', text: '结束' },
            ],
            edges: [
                { id: 'e1', from: 's', to: 'p' },
                { id: 'e2x', from: 'p', to: 'd', label: '环"路)' },
                { id: 'e3', from: 'd', to: 'e2', label: '是' },
            ],
            theme: 'dark', createdAt: 1, updatedAt: 2, version: '0.5.0',
        }
        const dsl = serializeUmDsl(flow, { modified: 99 })
        assert.ok(dsl.includes('type: flowchart'), 'frontmatter type: flowchart')
        assert.ok(dsl.includes('flowchart TD'), '标准 Mermaid flowchart 头')
        assert.ok(!dsl.includes('```json'), '不再序列化为 json 围栏')
        assert.ok(dsl.includes('%% @pos(s: 1.5, -2)'), '@pos 位置保留')
        assert.ok(dsl.includes('%% @kind(e2: end)'), '@kind(end) 保留')
        assert.ok(dsl.includes('%% @edge(e1)'), '@edge 边身份保留')
        const w = parseUmDsl(dsl, 'f.um')
        assert.deepStrictEqual(w.document, flow, 'flowchart DSL 100% 往返')
        assert.strictEqual(w.modified, 99)
        assert.strictEqual(w.created, 1)
        // 幂等
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('FlowDocument：旧版 ```json 围栏向下兼容解析', () => {
        const legacy = [
            '---',
            'app: Unimap',
            'version: "1.0.0"',
            'type: flowchart',
            'id: flow-legacy',
            'name: 旧版流程',
            'createdAt: 5',
            'updatedAt: 6',
            '---',
            '',
            '```json',
            '{"id":"flow-legacy","type":"flowchart","name":"旧版流程","nodes":[{"id":"s","kind":"start","text":"开始"}],"edges":[],"createdAt":5,"updatedAt":6,"version":"0.9.0"}',
            '```',
        ].join('\n')
        const w = parseUmDsl(legacy, 'legacy.um')
        const doc = w.document as FlowDocument
        assert.strictEqual(doc.id, 'flow-legacy')
        assert.strictEqual(doc.type, 'flowchart')
        assert.strictEqual(doc.nodes.length, 1)
        assert.strictEqual(doc.nodes[0]!.text, '开始')
        assert.strictEqual(doc.version, '0.9.0')
    })

    test('flowchart 体裸写（无 frontmatter）按图头路由为 FlowDocument', () => {
        const bare = [
            'flowchart LR',
            '  a(["开始"]) --> b["处理"] %% @pos(b: 10, 20) @edge(e0)',
            '  b -->|"重试"| a %% @edge(retry)',
        ].join('\n')
        const w = parseUmDsl(bare, 'bare.mmd')
        const doc = w.document as FlowDocument
        assert.strictEqual(doc.type, 'flowchart')
        assert.strictEqual(doc.nodes.length, 2)
        assert.strictEqual(doc.nodes[1]!.position?.x, 10)
        assert.strictEqual(doc.edges[1]!.label, '重试')
        assert.strictEqual(doc.edges[0]!.id, 'e0')
        assert.strictEqual(doc.edges[1]!.id, 'retry')
    })
})

describe('parseUmDsl：手写语法与自愈', () => {
    test('缺 ::id 节点自动生成 UUID，parentId 全量回填', () => {
        const dsl = [
            '---',
            'app: Unimap',
            '---',
            '',
            'mindmap',
            '  root((中心))',
            '    甲',
            '      乙',
            '    丙',
        ].join('\n')
        const w = parseUmDsl(dsl, 'hand.um')
        const root = w.document.root
        assert.strictEqual(root.text, '中心')
        const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
        assert.ok(isUuid(root.id))
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].children[0].parentId, root.children[0].id)
        assert.ok(root.children.every(c => c.parentId === root.id))
        assert.ok(root.children.every(c => isUuid(c.id) && c.isExpanded === true))
    })

    test('rootId frontmatter 兜底 ::id 缺失的根节点', () => {
        const dsl = '---\nrootId: my-root\n---\n\nmindmap\n  root((中心))\n'
        const w = parseUmDsl(dsl, 'h.um')
        assert.strictEqual(w.document.root.id, 'my-root')
    })

    test('::id 显式优先于 rootId', () => {
        const dsl = '---\nrootId: stale\n---\n\nmindmap\n  root((中心))::id(real)\n'
        assert.strictEqual(parseUmDsl(dsl, 'h.um').document.root.id, 'real')
    })

    test('混合缩进 / 4空格 / 注释 / 形态符号', () => {
        const dsl = [
            'mindmap',
            '  root((根))',
            '    A',
            '        A1',
            '    %% 注释行',
            '    B',
            '      ((B圆))',
            '      {{B六角}}',
            '      (B圆角)',
            '      [B方]',
        ].join('\n')
        const w = parseUmDsl(dsl, 'mix.um')
        const root = w.document.root
        assert.deepStrictEqual(root.children.map(c => c.text), ['A', 'B'])
        assert.deepStrictEqual(root.children[0].children.map(c => c.text), ['A1'])
        assert.deepStrictEqual(root.children[1].children.map(c => c.text), ['B圆', 'B六角', 'B圆角', 'B方'])
    })

    test('围栏代码块挂到 ::code 节点（codeBlock 捕获）', () => {
        const dsl = [
            'mindmap',
            '  root((根))',
            '    算法::code(typescript)',
            '      ```typescript',
            '      function evaluate() { return true; }',
            '      ```',
            '    普通',
        ].join('\n')
        const w = parseUmDsl(dsl, 'code.um')
        const node = w.document.root.children[0]
        assert.deepStrictEqual(node.data?.code, { language: 'typescript' })
        assert.deepStrictEqual(node.data?.codeBlock, {
            path: '<inline>',
            language: 'typescript',
            startLine: 1,
            lines: ['function evaluate() { return true; }'],
        })
        assert.strictEqual(w.document.root.children.length, 2)
    })

    test('围栏保留原换行、额外缩进和空行，较短标记不能截断正文，标题独立往返', () => {
        for (const marker of ['~~~~', '````']) {
            const fence = '    ' + marker + 'odd-lang\r\n      first\r\n    \r\n    ' +
                marker.slice(1) + '\n    last\r    ' + marker + '\r\n'
            const doc = parseUmDsl('mindmap\n  root((标题))\n' + fence + '    child').document
            for (const reopened of [doc, parseUmDsl(serializeUmDsl(doc)).document]) {
                assert.strictEqual(reopened.root.text, '标题')
                assert.strictEqual(reopened.root.data?.codeFence, fence)
                assert.deepStrictEqual(reopened.root.data?.codeBlock?.lines, ['  first', '', marker.slice(1), 'last'])
                assert.strictEqual(reopened.root.data?.codeBlock?.language, 'odd-lang')
                assert.strictEqual(reopened.root.children[0].text, 'child')
            }
        }
    })

    test('只有空行的围栏和旧缓存冲突时仍可分别检查原件', () => {
        const cache = { path: '<inline>', language: 'txt', startLine: 1, lines: ['old'] }
        const fence = '    ```txt\r\n    \r\n    ```'
        const doc = parseUmDsl('mindmap\n  root((标题))::data(' + JSON.stringify({ codeBlock: cache }) + ')\n' + fence).document
        assert.strictEqual(doc.root.data?.codeFence, fence)
        assert.deepStrictEqual(doc.root.data?.codeBlock, cache)
    })

    test('::ref 三形态：结构化 / unidataset URI / 裸路径', () => {
        const dsl = [
            'mindmap',
            '  root((根))',
            '    a::ref(docId=abc; nodeId=def; docName=%E6%A6%82%E7%8E%87%E8%AE%BA)',
            '    b::ref(unidataset://literature/p1)',
            '    c::ref(literature/p2)',
        ].join('\n')
        const kids = parseUmDsl(dsl, 'r.um').document.root.children
        assert.deepStrictEqual(kids[0].data?.ref, { docId: 'abc', nodeId: 'def', docName: '概率论' })
        assert.deepStrictEqual(kids[1].data?.ref, { uri: 'unidataset://literature/p1' })
        assert.deepStrictEqual(kids[2].data?.ref, { uri: 'unidataset://literature/p2' })
    })

    test('::math / ::progress(0%) / ::tags 编码 / ::data JSON 深嵌套', () => {
        const dsl = [
            'mindmap',
            '  root((根))',
            '    公式::math(E = mc^2)',
            '    零进度::progress(0%)',
            '    标签::tags(a%20b,c)',
            '    扩展::data({"table":{"header":["列A"],"rows":[["含)括号"]]}})',
        ].join('\n')
        const kids = parseUmDsl(dsl, 'd.um').document.root.children
        assert.strictEqual(kids[0].data?.math, 'E = mc^2')
        assert.strictEqual(kids[0].data?.progress, undefined)
        assert.strictEqual(kids[1].data?.progress, 0)
        assert.deepStrictEqual(kids[2].data?.tags, ['a b', 'c'])
        assert.deepStrictEqual(kids[3].data?.table, { header: ['列A'], rows: [['含)括号']] })
    })

    test('::summary 与 ::pos / ::style 全字段', () => {
        const dsl = [
            'mindmap',
            '  root((根))::pos(84,6)',
            '    概要::summary(0-2:%E6%A6%82%E8%A6%81)',
            '    样式::style(color: #fff; background: #000; fontSize: 18; fontWeight: bold; shape: rect; borderColor: #111; borderWidth: 2)',
        ].join('\n')
        const w = parseUmDsl(dsl, 's.um')
        assert.deepStrictEqual(w.document.root.position, { x: 84, y: 6 })
        const kid = w.document.root.children[0]
        assert.deepStrictEqual(kid.summary, { startIndex: 0, endIndex: 2, text: '概要' })
        assert.deepStrictEqual(w.document.root.children[1].style, {
            color: '#fff', background: '#000', fontSize: 18,
            fontWeight: 'bold', shape: 'rect', borderColor: '#111', borderWidth: 2,
        })
    })

    test('错误结构：多根 / 缺 mindmap / 缺根 / 非法 app / 非法 layout', () => {
        assert.throws(() => parseUmDsl('mindmap\n  a\n  b', 'm.um'), /存在多个根节点/)
        assert.throws(() => parseUmDsl('---\nx: 1\n---\n\nnotmindmap', 'm.um'), /缺少 mindmap/)
        assert.throws(() => parseUmDsl('mindmap\n%% 只有注释', 'm.um'), /缺少根节点/)
        assert.throws(() => parseUmDsl('---\napp: Other\n---\n\nmindmap\n  root((x))', 'm.um'), /app/)
        assert.throws(() => parseUmDsl('---\nlayout: radial\n---\n\nmindmap\n  root((x))', 'm.um'), /layout/)
        assert.throws(() => parseUmDsl('---\n---\n\nmindmap', 'm.um'), /缺少根节点/)
    })
})

describe('um.ts 集成：格式嗅探与默认 DSL', () => {
    test('serializeUmFile 默认输出 DSL，format: json 输出旧 JSON', () => {
        const doc = richDoc()
        const dsl = serializeUmFile(doc, { modified: 7 })
        assert.ok(dsl.startsWith('---'))
        assert.ok(dsl.includes('mindmap'))
        const json = serializeUmFile(doc, { format: 'json', pretty: 2 })
        assert.ok(json.startsWith('{'))
        assert.ok(json.includes('"app": "Unimap"'))
    })

    test('parseUmFile 同时接受 DSL 与旧 JSON（含 .olook）', () => {
        const doc = richDoc()
        const fromDsl = parseUmFile(serializeUmFile(doc, { modified: 7 }), 'a.um')
        const fromJson = parseUmFile(serializeUmFile(doc, { format: 'json' }), 'a.um')
        // 旧 JSON 路径不回填 parentId，注入后比较
        const injectParentIds = (d: MindMapDocument): MindMapDocument => {
            const walk = (node: MindMapNode, parentId?: string): void => {
                if (parentId) node.parentId = parentId
                for (const child of node.children) walk(child, node.id)
            }
            walk(d.root)
            return d
        }
        assert.deepStrictEqual(fromDsl.document, injectParentIds(fromJson.document))
        const olookJson = JSON.stringify({
            version: '1.0.0', app: 'OneLook', created: 1, modified: 2,
            document: JSON.parse(JSON.stringify(doc)),
        })
        assert.strictEqual(parseUmFile(olookJson, 'b.olook').app, 'OneLook')
    })

    test('宿主双重编码文本兜底', () => {
        const doc = richDoc()
        const dsl = serializeUmFile(doc)
        const w = parseUmFile(JSON.stringify(dsl), 'c.um')
        assert.strictEqual(w.document.id, doc.id)
    })
})

// ---------- 官方 Mermaid mindmap 规范移植（MMP-1..MMP-25） ----------

/** 解析裸 Mermaid mindmap DSL（无 frontmatter），返回根节点 */
function mm(dsl: string): MindMapNode {
    return parseUmDsl(dsl, 'mmp.mmd').document.root
}

describe('官方 Mermaid mindmap 规范（hierarchy）', () => {
    test('MMP-1 简单根定义 abc122', () => {
        const root = mm('mindmap\n    root')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 0)
    })

    test('MMP-2 层级导图定义', () => {
        const root = mm('mindmap\n    root\n      child1\n      child2\n')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].text, 'child1')
        assert.strictEqual(root.children[1].text, 'child2')
    })

    test('MMP-3 无 id 带形态的根（round）', () => {
        const root = mm('mindmap\n    (root)')
        assert.strictEqual(root.text, 'root')
        assert.deepStrictEqual(root.style, { shape: 'round' })
    })

    test('MMP-4 更深的层级定义', () => {
        const root = mm('mindmap\n    root\n      child1\n        leaf1\n      child2')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].text, 'child1')
        assert.strictEqual(root.children[0].children[0].text, 'leaf1')
        assert.strictEqual(root.children[1].text, 'child2')
    })

    test('MMP-5 多根非法', () => {
        assert.throws(() => mm('mindmap\n    root\n    fakeRoot'), /存在多个根节点/)
    })

    test('MMP-6 真根位置错误', () => {
        assert.throws(
            () => mm('mindmap\n          root\n        fakeRoot\n    realRootWrongPlace'),
            /存在多个根节点/,
        )
    })
})

describe('官方 Mermaid mindmap 规范（nodes）', () => {
    test('MMP-7 id + 形态（root[The root] → RECT）', () => {
        const root = mm('mindmap\n    root[The root]\n')
        // 注：字面量 `root` 是 Unimap 根标记，不作为节点 id 落位
        assert.strictEqual(root.text, 'The root')
        assert.deepStrictEqual(root.style, { shape: 'rect' })
    })

    test('MMP-8 id + round 形态（theId(child1)）', () => {
        const root = mm('mindmap\n    root\n      theId(child1)')
        assert.strictEqual(root.children.length, 1)
        const child = root.children[0]
        assert.strictEqual(child.text, 'child1')
        assert.strictEqual(child.id, 'theId')
        assert.deepStrictEqual(child.style, { shape: 'round' })
    })

    test('MMP-9 根在列 0 + id 子节点', () => {
        const root = mm('mindmap\nroot\n      theId(child1)')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 1)
        const child = root.children[0]
        assert.strictEqual(child.text, 'child1')
        assert.strictEqual(child.id, 'theId')
        assert.deepStrictEqual(child.style, { shape: 'round' })
    })

    test('MMP-10 circle 形态：root((x)) 为根标记例外，其余 id 均为 circle', () => {
        // 字面量 root((x)) 是 Unimap 无形状根标记（保证既有 .um 100% 往返）
        const rootMarker = mm('mindmap\n root((the root))\n')
        assert.strictEqual(rootMarker.text, 'the root')
        assert.strictEqual(rootMarker.children.length, 0)
        assert.strictEqual(rootMarker.style?.shape, undefined)
        // 非 root 字面量 id / 无 id 形态 → circle
        const withId = mm('mindmap\n  theId((the root))')
        assert.strictEqual(withId.text, 'the root')
        assert.deepStrictEqual(withId.style, { shape: 'circle' })
        const noId = mm('mindmap\n  ((the root))')
        assert.strictEqual(noId.text, 'the root')
        assert.deepStrictEqual(noId.style, { shape: 'circle' })
        // 显式 ::style(shape: circle) 时 root((x)) 也保留 circle
        const explicit = mm('mindmap\n  root((the root))::style(shape: circle)')
        assert.deepStrictEqual(explicit.style, { shape: 'circle' })
    })

    test('MMP-11 cloud 形态（root)the root(）', () => {
        const root = mm('mindmap\n root)the root(\n')
        assert.strictEqual(root.text, 'the root')
        assert.strictEqual(root.children.length, 0)
        assert.deepStrictEqual(root.style, { shape: 'cloud' })
    })

    test('MMP-12 bang 形态（root))the root((）', () => {
        const root = mm('mindmap\n root))the root((\n')
        assert.strictEqual(root.text, 'the root')
        assert.strictEqual(root.children.length, 0)
        assert.deepStrictEqual(root.style, { shape: 'bang' })
    })

    test('MMP-12-a hexagon 形态（root{{the root}}）', () => {
        const root = mm('mindmap\n root{{the root}}\n')
        assert.strictEqual(root.text, 'the root')
        assert.strictEqual(root.children.length, 0)
        assert.deepStrictEqual(root.style, { shape: 'hexagon' })
    })

    test('MMP-17 描述中使用节点语法（root["String containing []"]）', () => {
        const root = mm('mindmap\n    root["String containing []"]\n')
        assert.strictEqual(root.text, 'String containing []')
        assert.deepStrictEqual(root.style, { shape: 'rect' })
    })

    test('MMP-18 子节点描述中使用节点语法', () => {
        const root = mm('mindmap\n    root["String containing []"]\n      child1["String containing ()"]\n')
        assert.strictEqual(root.text, 'String containing []')
        assert.strictEqual(root.children.length, 1)
        assert.strictEqual(root.children[0].text, 'String containing ()')
        assert.strictEqual(root.children[0].id, 'child1')
    })

    test('Mermaid Markdown 字符串反引号剥离（["`**Bold**`"]）', () => {
        const root = mm('mindmap\n    root["`**Bold**`"]')
        assert.strictEqual(root.text, '**Bold**')
    })
})

describe('官方 Mermaid mindmap 规范（decorations）', () => {
    test('MMP-13 独立 ::icon 行装饰 lastNode', () => {
        const root = mm('mindmap\n    root[The root]\n    ::icon(bomb)\n')
        assert.strictEqual(root.text, 'The root')
        assert.deepStrictEqual(root.style, { shape: 'rect' })
        assert.strictEqual(root.data?.icon, 'bomb')
        assert.strictEqual(root.children.length, 0)
    })

    test('MMP-14 独立 :::class 行', () => {
        const root = mm('mindmap\n    root[The root]\n    :::m-4 p-8\n')
        assert.strictEqual(root.text, 'The root')
        assert.deepStrictEqual(root.data?.classes, ['m-4', 'p-8'])
    })

    test('MMP-15 类与图标同时设置（先类后图标）', () => {
        const root = mm('mindmap\n    root[The root]\n    :::m-4 p-8\n    ::icon(bomb)\n')
        assert.deepStrictEqual(root.data?.classes, ['m-4', 'p-8'])
        assert.strictEqual(root.data?.icon, 'bomb')
    })

    test('MMP-16 类与图标同时设置（先图标后类）', () => {
        const root = mm('mindmap\n    root[The root]\n    ::icon(bomb)\n    :::m-4 p-8\n')
        assert.strictEqual(root.data?.icon, 'bomb')
        assert.deepStrictEqual(root.data?.classes, ['m-4', 'p-8'])
    })

    test('MMP-19 类赋值行之后仍可挂更深子节点（装饰行不动缩进栈）', () => {
        const root = mm([
            'mindmap',
            '  root(Root)',
            '    Child(Child)',
            '    :::hot',
            '      a(a)',
            '      b[New Stuff]',
        ].join('\n'))
        assert.strictEqual(root.text, 'Root')
        assert.strictEqual(root.children.length, 1)
        const child = root.children[0]
        assert.strictEqual(child.text, 'Child')
        assert.strictEqual(child.id, 'Child')
        assert.deepStrictEqual(child.data?.classes, ['hot'])
        assert.strictEqual(child.children.length, 2)
        assert.strictEqual(child.children[0].text, 'a')
        assert.strictEqual(child.children[0].id, 'a')
        assert.strictEqual(child.children[1].text, 'New Stuff')
        assert.strictEqual(child.children[1].id, 'b')
    })

    test('独立装饰行支持任意 Unimap 指令（::collapsed 附加 lastNode）', () => {
        const root = mm('mindmap\n  root((R))\n    A\n    ::collapsed\n      B\n')
        const a = root.children[0]
        assert.strictEqual(a.isExpanded, false)
        assert.strictEqual(a.children[0].text, 'B')
    })
})

describe('官方 Mermaid mindmap 规范（descriptions / 空行 / 注释 / 头前行）', () => {
    test('MMP-20 无意义空行不干扰', () => {
        const root = mm('mindmap\n  root(Root)\n    Child(Child)\n      a(a)\n\n      b[New Stuff]')
        const child = root.children[0]
        assert.strictEqual(child.children.length, 2)
        assert.strictEqual(child.children[0].text, 'a')
        assert.strictEqual(child.children[1].text, 'New Stuff')
    })

    test('MMP-21 独立注释行', () => {
        const root = mm('mindmap\n  root(Root)\n    Child(Child)\n      a(a)\n\n      %% This is a comment\n      b[New Stuff]')
        const child = root.children[0]
        assert.strictEqual(child.children.length, 2)
        assert.strictEqual(child.children[1].text, 'New Stuff')
    })

    test('MMP-22 行尾注释', () => {
        const root = mm('mindmap\n  root(Root)\n    Child(Child)\n      a(a) %% This is a comment\n      b[New Stuff]')
        const child = root.children[0]
        assert.strictEqual(child.children[0].text, 'a')
        assert.strictEqual(child.children.length, 2)
        assert.strictEqual(child.children[1].text, 'New Stuff')
    })

    test('MMP-23 仅空格的行不干扰', () => {
        const root = mm('mindmap\nroot\n A\n \n\n B')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].text, 'A')
        assert.strictEqual(root.children[1].text, 'B')
    })

    test('MMP-24 mindmap 声明之前存在空格行', () => {
        const root = mm('\n \nmindmap\nroot\n A\n \n\n B')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].text, 'A')
        assert.strictEqual(root.children[1].text, 'B')
    })

    test('MMP-25 mindmap 声明之前存在空行（无空格）', () => {
        const root = mm('\n\n\nmindmap\nroot\n A\n \n\n B')
        assert.strictEqual(root.text, 'root')
        assert.strictEqual(root.children.length, 2)
        assert.strictEqual(root.children[0].text, 'A')
        assert.strictEqual(root.children[1].text, 'B')
    })

    test('%%{init: ...}%% 指令行（mindmap 之前与内部）均干净跳过', () => {
        const root = mm([
            "%%{init: {'theme':'base', 'mindmap': {'padding': 16}}}%%",
            'mindmap',
            '  root((Root))',
            "    %%{init: {'look':'handDrawn'}}%%",
            '    A',
        ].join('\n'))
        assert.strictEqual(root.text, 'Root')
        assert.strictEqual(root.children.length, 1)
        assert.strictEqual(root.children[0].text, 'A')
    })

    test('引号内的 %% 不作为注释剥离', () => {
        const root = mm('mindmap\n  root((R))\n    ["a %% b"]')
        assert.strictEqual(root.children[0].text, 'a %% b')
    })

    test('nodeWithId id 冲突时保持唯一（后到者回退 UUID）', () => {
        const root = mm('mindmap\n  root((R))\n    dup(a)\n    dup(b)')
        assert.strictEqual(root.children[0].id, 'dup')
        assert.notStrictEqual(root.children[1].id, 'dup')
        assert.strictEqual(root.children[1].text, 'b')
    })
})

describe('官方 Mermaid 形态序列化与往返', () => {
    function shapeDoc(): MindMapDocument {
        return createMindMapDocument({
            id: 'd-shapes', name: 'Shapes',
            root: createMindMapNode({
                id: 'r', text: 'Shapes',
                children: [
                    createMindMapNode({ id: 's1', text: '矩形', style: { shape: 'rect' } }),
                    createMindMapNode({ id: 's2', text: '圆角', style: { shape: 'round' } }),
                    createMindMapNode({ id: 's3', text: '圆', style: { shape: 'circle' } }),
                    createMindMapNode({ id: 's4', text: '云', style: { shape: 'cloud' } }),
                    createMindMapNode({ id: 's5', text: '爆炸', style: { shape: 'bang' } }),
                    createMindMapNode({ id: 's6', text: '六角', style: { shape: 'hexagon' } }),
                    createMindMapNode({ id: 's7', text: '菱形', style: { shape: 'diamond' } }),
                    createMindMapNode({ id: 's8', text: '椭圆', style: { shape: 'ellipse' } }),
                ],
            }),
        })
    }

    test('6 种官方形态用原生括号输出；diamond/ellipse 走 ::style', () => {
        const dsl = serializeUmDsl(shapeDoc())
        assert.ok(dsl.includes('\n    [矩形]::id(s1)\n'), 'rect -> [text]')
        assert.ok(dsl.includes('\n    (圆角)::id(s2)\n'), 'round -> (text)')
        assert.ok(dsl.includes('\n    ((圆))::id(s3)\n'), 'circle -> ((text))')
        assert.ok(dsl.includes('\n    )云(::id(s4)\n'), 'cloud -> )text(')
        assert.ok(dsl.includes('\n    ))爆炸((::id(s5)\n'), 'bang -> ))text((')
        assert.ok(dsl.includes('\n    {{六角}}::id(s6)\n'), 'hexagon -> {{text}}')
        assert.ok(dsl.includes('菱形::id(s7)::style(shape: diamond)\n'), 'diamond 走 ::style')
        assert.ok(dsl.includes('椭圆::id(s8)::style(shape: ellipse)\n'), 'ellipse 走 ::style')
    })

    test('全部形态 AST 100% 往返（deepStrictEqual）且序列化幂等', () => {
        const doc = shapeDoc()
        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        const w = parseUmDsl(dsl, 'shapes.um')
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('形态 + 不安全文本：形态内引用包裹 / rect+引用走 ::style(shape)', () => {
        const doc = createMindMapDocument({
            id: 'd2', name: 'Unsafe',
            root: createMindMapNode({
                id: 'r', text: 'R',
                children: [
                    createMindMapNode({ id: 'u1', text: '复变函数(化学)', style: { shape: 'round' } }),
                    createMindMapNode({ id: 'u2', text: 'a(b', style: { shape: 'rect' } }),
                    createMindMapNode({ id: 'u3', text: 'x(y', style: { shape: 'circle' } }),
                    createMindMapNode({ id: 'u4', text: 'x(y', style: { shape: 'cloud' } }),
                    createMindMapNode({ id: 'u5', text: 'x(y', style: { shape: 'bang' } }),
                    createMindMapNode({ id: 'u6', text: 'x(y', style: { shape: 'hexagon' } }),
                ],
            }),
        })
        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('("复变函数(化学)")'), 'round 内引用')
        assert.ok(dsl.includes('["a(b"]::id(u2)::style(shape: rect)'), 'rect+引用走 ::style(shape: rect)')
        assert.ok(dsl.includes('(("x(y"))'))
        assert.ok(dsl.includes(')"x(y"('))
        assert.ok(dsl.includes('))"x(y"(('))
        assert.ok(dsl.includes('{{"x(y"}}'))
        const w = parseUmDsl(dsl, 'unsafe.um')
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('根节点 circle：root((x)) 标记 + 显式 ::style(shape: circle) 往返', () => {
        const doc = createMindMapDocument({
            id: 'd3', name: 'RootCircle',
            root: createMindMapNode({ id: 'r', text: '中心(圆)', style: { shape: 'circle' }, children: [] }),
        })
        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('root(["中心(圆)"])::id(r)::style(shape: circle)'))
        const w = parseUmDsl(dsl, 'rc.um')
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('根节点其余官方形态原生输出（root[text] / root(text) / root)x( ...）', () => {
        for (const [shape, expect] of [
            ['rect', 'root[根矩形]'],
            ['round', 'root(根圆角)'],
            ['cloud', 'root)根云('],
            ['bang', 'root))根爆炸(('],
            ['hexagon', 'root{{根六角}}'],
        ] as const) {
            const doc = createMindMapDocument({
                id: 'd4', name: 'R',
                root: createMindMapNode({ id: 'r', text: `根${shape === 'rect' ? '矩形' : shape === 'round' ? '圆角' : shape === 'cloud' ? '云' : shape === 'bang' ? '爆炸' : '六角'}`, style: { shape }, children: [] }),
            })
            const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
            assert.ok(dsl.includes(expect), `${shape} -> ${expect}`)
            const w = parseUmDsl(dsl, 'rs.um')
            assert.deepStrictEqual(w.document, jsonBaseline(doc))
            assert.strictEqual(serializeUmDsl(w), dsl)
        }
    })

    test(':::classes 序列化为 :::c1 c2 并 100% 往返', () => {
        const doc = createMindMapDocument({
            id: 'd5', name: 'C',
            root: createMindMapNode({
                id: 'r', text: 'R',
                children: [createMindMapNode({ id: 'c1', text: '热', data: { classes: ['hot', 'm-4'] } })],
            }),
        })
        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('热:::hot m-4::id(c1)'))
        const w = parseUmDsl(dsl, 'cls.um')
        assert.deepStrictEqual(w.document.root.children[0].data?.classes, ['hot', 'm-4'])
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('不安全文本 Mermaid 安全引用（复变函数(化学) / *Algorithm(4th Edition)*）', () => {
        const doc = createMindMapDocument({
            id: 'd6', name: 'UnsafeQuote',
            root: createMindMapNode({
                id: 'r', text: '课程',
                children: [
                    createMindMapNode({ id: 'q1', text: '复变函数(化学)' }),
                    createMindMapNode({ id: 'q2', text: '*Algorithm(4th Edition)*' }),
                    createMindMapNode({ id: 'q3', text: '花{括}号' }),
                    createMindMapNode({ id: 'q4', text: '百分%%之' }),
                ],
            }),
        })
        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('["复变函数(化学)"]'))
        assert.ok(dsl.includes('["*Algorithm(4th Edition)*"]'))
        assert.ok(dsl.includes('["花{括}号"]'))
        assert.ok(dsl.includes('["百分%%之"]'))
        const w = parseUmDsl(dsl, 'uq.um')
        assert.deepStrictEqual(w.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(w), dsl)
    })

    test('行内 :::class（node[text]:::hot）→ data.classes', () => {
        const root = mm('mindmap\n  root((R))\n    node[文本]:::hot\n')
        const child = root.children[0]
        assert.strictEqual(child.text, '文本')
        assert.deepStrictEqual(child.style, { shape: 'rect' })
        assert.deepStrictEqual(child.data?.classes, ['hot'])
    })

    test('::icon 独立行后更深缩进子节点仍挂 lastNode（MMP-19 变体）', () => {
        const root = mm('mindmap\n  root((R))\n    A\n    ::icon(bomb)\n      B\n')
        const a = root.children[0]
        assert.strictEqual(a.data?.icon, 'bomb')
        assert.strictEqual(a.children.length, 1)
        assert.strictEqual(a.children[0].text, 'B')
    })

    test('isUmDsl 接受 %% 注释头（.mmd 嗅探）', () => {
        assert.strictEqual(isUmDsl("%%{init: {'theme':'dark'}}%%\nmindmap\n  root((x))"), true)
    })
})

// ---------- Mermaid 多图文档（MermaidDiagramDocument） ----------

import { isMermaidDiagramDocument, isMindMapDocument, type MermaidDiagramDocument } from '../dist/index.js'

const MULTI_DIAGRAM_SAMPLES: Array<{ kind: string; dsl: string }> = [
    {
        kind: 'sequence',
        dsl: [
            'sequenceDiagram',
            '    actor Alice',
            '    participant Bob',
            '    Alice->>Bob: 你好',
            '    Bob-->>Alice: 好',
        ].join('\n'),
    },
    {
        kind: 'class',
        dsl: [
            'classDiagram',
            '    class Animal {',
            '        +String name',
            '        +speak()',
            '    }',
            '    Animal <|-- Dog',
        ].join('\n'),
    },
    {
        kind: 'state',
        dsl: [
            'stateDiagram-v2',
            '    [*] --> Idle',
            '    Idle --> Running : start',
            '    Running --> [*]',
        ].join('\n'),
    },
    {
        kind: 'er',
        dsl: [
            'erDiagram',
            '    USER ||--o{ ORDER : places',
            '    ORDER {',
            '        string id',
            '    }',
        ].join('\n'),
    },
    {
        kind: 'gantt',
        dsl: [
            'gantt',
            '    title 项目排期',
            '    dateFormat YYYY-MM-DD',
            '    section 设计',
            '    调研 :a1, 2026-01-01, 7d',
        ].join('\n'),
    },
    {
        kind: 'pie',
        dsl: [
            'pie title 时间分配',
            '    "工作" : 60',
            '    "休息" : 40',
        ].join('\n'),
    },
    {
        kind: 'kanban',
        dsl: [
            'kanban',
            '    Todo',
            '        需求整理',
            '    Done',
            '        立项',
        ].join('\n'),
    },
    {
        kind: 'xychart',
        dsl: [
            'xychart-beta',
            '    title "销量"',
            '    x-axis [1月, 2月]',
            '    bar [10, 20]',
        ].join('\n'),
    },
    {
        kind: 'c4',
        dsl: [
            'C4Context',
            '    title 系统',
            '    Person(user, 用户)',
            '    System(sys, 系统)',
            '    Rel(user, sys, 使用)',
        ].join('\n'),
    },
]

describe('MermaidDiagramDocument：多图 DSL 编解码', () => {
    for (const { kind, dsl } of MULTI_DIAGRAM_SAMPLES) {
        test(`${kind}：frontmatter type=diagram 往返（dsl 原文保留）`, () => {
            const doc: MermaidDiagramDocument = {
                id: `dia-${kind}`, type: 'diagram', diagramKind: kind,
                name: `${kind} 文档`, dsl,
                createdAt: 10, updatedAt: 20, version: '1.0.0',
            }
            const raw = serializeUmDsl(doc, { modified: 33 })
            assert.ok(raw.includes('type: diagram'), 'frontmatter type: diagram')
            assert.ok(raw.includes(`diagramKind: ${kind}`), 'diagramKind 落盘')
            assert.ok(raw.includes(dsl), 'dsl 原文落盘')
            const w = parseUmDsl(raw, `${kind}.um`)
            assert.ok(isMermaidDiagramDocument(w.document), `${kind} 解析为 MermaidDiagramDocument`)
            assert.deepStrictEqual(w.document, doc, `${kind} 100% 往返`)
            assert.strictEqual(w.modified, 33)
            assert.strictEqual(w.created, 10)
            // 幂等
            assert.strictEqual(serializeUmDsl(w), raw)
        })

        test(`${kind}：裸 .mmd 图源（无 frontmatter）按图头自动路由`, () => {
            const w = parseUmDsl(dsl, `${kind}.mmd`)
            assert.ok(isMermaidDiagramDocument(w.document), `${kind} 裸图源识别`)
            assert.strictEqual(w.document.diagramKind, kind)
            assert.strictEqual(w.document.dsl, dsl, 'dsl 原文无损')
        })
    }

    test('title 行作为缺省文档名（pie title / gantt title）', () => {
        const w = parseUmDsl('pie title 时间分配\n    "a" : 1\n', 't.mmd')
        assert.strictEqual(w.document.name, '时间分配')
    })

    test('C4Container 头别名归并为 c4 kind', () => {
        const w = parseUmDsl('C4Container\n    Container(c, 网关)\n', 'c4b.mmd')
        assert.strictEqual(w.document.diagramKind, 'c4')
    })

    test('graph 别名头路由为 flowchart 文档', () => {
        const w = parseUmDsl('graph TD\n  a-->b\n', 'g.mmd')
        assert.strictEqual(w.document.type, 'flowchart')
    })

    test('isUmDsl 嗅探全部多图头', () => {
        for (const { dsl } of MULTI_DIAGRAM_SAMPLES) {
            assert.strictEqual(isUmDsl(dsl), true, dsl.split('\n')[0])
        }
        assert.strictEqual(isUmDsl('sequenceDiagram'), true)
        assert.strictEqual(isUmDsl('gantt\n  title x'), true)
    })
})

describe('serializePureMermaidMindmap：纯净标准 Mermaid mindmap 输出', () => {
    test('不含 YAML frontmatter（---）与 ::id / ::pos / ::style 等尾注，保留干净缩进与树结构', () => {
        const doc = createMindMapDocument({
            id: 'pure-doc',
            name: '架构设计',
            root: createMindMapNode({
                id: 'r1',
                text: '架构设计',
                position: { x: 100, y: 200 },
                children: [
                    createMindMapNode({
                        id: 'c1',
                        text: '核心模块',
                        style: { background: '#3b82f6', fontWeight: 'bold' },
                        data: { progress: 80, note: '重要备注' },
                        children: [
                            createMindMapNode({ id: 'c1-1', text: '解析器', style: { shape: 'round' } }),
                            createMindMapNode({ id: 'c1-2', text: '数学(一)' }),
                        ],
                    }),
                    createMindMapNode({ id: 'c2', text: '存储层', isExpanded: false }),
                ],
            }),
        })

        const pure = serializePureMermaidMindmap(doc)
        assert.ok(pure.startsWith('mindmap\n'), '应以 mindmap 开头')
        assert.ok(!pure.includes('---'), '不应包含 YAML frontmatter')
        assert.ok(!pure.includes('::id('), '不应包含 ::id 尾注')
        assert.ok(!pure.includes('::pos('), '不应包含 ::pos 尾注')
        assert.ok(!pure.includes('::style('), '不应包含 ::style 尾注')
        assert.ok(!pure.includes('::collapsed'), '不应包含 ::collapsed 尾注')
        assert.ok(!pure.includes('::note('), '不应包含 ::note 尾注')
        assert.strictEqual(
            pure,
            [
                'mindmap',
                '  root((架构设计))',
                '    核心模块',
                '      (解析器)',
                '      ["数学(一)"]',
                '    存储层',
                '',
            ].join('\n'),
        )

        // 纯 Mermaid 可再次被 parseUmDsl 无损解析回等价节点树
        const reparsed = parseUmDsl(pure, '架构设计.mmd')
        assert.ok(isMindMapDocument(reparsed.document))
        assert.strictEqual(reparsed.document.root.text, '架构设计')
        assert.strictEqual(reparsed.document.root.children.length, 2)
        assert.strictEqual(reparsed.document.root.children[0]!.text, '核心模块')
        assert.strictEqual(reparsed.document.root.children[0]!.children[0]!.text, '解析器')
        assert.strictEqual(reparsed.document.root.children[0]!.children[0]!.style?.shape, 'round')
        assert.strictEqual(reparsed.document.root.children[0]!.children[1]!.text, '数学(一)')
        assert.strictEqual(reparsed.document.root.children[1]!.text, '存储层')
    })

    test('兼容 UmFile 包装输入且同样剥离所有非标准元数据', () => {
        const doc = createMindMapDocument({
            id: 'wrap-doc',
            name: '包装导图',
            root: createMindMapNode({
                id: 'root-wrap',
                text: '包装导图',
                children: [createMindMapNode({ id: 'n1', text: '子节点' })],
            }),
        })
        const pure = serializePureMermaidMindmap({
            version: '1.0.0',
            app: 'Unimap',
            created: 1,
            modified: 2,
            document: doc,
        })
        assert.strictEqual(pure, 'mindmap\n  root((包装导图))\n    子节点\n')
    })
})

describe('::pref 多态指针编解码与无损往返', () => {
    test('全 9 种投影类型 + alias + 嵌套 params + 特殊字符 .um 无损往返与幂等', () => {
        const specs: PointerRefSpec[] = POLYMORPHIC_PROJECTIONS.map((projection, i) => ({
            pointerId: `ptr://ns_${i}/item?a=1;b=(x)&q=中文)`,
            projection,
            ...(i % 2 === 0 ? { alias: `别名_${i}; k=v (unbalanced) "quoted" 100%` } : {}),
            ...(i % 3 === 0 ? {
                params: {
                    nested: { depth: 2, flags: [true, false, null], expr: 'a > (b); x=1' },
                    columns: ['title', 'author'],
                },
            } : {}),
        }))

        const doc = createMindMapDocument({
            id: 'doc-pref',
            name: 'PrefRoundtrip',
            root: createMindMapNode({
                id: 'r-pref',
                text: 'Root',
                children: specs.map((pointerRef, idx) => createMindMapNode({
                    id: `p-${idx}`,
                    text: `Node ${idx}`,
                    data: { pointerRef },
                })),
            }),
        })

        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('::pref('), '应序列化为 ::pref 指令')
        assert.ok(!dsl.includes('::data('), 'pointerRef 不应泄漏到 ::data')

        const parsed = parseUmDsl(dsl, 'pref.um')
        assert.deepStrictEqual(parsed.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(parsed), dsl)

        // parseUmFile / serializeUmFile 同样无损
        const fileDsl = serializeUmFile(doc, { modified: doc.updatedAt })
        const fileParsed = parseUmFile(fileDsl, 'pref.um')
        assert.deepStrictEqual(fileParsed.document, jsonBaseline(doc))
    })

    test('data.pointerRef 与传统 data.ref 共存且互不干扰', () => {
        const doc = createMindMapDocument({
            id: 'doc-coexist',
            name: 'Coexist',
            root: createMindMapNode({
                id: 'r-co',
                text: 'Root',
                children: [
                    createMindMapNode({
                        id: 'n-co',
                        text: 'Both',
                        data: {
                            ref: { docId: 'legacy-doc', nodeId: 'legacy-node', docName: '旧引用;名' },
                            pointerRef: {
                                pointerId: 'unidataset://papers/paper-42',
                                projection: 'citation',
                                alias: 'Attention Is All You Need',
                                params: { page: 3, highlight: ['eq-1', 'fig-2'] },
                            },
                        },
                    }),
                ],
            }),
        })

        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        assert.ok(dsl.includes('::ref('))
        assert.ok(dsl.includes('::pref('))
        assert.ok(!dsl.includes('::data('))

        const parsed = parseUmDsl(dsl, 'coexist.um')
        assert.deepStrictEqual(parsed.document, jsonBaseline(doc))
        assert.strictEqual(serializeUmDsl(parsed), dsl)
    })

    test('parsePointerRefDsl 手写形态与容错：裸指针 / pointerId 别名 / 非法 projection 回落 / 非法 params 忽略', () => {
        assert.deepStrictEqual(
            parsePointerRefDsl('unidataset%3A%2F%2Fliterature%2Fp1', 'hand.um'),
            { pointerId: 'unidataset://literature/p1', projection: 'card' },
        )
        assert.deepStrictEqual(
            parsePointerRefDsl('pointerId=custom-1; projection=unknown_mode; alias=%E6%B5%8B%E8%AF%95; params={broken', 'hand.um'),
            { pointerId: 'custom-1', projection: 'card', alias: '测试' },
        )
        assert.throws(() => parsePointerRefDsl('   ', 'bad.um'), /::pref 参数为空/)
        assert.throws(() => parsePointerRefDsl('projection=table', 'bad.um'), /::pref 缺少 pointerId/)
        assert.throws(() => parsePointerRefDsl('id=', 'bad.um'), /::pref 缺少 pointerId/)

        const parsed = parseUmDsl('mindmap\n  root((R))\n    Item::pref(unidataset://ds/1)\n', 'bare-pref.um')
        assert.deepStrictEqual(parsed.document.root.children[0]?.data?.pointerRef, {
            pointerId: 'unidataset://ds/1',
            projection: 'card',
        })
    })

    test('serializePureMermaidMindmap 剥离 ::pref 指令', () => {
        const doc = createMindMapDocument({
            id: 'pure-pref',
            name: 'PurePref',
            root: createMindMapNode({
                id: 'r',
                text: 'Root',
                children: [
                    createMindMapNode({
                        id: 'c',
                        text: 'PointerNode',
                        data: { pointerRef: { pointerId: 'p1', projection: 'table' } },
                    }),
                ],
            }),
        })
        const pure = serializePureMermaidMindmap(doc)
        assert.ok(!pure.includes('::pref('))
        assert.strictEqual(pure, 'mindmap\n  root((Root))\n    PointerNode\n')
    })
})
