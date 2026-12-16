/**
 * 交互范式表（sdk 叶子模块，供 index 与 mermaidStudio 共享，避免环引用）
 */

/** 四大交互范式 */
export type InteractionParadigm = 'tree' | 'graph' | 'sequence-matrix' | 'data-chart'

export const INTERACTION_PARADIGMS: readonly InteractionParadigm[] = ['tree', 'graph', 'sequence-matrix', 'data-chart']

/** 各内建 Mermaid 图类型对应的交互范式 */
export const DIAGRAM_PARADIGM_BY_KIND: Readonly<Record<string, InteractionParadigm>> = {
    mindmap: 'tree',
    flowchart: 'graph',
    sequence: 'sequence-matrix',
    gantt: 'sequence-matrix',
    timeline: 'sequence-matrix',
    git: 'sequence-matrix',
    journey: 'sequence-matrix',
    class: 'graph',
    state: 'graph',
    er: 'graph',
    architecture: 'graph',
    c4: 'graph',
    block: 'graph',
    packet: 'graph',
    requirement: 'tree',
    ishikawa: 'tree',
    pie: 'data-chart',
    xychart: 'data-chart',
    quadrant: 'data-chart',
    kanban: 'data-chart',
    sankey: 'data-chart',
    radar: 'data-chart',
    treemap: 'data-chart',
}
