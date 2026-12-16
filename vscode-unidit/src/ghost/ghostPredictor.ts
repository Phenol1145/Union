import { MacroRegistry, MacroTemplate } from './macroRegistry'

export interface InlinePrediction {
    text: string
    replaceRange?: { startColumn: number; endColumn: number }
    source: 'macro' | 'ai_predict'
    description?: string
}

/**
 * 伴随式幽灵文本与预判展开引擎（纯逻辑，无 UI/vscode 耦合，可单测）
 */
export class GhostTextEngine {
    constructor(private readonly macroRegistry: MacroRegistry = new MacroRegistry()) {}

    public predict(
        currentLineText: string,
        cursorChar: number,
        recentLines: string[] = [],
        languageId = 'markdown',
    ): InlinePrediction | null {
        if (cursorChar < 0) return null
        const prefix = currentLineText.slice(0, cursorChar)

        // 1. 优先检查高频短语与宏展开 (;;abs, ;;task, ;;ref, etc.)
        const macroMatch = this.macroRegistry.matchMacro(prefix)
        if (macroMatch) {
            return {
                text: macroMatch.macro.template,
                replaceRange: {
                    startColumn: cursorChar - macroMatch.triggerLength,
                    endColumn: cursorChar,
                },
                source: 'macro',
                description: macroMatch.macro.name,
            }
        }

        // 2. 如果输入了 ;; 但还没打完（如 ;;a 匹配 ;;abs），做动态前缀预判
        const semiMatch = prefix.match(/;;([a-zA-Z0-9_\-]*)$/)
        if (semiMatch && semiMatch.index !== undefined) {
            const query = semiMatch[1].toLowerCase()
            const allMacros = this.macroRegistry.getAll()
            const candidate = allMacros.find(m => m.prefix.slice(2).startsWith(query))
            if (candidate) {
                // 补全剩余部分：例如打入 ;;a 时，补全 bs 并展开全部
                return {
                    text: candidate.template,
                    replaceRange: {
                        startColumn: semiMatch.index,
                        endColumn: cursorChar,
                    },
                    source: 'macro',
                    description: candidate.name,
                }
            }
        }

        // 3. 语法结构与学术上下文智能预判 (AI Companion Predictions)
        const lineTrim = prefix.trim()

        // 3.1 论文/技术文档标准大纲自动补全
        if (prefix.match(/^##\s+Intro$/i)) {
            return { text: 'duction & Problem Formulation', source: 'ai_predict' }
        }
        if (prefix.match(/^##\s+Meth$/i)) {
            return { text: 'odology & Theoretical Framework', source: 'ai_predict' }
        }
        if (prefix.match(/^##\s+Rel$/i)) {
            return { text: 'ated Work & Literature Survey', source: 'ai_predict' }
        }
        if (prefix.match(/^##\s+Exp$/i) || prefix.match(/^##\s+Eval$/i)) {
            return { text: 'erimental Evaluation & Benchmark', source: 'ai_predict' }
        }
        if (prefix.match(/^##\s+Conc$/i)) {
            return { text: 'lusion & Future Directions', source: 'ai_predict' }
        }

        // 3.2 列表行预判
        if (prefix === '- [ ] ') {
            return { text: 'Verify cross-vault entity bindings in Unidoc', source: 'ai_predict' }
        }
        if (prefix.match(/^(\s*)-\s+$/)) {
            return { text: 'Key insight: ', source: 'ai_predict' }
        }

        // 3.3 数学公式块预判
        if (prefix === '$$') {
            return {
                text: '\n\\begin{aligned}\n    \\mathcal{L}_{\\text{total}} &= \\lambda_1 \\mathcal{L}_{\\text{rec}} + \\lambda_2 \\mathcal{L}_{\\text{reg}}\n\\end{aligned}\n$$',
                source: 'ai_predict',
            }
        }

        // 3.4 代码块围栏预判
        if (prefix === '```ts' || prefix === '```typescript') {
            return {
                text: '\nexport interface VaultBinding {\n    readonly id: string;\n    readonly uri: string;\n}\n```',
                source: 'ai_predict',
            }
        }

        // 3.5 英文学术与工程论述连接词预判
        if (prefix.endsWith('In contrast to ')) {
            return { text: 'existing standalone IDE approaches, the input hub operates in sub-millisecond latency.', source: 'ai_predict' }
        }
        if (prefix.endsWith('Specifically, ')) {
            return { text: 'the context-aware completion indexes all graph and literature entities seamlessly.', source: 'ai_predict' }
        }
        if (prefix.endsWith('As shown in Table ')) {
            return { text: '1, our augmented input engine significantly reduces keystroke overhead.', source: 'ai_predict' }
        }
        if (prefix.endsWith('In summary, ')) {
            return { text: 'the tri-module architecture delivers a friction-free knowledge editing experience.', source: 'ai_predict' }
        }

        // 3.6 中文学术与知识论述预判
        if (prefix.endsWith('基于以上')) {
            return { text: '推导，我们可以构建具有零冲突特性的飞梭跳转状态机。', source: 'ai_predict' }
        }
        if (prefix.endsWith('如图所示，')) {
            return { text: '实体绑定协议实现了导图节点、切片与引文的统一寻址。', source: 'ai_predict' }
        }
        if (prefix.endsWith('综上所述，')) {
            return { text: 'UniDit 将编辑辅助与强化智能输入法能力赋能于整个知识生态。', source: 'ai_predict' }
        }

        return null
    }
}
