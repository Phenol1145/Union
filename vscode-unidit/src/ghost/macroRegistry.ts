/**
 * 高频短语与宏展开模板注册表
 */

export interface MacroTemplate {
    prefix: string
    name: string
    description: string
    template: string
}

export interface MacroListItem extends MacroTemplate {
    isCustom: boolean
    rawKey?: string
}

export function normalizeMacroPrefix(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) return ''
    return trimmed.startsWith(';;') ? trimmed : `;;${trimmed}`
}

/**
 * 合并默认宏与用户自定义宏（`unidit.macros` 设置），标注来源以便视图渲染与增删管理。
 */
export function listAllMacros(customMacros?: Record<string, string>): MacroListItem[] {
    const byPrefix = new Map<string, MacroListItem>()
    for (const m of getDefaultMacros()) {
        byPrefix.set(m.prefix, { ...m, isCustom: false })
    }
    if (customMacros) {
        for (const [k, v] of Object.entries(customMacros)) {
            if (typeof v !== 'string') continue
            const prefix = normalizeMacroPrefix(k)
            if (!prefix) continue
            byPrefix.set(prefix, {
                prefix,
                name: `自定义宏: ${prefix}`,
                description: '用户自定义宏展开模板',
                template: v,
                isCustom: true,
                rawKey: k,
            })
        }
    }
    return Array.from(byPrefix.values())
}

/**
 * 从自定义宏配置映射中删除指定 prefix 或 rawKey，返回新对象（不修改入参）。
 */
export function removeCustomMacroKey(
    customMacros: Record<string, string> | undefined,
    prefixOrKey: string,
): Record<string, string> {
    const next: Record<string, string> = {}
    if (!customMacros) return next
    const targetPrefix = normalizeMacroPrefix(prefixOrKey)
    for (const [k, v] of Object.entries(customMacros)) {
        if (k === prefixOrKey || normalizeMacroPrefix(k) === targetPrefix) {
            continue
        }
        next[k] = v
    }
    return next
}

export function getDefaultMacros(): MacroTemplate[] {
    const today = new Date().toISOString().split('T')[0]
    return [
        {
            prefix: ';;abs',
            name: '论文摘要结构卡片',
            description: '快速生成四段式学术论文摘要框架',
            template: [
                `### Abstract`,
                `- **Background**: `,
                `- **Methodology**: `,
                `- **Key Findings**: `,
                `- **Conclusion**: `,
            ].join('\n'),
        },
        {
            prefix: ';;task',
            name: '结构化待办卡片',
            description: '生成带责任人、优先级与上下文的统一 Task 块',
            template: [
                `- [ ] **Task**: `,
                `  - **Assignee**: @`,
                `  - **Priority**: High | Medium | Low`,
                `  - **Context**: unidataset://docs/`,
            ].join('\n'),
        },
        {
            prefix: ';;ref',
            name: '双链文献摘录块',
            description: '生成符合 Unidataset 绑定的文献摘录块',
            template: [
                `> [!NOTE] 文献摘录与洞见`,
                `> **Source**: [@AuthorYear](unidataset://literature/id#cite=key)`,
                `> **Takeaway**: `,
            ].join('\n'),
        },
        {
            prefix: ';;code',
            name: '标准代码切片锚点',
            description: '生成带有切片元数据的代码块',
            template: [
                `\`\`\`typescript`,
                `// Slice: unidataset://code/module#L1-L20`,
                `export function executePipeline(): void {`,
                `    // TODO: implementation`,
                `}`,
                `\`\`\``,
            ].join('\n'),
        },
        {
            prefix: ';;meta',
            name: '文档元数据头 (Frontmatter)',
            description: '生成标准 YAML Frontmatter',
            template: [
                `---`,
                `title: `,
                `tags: [unidit, vault]`,
                `created: ${today}`,
                `status: in_progress`,
                `---`,
            ].join('\n'),
        },
        {
            prefix: ';;table',
            name: '消融与指标对比表格',
            description: '生成标准 4 列基准对比表',
            template: [
                `| Metric / Variant | Baseline | Proposed (Ours) | Improvement |`,
                `|:-----------------|:---------|:----------------|:------------|`,
                `| Latency (ms)     | 45.2     | 12.8            | -71.7%      |`,
                `| Accuracy (%)     | 88.4     | 94.6            | +6.2%       |`,
            ].join('\n'),
        },
        {
            prefix: ';;box',
            name: '重要公理 / 核心结论 Callout',
            description: '生成高亮 Callout 引用框',
            template: [
                `> [!IMPORTANT] 核心公理与不变式`,
                `> `,
            ].join('\n'),
        },
    ]
}

export class MacroRegistry {
    private macros: Map<string, MacroTemplate> = new Map()

    constructor(customMacros?: Record<string, string>) {
        this.reset(customMacros)
    }

    public reset(customMacros?: Record<string, string>): void {
        this.macros.clear()
        for (const m of getDefaultMacros()) {
            this.macros.set(m.prefix, m)
        }
        if (customMacros) {
            for (const [k, v] of Object.entries(customMacros)) {
                const prefix = k.startsWith(';;') ? k : `;;${k}`
                this.macros.set(prefix, {
                    prefix,
                    name: `自定义宏: ${prefix}`,
                    description: '用户自定义宏展开模板',
                    template: v,
                })
            }
        }
    }

    public get(prefix: string): MacroTemplate | undefined {
        return this.macros.get(prefix)
    }

    public getAll(): MacroTemplate[] {
        return Array.from(this.macros.values())
    }

    /**
     * 检查当前行末尾是否键入了宏前缀
     */
    public matchMacro(linePrefix: string): { macro: MacroTemplate; triggerLength: number } | null {
        for (const [prefix, macro] of this.macros.entries()) {
            if (linePrefix.endsWith(prefix)) {
                return { macro, triggerLength: prefix.length }
            }
        }
        return null
    }
}
