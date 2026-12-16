/**
 * Mermaid 语法高亮分词器（纯原生、零依赖、单遍扫描，XSS 安全）
 *
 * 与 vscode-unimap/src/mermaidHtml.ts 中 webview 内嵌实现保持同一套分词规则：
 * 分词优先级：注释 > 字符串 > 十六进制色 > 箭头 > 图型关键字 > 结构指令 > 数值 > 形状括号。
 * 每段文本先做 HTML 转义再拼接为 tok-* span，保证经 v-html / innerHTML 注入时无 XSS 风险。
 */

/** 分词优先级：注释 > 字符串 > 十六进制色 > 箭头 > 图型关键字 > 结构指令 > 数值 > 形状括号（长者优先） */
const MERMAID_TOKEN_RE = new RegExp(
    [
        '(%%[^\\n]*)', // 1 注释
        '("[^"\\n]*"|\'[^\'\\n]*\')', // 2 字符串
        '(#[0-9a-fA-F]{3,8}\\b)', // 3 十六进制颜色
        '(-\\.- >|-->>|-\\.->|-->|---|==>|===|-\\.-|->>|x--|o--|:::|->|-\\.)', // 4 连线与箭头
        '\\b(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|stateDiagram|erDiagram|journey|gantt|pie|gitGraph|mindmap|unimap|timeline|quadrantChart|xychart-beta|sankey-beta|block-beta|packet-beta|kanban|architecture-beta|[Cc]4[Cc]ontext|requirementDiagram|ishikawa-beta|treemap-beta|radar-beta)\\b', // 5 图型关键字
        '\\b(subgraph|end|title|direction|TB|TD|BT|RL|LR|participant|actor|autonumber|loop|alt|else|opt|par|critical|break|rect|activate|deactivate|section|dateFormat|axis|classDef|class|style|click|callback|linkStyle|service|Person|System|Rel|columns|requirement|element|satisfies|effect)\\b', // 6 结构与指令
        '\\b(\\d+(?:\\.\\d+)?)\\b', // 7 数值
        '(\\[\\[|\\]\\]|\\(\\(|\\)\\)|[\\[\\](){}])', // 8 形状括号
    ].join('|'),
    'g',
)

function escapeHtmlText(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** 对 Mermaid 源码做 HTML 转义 + 分词，产出带 tok-* span 的高亮 HTML */
export function highlightMermaid(code: string): string {
    const out: string[] = []
    let last = 0
    MERMAID_TOKEN_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = MERMAID_TOKEN_RE.exec(code)) !== null) {
        if (m.index > last) out.push(escapeHtmlText(code.slice(last, m.index)))
        const text = escapeHtmlText(m[0])
        if (m[1] !== undefined) out.push(`<span class="tok-comment">${text}</span>`)
        else if (m[2] !== undefined) out.push(`<span class="tok-string">${text}</span>`)
        else if (m[3] !== undefined) out.push(`<span class="tok-color" style="border-bottom: 2px solid ${text}">${text}</span>`)
        else if (m[4] !== undefined) out.push(`<span class="tok-arrow">${text}</span>`)
        else if (m[5] !== undefined) out.push(`<span class="tok-keyword">${text}</span>`)
        else if (m[6] !== undefined) out.push(`<span class="tok-control">${text}</span>`)
        else if (m[7] !== undefined) out.push(`<span class="tok-number">${text}</span>`)
        else out.push(`<span class="tok-bracket">${text}</span>`)
        last = m.index + m[0].length
    }
    out.push(escapeHtmlText(code.slice(last)))
    return out.join('')
}
