/**
 * Unikeys 原子操作元语库（跨端共享核心，纯 TS）
 *
 * 自定义模式转移里 `do` 引用的动作都是这里的元语。元语按宿主能力标注：
 * - web：导图画布宿主（mapStore 适配器 / 虚拟沙盒）
 * - vscode：VSCode 扩展宿主（unikeys/）
 * 未标注 hosts 的元语（模式类）两端通用。
 *
 * 逃逸通道：cmd.vscode / cmd.app 允许配置引用宿主任意命令，
 * 未识别的元语会被 safety 分析器标为 error（unknown-op）。
 */

import type { UnikeysActionStep } from './schema'

export type PrimitiveCategory = 'tree' | 'cursor' | 'edit' | 'mode' | 'cmd'

export type PrimitiveHost = 'web' | 'vscode'

export interface PrimitiveArgDef {
    name: string
    kind: 'string' | 'number' | 'boolean'
    required?: boolean
    description?: string
}

export interface PrimitiveDef {
    /** 元语 id，如 'cursor.parent' */
    op: string
    label: string
    category: PrimitiveCategory
    /** 支持的宿主；缺省 = 两端通用 */
    hosts?: PrimitiveHost[]
    args?: PrimitiveArgDef[]
}

export const PRIMITIVES: PrimitiveDef[] = [
    // ---------- AST 树结构操作 ----------
    { op: 'tree.insertChild', label: '插入子节点', category: 'tree', hosts: ['web'], args: [{ name: 'text', kind: 'string', description: '新节点文本（缺省「新节点」）' }] },
    { op: 'tree.insertSibling', label: '插入同级节点', category: 'tree', hosts: ['web'], args: [{ name: 'text', kind: 'string', description: '新节点文本（缺省「新节点」）' }] },
    { op: 'tree.delete', label: '删除当前节点', category: 'tree', hosts: ['web'] },
    { op: 'tree.toggleFold', label: '折叠/展开切换', category: 'tree', hosts: ['web'] },
    { op: 'tree.expand', label: '展开', category: 'tree', hosts: ['web'] },
    { op: 'tree.collapse', label: '折叠', category: 'tree', hosts: ['web'] },
    { op: 'tree.promote', label: '提升层级（上提一级）', category: 'tree', hosts: ['web'] },
    { op: 'tree.demote', label: '降低层级（降为前一同级之子）', category: 'tree', hosts: ['web'] },

    // ---------- 光标与选区操作 ----------
    { op: 'cursor.parent', label: '光标上移（选中父节点）', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.child', label: '光标下移（选中子节点）', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.prev', label: '光标上一同级', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.next', label: '光标下一同级', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.root', label: '光标回根节点', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.selectSubtree', label: '选中整棵子树', category: 'cursor', hosts: ['web'] },
    { op: 'cursor.clear', label: '清除选中（回观察模式）', category: 'cursor', hosts: ['web'] },

    // ---------- 编辑 ----------
    { op: 'edit.begin', label: '进入节点编辑', category: 'edit', hosts: ['web'] },

    // ---------- 模式转换 ----------
    { op: 'mode.enter', label: '进入模式', category: 'mode', args: [{ name: 'id', kind: 'string', required: true, description: '目标模式 id' }] },
    { op: 'mode.exit', label: '退出当前模式', category: 'mode' },
    { op: 'mode.echo', label: '状态栏回显消息', category: 'mode', args: [{ name: 'text', kind: 'string', required: true }] },

    // ---------- 宿主命令逃逸通道 ----------
    { op: 'cmd.vscode', label: '执行 VSCode 命令', category: 'cmd', hosts: ['vscode'], args: [
        { name: 'command', kind: 'string', required: true, description: 'VSCode 命令 id' },
        { name: 'args', kind: 'string', description: '命令参数（JSON）' },
    ] },
    { op: 'cmd.app', label: '执行应用命令', category: 'cmd', hosts: ['web'], args: [
        { name: 'action', kind: 'string', required: true, description: '应用命令（onelook:command 路由）' },
        { name: 'payload', kind: 'string', description: '命令负载（JSON）' },
    ] },
]

export const PRIMITIVES_BY_OP: ReadonlyMap<string, PrimitiveDef> = new Map(PRIMITIVES.map(p => [p.op, p]))

/** 引擎自行处理的元语（不走宿主 exec） */
export const ENGINE_HANDLED_OPS = new Set(['mode.enter', 'mode.exit'])

/** 单步动作的人类可读摘要（提示条 / 沙盒日志 / selftest 报告） */
export function describeActionStep(step: UnikeysActionStep): string {
    const def = PRIMITIVES_BY_OP.get(step.op)
    const label = def ? def.label : step.op
    const args = step.args
    if (!args) return label
    const parts = Object.values(args).map(value => (typeof value === 'string' ? value : JSON.stringify(value)))
    return parts.length > 0 ? `${label}(${parts.join(', ')})` : label
}

export function describeActions(steps: UnikeysActionStep[]): string {
    return steps.map(describeActionStep).join(' → ')
}

/**
 * 轻量参数校验（safety 分析器用）：required 齐备 + 类型匹配。
 * kind 'string' 的 payload/args 允许任意 JSON（字符串承载）。
 */
export function validateActionArgs(step: UnikeysActionStep): string | null {
    const def = PRIMITIVES_BY_OP.get(step.op)
    if (!def) return `未知元语 "${step.op}"`
    for (const arg of def.args ?? []) {
        const value = step.args?.[arg.name]
        if (value === undefined) {
            if (arg.required) return `元语 ${step.op} 缺少必填参数 ${arg.name}`
            continue
        }
        const actual = Array.isArray(value) ? 'array' : typeof value
        if (arg.kind === 'string' && actual !== 'string') return `元语 ${step.op} 参数 ${arg.name} 应为字符串`
        if (arg.kind === 'number' && actual !== 'number') return `元语 ${step.op} 参数 ${arg.name} 应为数字`
        if (arg.kind === 'boolean' && actual !== 'boolean') return `元语 ${step.op} 参数 ${arg.name} 应为布尔`
    }
    return null
}
