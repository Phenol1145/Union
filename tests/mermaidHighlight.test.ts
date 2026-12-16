import { describe, expect, it } from 'vitest'
import { highlightMermaid } from '../src/components/diagram/mermaidHighlight'

describe('Mermaid syntax highlighter (shared tokenizer)', () => {
    it('highlights diagram keywords / control / arrows / comments / strings / numbers / brackets / colors', () => {
        const code = [
            '%% Union 架构总览',
            'flowchart TD',
            '    subgraph 服务层',
            '        A[网关] -->|"HTTPS"| B((服务))',
            '    end',
            '    B --> C{数据库}',
            '    classDef focus fill:#ff6600,stroke:#333:',
            '    style A fill:#f9f,stroke-width:2',
        ].join('\n')

        const html = highlightMermaid(code)
        expect(html).toContain('<span class="tok-comment">%% Union 架构总览</span>')
        expect(html).toContain('<span class="tok-keyword">flowchart</span>')
        expect(html).toContain('<span class="tok-control">subgraph</span>')
        expect(html).toContain('<span class="tok-control">TD</span>')
        expect(html).toContain('<span class="tok-control">end</span>')
        expect(html).toContain('<span class="tok-arrow">--&gt;</span>')
        expect(html).toContain('<span class="tok-string">&quot;HTTPS&quot;</span>')
        expect(html).toContain('A<span class="tok-bracket">[</span>网关<span class="tok-bracket">]</span>')
        expect(html).toContain('<span class="tok-bracket">((</span>服务<span class="tok-bracket">))</span>')
        expect(html).toContain('<span class="tok-number">2</span>')
        expect(html).toContain('<span class="tok-color" style="border-bottom: 2px solid #ff6600">#ff6600</span>')
    })

    it('prefers longest alternatives: stateDiagram-v2, -->>, [[ ]] before single chars', () => {
        const html = highlightMermaid('stateDiagram-v2\n[*] --> Active\nA[[x]]')
        expect(html).toContain('<span class="tok-keyword">stateDiagram-v2</span>')
        expect(html).not.toContain('tok-keyword">stateDiagram<')
        expect(html).toContain('<span class="tok-arrow">--&gt;</span>')
        expect(html).toContain('<span class="tok-bracket">[[</span>')
        expect(html).toContain('<span class="tok-bracket">]]</span>')
    })

    it('escapes all raw HTML before wrapping tokens (XSS safe)', () => {
        const html = highlightMermaid('flowchart TD\n A["<script>alert(1)</script>"] --> B\n%% <img src=x onerror=alert(2)>')
        expect(html).not.toMatch(/<script>alert/)
        expect(html).not.toMatch(/<img src=x/)
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
        expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;')
        // 拼接结果按纯文本解析后不应还原出任何可执行标签
        const decoded = html.replace(/<span[^>]*>|<\/span>/g, '')
        expect(decoded).not.toContain('<script')
        expect(decoded).not.toContain('<img')
    })

    it('leaves plain text unwrapped and passes through empty input', () => {
        expect(highlightMermaid('')).toBe('')
        const html = highlightMermaid('plain 中文 text')
        expect(html).toBe('plain 中文 text')
    })
})
