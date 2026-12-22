import { describe, expect, it } from 'vitest'
import { parseUmDsl, serializeUmDsl } from '@uni/unimap-engine'
import type { Dataset, MindMapDocument, MindMapNode } from '../src/types'
import { materializeViewTable, parseCellViewUri, syncDocumentViewNodes } from '../src/services/tableViews'
import { getTableGeometry } from '../src/utils/specialNodes'

const source = 'function demo() {\r\n\treturn "</pre><script>never()</script>"\r\n}\r\n'
const formula = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
const uri = 'unidataset://tables/t%20one#cell=r%3A1:c%23a'
const ref = { datasetId: 't one', rowIds: ['r:1'], columnIds: ['c#a'], cell: true } as const

function example(): Dataset {
    return {
        id: 't one', name: 'TableDB', createdAt: 1, updatedAt: 1,
        columns: [{id: 'c#a', name: 'A'}, {id: 'c2', name: 'B'}],
        rows: [
            {id: 'r:1', cells: {'c#a': source, c2: formula}, cellTypes: {
                'c#a': { kind: 'code', language: 'typescript' }, c2: { kind: 'formula' },
            }},
            {id: 'r2', cells: {'c#a': '001', c2: 'second'}},
        ],
    }
}

describe('TableDB cell references', () => {
    it('recognizes only complete cell references and decodes each ID once', () => {
        expect(parseCellViewUri(uri)).toEqual(ref)
        expect(parseCellViewUri('unidataset://tables/a%252Fb#cell=r1:c2')?.datasetId).toBe('a%2Fb')
        for (const other of [`see ${uri}`, `${uri} text`, `${uri}&other=1`, `${uri}:more`,
            'unidataset://tables/t#cell=%:c', 'unidataset://tables/t#row=r',
            'unidataset://tables/t#cell=:c', 'unidataset://code/t#L1-L2']) {
            expect(parseCellViewUri(other)).toBeUndefined()
        }
    })

    it('projects types by stable IDs in any selection order and does not alias metadata', () => {
        const data = example()
        const table = materializeViewTable(data, {
            datasetId: data.id, columnIds: ['c2', 'c#a'], rowIds: ['r2', 'r:1'],
        })
        expect(table?.rows).toEqual([['second', '001'], [formula, source]])
        expect(table?.cellTypes).toEqual([[null, null], [{kind:'formula'}, {kind:'code', language:'typescript'}]])
        data.rows[0].cellTypes!['c#a'] = {kind:'formula'}
        expect(table?.cellTypes?.[1][1]).toEqual({kind:'code', language:'typescript'})
        const n: MindMapNode = {id:'n', text:'t', data: {table}, isExpanded:true, children:[]}
        const geo = getTableGeometry(n)!
        expect(geo.cellRect(2, 1).height).toBeGreaterThan(60)
        expect(geo.height).toBeGreaterThan(120)
    })

    it('preserves exact source through save, reorder, type-only updates and lost references', () => {
        const data = example()
        const tableView = parseCellViewUri(uri)!
        const doc = parseUmDsl('mindmap\n  root((Demo))').document as MindMapDocument
        doc.root.data = {tableView}
        const map = new Map([[data.id, data]])
        expect(syncDocumentViewNodes(doc, map)).toBe(1)
        const reopened = parseUmDsl(serializeUmDsl(doc)).document as MindMapDocument
        expect(reopened.root.data?.tableView).toEqual(tableView)
        expect(reopened.root.data?.table).toEqual({
            header:['A'], rows:[[source]], cellTypes:[[{kind:'code', language:'typescript'}]],
        })
        data.rows.reverse()
        data.columns.reverse()
        expect(syncDocumentViewNodes(reopened, map)).toBe(0)
        data.rows[1].cellTypes!['c#a'] = { kind:'code', language:'python' }
        expect(syncDocumentViewNodes(reopened, map)).toBe(1)
        expect(reopened.root.data?.table?.cellTypes?.[0][0]).toEqual({kind:'code', language:'python'})
        delete data.rows[1].cellTypes!['c#a']
        data.rows[1].cells['c#a'] = 'replacement'
        expect(syncDocumentViewNodes(reopened, map)).toBe(1)
        expect(reopened.root.data?.table?.cellTypes).toBeUndefined()
        data.rows.pop()
        expect(syncDocumentViewNodes(reopened, map)).toBe(0)
        expect(reopened.root.data?.table?.rows).toEqual([['replacement']])
    })

    it('does not redirect a missing or ambiguous ID to a different cell', () => {
        const data = example()
        const view = parseCellViewUri(uri)!
        data.rows.push({...data.rows[0], cells:{'c#a':'unrelated'}})
        expect(materializeViewTable(data, view)).toBeUndefined()
        data.rows.pop()
        data.columns.push({...data.columns[0]})
        expect(materializeViewTable(data, view)).toBeUndefined()
        data.columns.pop()
        delete data.rows[0].cells['c#a']
        expect(materializeViewTable(data, view)).toBeUndefined()
    })
})

it('binds pasted links and each selected element once, pinning one view without rebinding the other', async () => {
    const { bindView } = await import('../src/services/tableViews')
    const data = example()
    const binding = {revision: 7, elements: [{rowId:'r:1', columnId:'c#a', elementId:'stable:1'}]}
    data.tensorBinding = binding
    const linked = parseCellViewUri(uri+'&element=stable%3A1')!
    expect(linked?.elements).toEqual([['stable:1']])
    const pin = bindView(data,parseCellViewUri(uri)!,true)!
    const doc = parseUmDsl('mindmap\n  root((Demo))').document as MindMapDocument
    doc.root.data = {tableView: pin, table:materializeViewTable(data,pin)}
    doc.root.children.push({id:'live',text:'live',isExpanded:true,children:[],data:{tableView:linked}})
    const map = new Map([[data.id,data]])
    expect(syncDocumentViewNodes(doc,map)).toBe(1)
    data.rows[0].cells['c#a']='new version'
    binding.revision++
    const reopened = parseUmDsl(serializeUmDsl(doc)).document as MindMapDocument
    expect(syncDocumentViewNodes(reopened,map)).toBe(1)
    expect(reopened.root.data?.table?.rows).toEqual([[source]])
    expect(reopened.root.children[0].data?.table?.rows).toEqual([['new version']])
    expect(bindView(data,pin,true)?.revision).toBe(8)
    binding.elements[0].elementId='other'
    expect(materializeViewTable(data,linked)).toBeUndefined()
    expect(bindView(data,pin,true)).toBeUndefined()
    delete data.tensorBinding
    expect(materializeViewTable(data,linked)).toBeUndefined()
    expect(syncDocumentViewNodes(reopened,new Map())).toBe(0)
})
