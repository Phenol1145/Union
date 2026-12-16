import { describe, expect, it } from 'vitest'
import {
    createMindMapDocument,
    createMindMapNode,
    defaultMeasureNode,
    parsePointerRefDsl,
    parseUmDsl,
    parseUmFile,
    POLYMORPHIC_PROJECTIONS,
    serializeUmDsl,
    serializeUmFile,
    type MindMapDocument,
    type MindMapNode,
    type PointerRefSpec,
    type PolymorphicProjection,
} from '@uni/unimap-engine'

function jsonBaseline(doc: MindMapDocument): MindMapDocument {
    const clone = JSON.parse(JSON.stringify(doc)) as MindMapDocument
    const walk = (node: MindMapNode, parentId?: string): void => {
        if (parentId) node.parentId = parentId
        for (const child of node.children) walk(child, node.id)
    }
    walk(clone.root)
    return clone
}

describe('@uni/unimap-engine Track 1B ::pref & layout sizing', () => {
    it('losslessly round-trips data.pointerRef with alias, nested params, special chars, and legacy data.ref', () => {
        const children = POLYMORPHIC_PROJECTIONS.map((projection, idx) => {
            const pointerRef: PointerRefSpec = {
                pointerId: `unidataset://vault/item_${idx}?filter=a=1;b=(c)&name=测试)`,
                projection,
                alias: `Alias_${idx}; eq=1 (raw) "q" 50%`,
                params: {
                    nested: {
                        tags: ['alpha', 'beta)gamma', '中文;='],
                        limit: 20 + idx,
                        enabled: idx % 2 === 0,
                    },
                },
            }
            return createMindMapNode({
                id: `node-${idx}`,
                text: `Node ${projection}`,
                data: {
                    pointerRef,
                    ...(idx === 0 ? { ref: { docId: 'legacy-1', nodeId: 'n-9', docName: 'Legacy Map' } } : {}),
                },
            })
        })

        const doc = createMindMapDocument({
            id: 'doc-vitest-pref',
            name: 'PointerRefRoundtrip',
            root: createMindMapNode({ id: 'root-pref', text: 'Root', children }),
        })

        const dsl = serializeUmDsl(doc, { modified: doc.updatedAt })
        expect(dsl).toContain('::pref(')
        expect(dsl).toContain('::ref(')
        expect(dsl).not.toContain('::data(')

        const parsedDsl = parseUmDsl(dsl, 'roundtrip.um')
        expect(parsedDsl.document).toEqual(jsonBaseline(doc))
        expect(serializeUmDsl(parsedDsl)).toBe(dsl)

        const fileRaw = serializeUmFile(doc, { modified: doc.updatedAt })
        const parsedFile = parseUmFile(fileRaw, 'roundtrip.um')
        expect(parsedFile.document).toEqual(jsonBaseline(doc))
    })

    it('parses bare pointer strings, pointerId alias, invalid projection fallback, and invalid params safely', () => {
        expect(parsePointerRefDsl('unidataset://notes/42', 'test.um')).toEqual({
            pointerId: 'unidataset://notes/42',
            projection: 'card',
        })
        expect(
            parsePointerRefDsl('pointerId=ptr-7; projection=nonexistent; alias=A%20B; params={not-json', 'test.um'),
        ).toEqual({
            pointerId: 'ptr-7',
            projection: 'card',
            alias: 'A B',
        })
        expect(() => parsePointerRefDsl('', 'test.um')).toThrow()
        expect(() => parsePointerRefDsl('projection=badge', 'test.um')).toThrow()
    })

    it('allocates deterministic box sizes per projection in defaultMeasureNode and respects larger text', () => {
        const measureProj = (projection: PolymorphicProjection, text = 'Ref') =>
            defaultMeasureNode(createMindMapNode({
                id: `m-${projection}`,
                text,
                data: { pointerRef: { pointerId: 'p1', projection } },
            }))

        expect(measureProj('badge')).toEqual({ width: 180, height: 38 })
        expect(measureProj('card')).toEqual({ width: 280, height: 110 })
        expect(measureProj('citation')).toEqual({ width: 280, height: 110 })

        for (const projection of ['table', 'code', 'tree', 'cards', 'graph', 'markdown'] as const) {
            expect(measureProj(projection)).toEqual({ width: 320, height: 160 })
        }

        expect(measureProj('badge', 'a'.repeat(50))).toEqual({ width: 300, height: 38 })
        const tall = measureProj('card', Array.from({ length: 10 }, (_, i) => `row-${i}`).join('\n'))
        expect(tall.width).toBe(280)
        expect(tall.height).toBeGreaterThan(110)
    })
})
