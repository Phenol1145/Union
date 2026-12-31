import { checkEntityViews, constructRender, type EntityView, type RenderKind, type RenderTerm } from '@uni/presentation'
import { parseBasic } from '@uni/unidataset/medium'
import { toRaw } from 'vue'
import type { MindMapNode, NodeData } from '@/types'
import { nodeQuery } from '@uni/unimap-engine'
import { previewCode } from '@/services/codeViews'
import { isTypedBlockNode, isEdgeTypeNode, getEffectiveNodeType, isTypeCompatible,
    type UnionTypeSchema, type UnionTypeSlot } from './typedNodes'

export const renderLabels: Record<RenderKind, string> = {
    math: '公式', table: '表格', code: '代码', markdown: 'Markdown', source: '原文',
}
// These identifiers cannot collide with user-defined IDs, including after a catalog refresh.
const builtins: readonly EntityView[] = (Object.keys(renderLabels) as RenderKind[]).map(kind =>
    ({ id: '@' + kind, kind, label: renderLabels[kind] }))
export const nativeView = '@native'

type Presentation = { kind?: RenderKind; label?: string; issue?: string }
const display = new WeakMap<MindMapNode, Presentation>()
export const entityRender = (node: MindMapNode) => display.get(toRaw(node))

export function canChooseDisplay(node?: MindMapNode | null) {
    const d = node?.data
    if (!node || !isTypedBlockNode(node) || d?.pointerRef || d?.graphView || d?.excerptView) return false
    if (d?.query === undefined) return true
    const query = nodeQuery(node)
    return query?.view === 'table' && (query.source === 'inline' || query.source === 'table')
}

export function entityChoices(node: MindMapNode, schema?: UnionTypeSchema): readonly EntityView[] {
    if (!canChooseDisplay(node)) return []
    try { checkEntityViews(schema?.entityViews, schema?.slots ?? []) }
    catch { return [] }
    return schema?.entityViews?.length ? schema.entityViews : builtins
}

function values(node: MindMapNode, slot: UnionTypeSlot) {
    const hubs = node.children.filter(n => isEdgeTypeNode(n) && n.data?.edgeRole === slot.role)
    if (hubs.length > 1) throw new Error('字段「' + slot.label + '」重复')
    const items = hubs[0]?.children ?? []
    if (items.length > 1 && ['one', '1', '?'].includes(slot.multiplicity ?? '')) {
        throw new Error('字段「' + slot.label + '」只允许一个值')
    }
    for (const item of items) {
        const actual = item.data?.valueType
        if (isEdgeTypeNode(item) || !isTypeCompatible(getEffectiveNodeType(item), slot.targetType) ||
            (actual && slot.valueType && actual !== slot.valueType)) throw new Error('字段「' + slot.label + '」类型不匹配')
        const scalar = slot.valueType ?? actual
        if (scalar) {
            try { parseBasic(scalar, item.text) }
            catch { throw new Error('字段「' + slot.label + '」不符合 ' + scalar) }
        }
    }
    return items
}

function body(node: MindMapNode) {
    if (node.data?.codeView || node.data?.codeFence || node.data?.codeBlock) {
        const code = previewCode(node)
        if (code.status === 'missing') throw new Error('代码来源不可用')
        return code.source
    }
    return node.text
}

function compileView(node: MindMapNode, view: EntityView, schema?: UnionTypeSchema): RenderTerm {
    const slot = view.role ? schema?.slots.find(s => s.role === view.role) : undefined
    if (view.role && !slot) throw new Error('显示方式引用的字段已不存在')
    const items = slot ? values(node, slot) : [node]
    if (slot && items.length === 0) throw new Error('字段「' + slot.label + '」暂无值')
    const target = items[0]
    if (view.kind === 'table') {
        const grid = items.length === 1 && target.data?.table
        if (grid) return constructRender('table', {header:grid.header, rows:grid.rows})
        if (target.data?.tableView && !grid) throw new Error('表格来源不可用')
        const rows = slot ? items.map(item => [slot.label, body(item)]) : [['正文', body(node)]]
        if (!slot) {
            for (const s of schema?.slots ?? []) {
                for (const item of values(node,s)) rows.push([s.label, body(item)])
            }
        }
        return constructRender('table', {header:['字段','值'],rows})
    }
    if (items.length !== 1) throw new Error('字段「' + slot?.label + '」有多个值，请使用表格显示')
    const source = body(target)
    if (target.data?.valueType) parseBasic(target.data.valueType, source)
    switch (view.kind) {
        case 'math': return constructRender('math', {latex:source})
        case 'code': return constructRender('code', {
            source, language: target.data?.code?.language || target.data?.codeBlock?.language || view.language || 'text',
        })
        case 'markdown': return constructRender('markdown', {source})
        case 'source': return constructRender('source', {source})
    }
}

/** Render on an ephemeral copy only. Editors, bindings and serialization always use the source tree. */
export function projectEntity(node: MindMapNode, schema?: UnionTypeSchema, id = node.data?.entityView?.id): MindMapNode {
    if (!canChooseDisplay(node) || id === nativeView || (!id && schema?.entityViews === undefined)) return node
    try {
        checkEntityViews(schema?.entityViews, schema?.slots ?? [])
        if (!id && !schema?.entityViews?.length) return node
        const choices = schema?.entityViews?.length ? schema.entityViews : builtins
        const view = id ? choices.find(item => item.id === id) : choices[0]
        if (!view) throw new Error('所选显示方式不可用，请重新选择')
        // Native tables and slices keep their live references and editing controls.
        if (!view.role && ((view.kind === 'table' && (node.data?.table || node.data?.tableView)) ||
            (view.kind === 'code' && !view.language && (node.data?.code || node.data?.codeView)))) return node
        const term = compileView(node,view,schema)
        const data: NodeData = {...node.data}
        for (const key of ['math','table','tableView','query','code','codeView','codeBlock','codeFence','image','icon'] as const) delete data[key]
        let text = node.text
        switch (term.kind) {
            case 'table': data.table = term.payload; break
            case 'math': text = term.payload.latex; data.math = { display:true }; break
            case 'code': text = term.payload.source; data.code = {language:term.payload.language}; break
            case 'source': case 'markdown': text = term.payload.source; break
        }
        const result = {...node, data, text}
        display.set(result, {kind:term.kind,label:view.label})
        return result
    } catch (error) {
        const result = {...node}
        display.set(result, {issue: error instanceof Error ? error.message : '显示方式不可用'})
        return result
    }
}

export function projectEntityTree(root: MindMapNode, catalog: readonly UnionTypeSchema[]) {
    const schemas = new Map(catalog.map(s => [s.id,s]))
    function visit(node: MindMapNode): MindMapNode {
        const current = projectEntity(node, schemas.get(node.data?.typeId ?? ''))
        if (!node.isExpanded || !node.children.length) return current
        const children = node.children.map(visit)
        if (!children.some((item,i) => item !== node.children[i])) return current
        if (current === node) return {...node, children}
        current.children = children
        return current
    }
    return visit(root)
}
