import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

describe('Unimap Language Grammar and Commands Specification', () => {
    const pkgPath = path.resolve(__dirname, '../vscode-unimap/package.json')
    const syntaxPath = path.resolve(__dirname, '../vscode-unimap/syntaxes/unimap.tmLanguage.json')
    const langConfigPath = path.resolve(__dirname, '../vscode-unimap/language-configuration.json')

    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    const syntax = JSON.parse(fs.readFileSync(syntaxPath, 'utf8'))
    const langConfig = JSON.parse(fs.readFileSync(langConfigPath, 'utf8'))

    it('registers unimap language and grammar in vscode/package.json', () => {
        expect(pkg.contributes.languages).toBeDefined()
        const unimapLang = pkg.contributes.languages.find((l: any) => l.id === 'unimap')
        expect(unimapLang).toBeDefined()
        expect(unimapLang.extensions).toContain('.um')
        expect(unimapLang.extensions).toContain('.olook')
        expect(unimapLang.configuration).toBe('./language-configuration.json')

        expect(pkg.contributes.grammars).toBeDefined()
        const unimapGrammar = pkg.contributes.grammars.find((g: any) => g.language === 'unimap')
        expect(unimapGrammar).toBeDefined()
        expect(unimapGrammar.scopeName).toBe('source.unimap')
        expect(unimapGrammar.path).toBe('./syntaxes/unimap.tmLanguage.json')
    })

    it('contributes unimap.openAsText command and menus', () => {
        // Wave 1 明确区分三模式入口：源码双栏预览（openAsText / openAsMermaidPreview）、原生纯文本（openAsPlainText）、导图画布（openAsMap）
        const openAsTextCmd = pkg.contributes.commands.find((c: any) => c.command === 'unimap.openAsText')
        expect(openAsTextCmd).toBeDefined()
        expect(openAsTextCmd.title).toBe('以源码双栏预览打开')

        const openAsMermaidPreviewCmd = pkg.contributes.commands.find((c: any) => c.command === 'unimap.openAsMermaidPreview')
        expect(openAsMermaidPreviewCmd).toBeDefined()
        expect(openAsMermaidPreviewCmd.title).toBe('打开源码双栏预览')

        const openAsPlainTextCmd = pkg.contributes.commands.find((c: any) => c.command === 'unimap.openAsPlainText')
        expect(openAsPlainTextCmd).toBeDefined()
        expect(openAsPlainTextCmd.title).toBe('以原生纯文本打开')

        const viewItemMenus = pkg.contributes.menus['view/item/context']
        expect(viewItemMenus).toBeDefined()
        for (const viewItem of ['unimap.map', 'unimap.mmd']) {
            expect(viewItemMenus.some((m: any) => m.command === 'unimap.openAsText' && m.when.includes(`viewItem == ${viewItem}`))).toBe(true)
            expect(viewItemMenus.some((m: any) => m.command === 'unimap.openAsPlainText' && m.when.includes(`viewItem == ${viewItem}`))).toBe(true)
        }

        const editorTitleMenus = pkg.contributes.menus['editor/title']
        expect(editorTitleMenus).toBeDefined()
        // 导图编辑器标题栏不再提供「以源码双栏预览打开」按钮（openAsText 收敛到侧栏右键菜单；纯文本标题栏提供 openAsMap + openAsMermaidPreview）
        const editorTextMenu = editorTitleMenus.find((m: any) => m.command === 'unimap.openAsText')
        expect(editorTextMenu).toBeUndefined()

        // 纯文本 ⇄ 导图/源码双栏预览切换：文本编辑器标题栏提供「进入导图模式」与「打开源码双栏预览」
        const openAsMapCmd = pkg.contributes.commands.find((c: any) => c.command === 'unimap.openAsMap')
        expect(openAsMapCmd).toBeDefined()
        expect(openAsMapCmd.title).toBe('进入导图模式')
        const editorMapMenu = editorTitleMenus.find((m: any) => m.command === 'unimap.openAsMap')
        expect(editorMapMenu).toBeDefined()
        expect(editorMapMenu.when).toContain("resourceLangId == 'unimap'")
        expect(editorMapMenu.when).toContain("resourceLangId == 'mermaid'")
        expect(editorMapMenu.when).toContain("resourceExtname == '.um'")
        expect(editorMapMenu.when).toContain("resourceExtname == '.mmd'")

        const editorPreviewMenu = editorTitleMenus.find((m: any) => m.command === 'unimap.openAsMermaidPreview')
        expect(editorPreviewMenu).toBeDefined()
        expect(editorPreviewMenu.when).toContain("resourceLangId == 'unimap'")
        expect(editorPreviewMenu.when).toContain("resourceLangId == 'mermaid'")
        expect(editorPreviewMenu.when).toContain("resourceExtname == '.um'")
        expect(editorPreviewMenu.when).toContain("resourceExtname == '.mmd'")

        // 薄客户端化：explorer/context 本地资源右键集成已移除（导图经远端 vault 虚拟文档打开）
        const explorerMenus = pkg.contributes.menus['explorer/context']
        expect(explorerMenus).toBeUndefined()

        // 自定义编辑器消除双 default 冲突：unimap.editor 作为唯一 default 覆盖 .um/.olook/.mmd/.mermaid
        // （非 mindmap 图型在 resolveEditor 友好退回 unimap.mermaidEditor），
        // unimap.mermaidEditor 降级为 option 支持自由切换源码双栏预览
        const customEditor = pkg.contributes.customEditors.find((e: any) => e.viewType === 'unimap.editor')
        expect(customEditor).toBeDefined()
        expect(customEditor.selector).toEqual([
            { filenamePattern: '*.um' },
            { filenamePattern: '*.olook' },
            { filenamePattern: '*.mmd' },
            { filenamePattern: '*.mermaid' },
        ])
        expect(customEditor.priority).toBe('default')

        const mermaidEditor = pkg.contributes.customEditors.find((e: any) => e.viewType === 'unimap.mermaidEditor')
        expect(mermaidEditor).toBeDefined()
        expect(mermaidEditor.priority).toBe('option')
    })

    it('removed unimap.openFsmStudio from sidebar view/title menu', () => {
        const viewTitleMenus = pkg.contributes.menus['view/title']
        expect(viewTitleMenus).toBeDefined()
        const fsmBtn = viewTitleMenus.find((m: any) => m.command === 'unimap.openFsmStudio')
        expect(fsmBtn).toBeUndefined()
    })

    it('registers mermaid language grammar for native .mmd text editing', () => {
        const mermaidLang = pkg.contributes.languages.find((l: any) => l.id === 'mermaid')
        expect(mermaidLang).toBeDefined()
        expect(mermaidLang.extensions).toContain('.mmd')

        const mermaidGrammar = pkg.contributes.grammars.find((g: any) => g.language === 'mermaid')
        expect(mermaidGrammar).toBeDefined()
        expect(mermaidGrammar.scopeName).toBe('source.mermaid')
        expect(mermaidGrammar.path).toBe('./syntaxes/mermaid.tmLanguage.json')

        const mermaidSyntax = JSON.parse(
            fs.readFileSync(path.resolve(__dirname, '../vscode-unimap/syntaxes/mermaid.tmLanguage.json'), 'utf8'),
        )
        expect(mermaidSyntax.scopeName).toBe('source.mermaid')
        expect(mermaidSyntax.name).toBe('Mermaid')

        // 注释 / 字符串 / 颜色 / 箭头 / 图型关键字 / 结构指令 / 数值 / 括号 全套规则齐备
        const keywordsStr = JSON.stringify(mermaidSyntax.repository['diagram-keywords'])
        for (const header of [
            'flowchart', 'sequenceDiagram', 'stateDiagram-v2', 'erDiagram', 'mindmap',
            'timeline', 'xychart-beta', 'architecture-beta', 'requirementDiagram', 'radar-beta',
        ]) {
            expect(keywordsStr).toContain(header)
        }
        // 长者优先：stateDiagram-v2 先于 stateDiagram 命中
        expect(keywordsStr.indexOf('stateDiagram-v2')).toBeLessThan(keywordsStr.indexOf('|stateDiagram\\b') >= 0 ? keywordsStr.indexOf('|stateDiagram\\b') : keywordsStr.indexOf('stateDiagram|'))
        expect(JSON.stringify(mermaidSyntax.repository.comments)).toContain('%%')
        expect(JSON.stringify(mermaidSyntax.repository.arrows)).toContain('keyword.operator.arrow.mermaid')
        expect(JSON.stringify(mermaidSyntax.repository['hex-colors'])).toContain('#[0-9a-fA-F]')
        expect(mermaidSyntax.repository.strings.patterns).toHaveLength(2)
    })

    it('contributes unimap.findMap quick search command on maps view title', () => {
        const findMapCmd = pkg.contributes.commands.find((c: any) => c.command === 'unimap.findMap')
        expect(findMapCmd).toBeDefined()
        expect(findMapCmd.title).toBe('Unimap: 快速打开导图 / Mermaid 文件')
        expect(findMapCmd.icon).toBe('$(search)')

        const viewTitleMenus = pkg.contributes.menus['view/title']
        const findMapMenu = viewTitleMenus.find((m: any) => m.command === 'unimap.findMap')
        expect(findMapMenu).toBeDefined()
        expect(findMapMenu.when).toBe('view == unimap.maps')
        expect(findMapMenu.group).toBe('navigation@0.5')
        // 搜索入口唯一化：quickOpenMap 不再占用标题栏（命令别名保留旧快捷键兼容）
        expect(viewTitleMenus.find((m: any) => m.command === 'unimap.quickOpenMap')).toBeUndefined()
    })

    it('syntax definition supports frontmatter, directives and node shapes', () => {
        expect(syntax.name).toBe('Unimap')
        expect(syntax.scopeName).toBe('source.unimap')
        expect(syntax.repository.frontmatter).toBeDefined()
        expect(syntax.repository.directives).toBeDefined()
        expect(syntax.repository['fenced-code-block']).toBeDefined()
        expect(syntax.repository['node-shapes']).toBeDefined()
        expect(syntax.repository['mindmap-header']).toBeDefined()

        const directivesStr = JSON.stringify(syntax.repository.directives)
        expect(directivesStr).toContain('::ref')
        expect(directivesStr).toContain('::code')
        expect(directivesStr).toContain('::math')
        expect(directivesStr).toContain('::style')
        expect(directivesStr).toContain('::progress')

        // 文本导图语法：root((…)) 根节点、mindmap 声明与节点形状
        const nodeShapesStr = JSON.stringify(syntax.repository['node-shapes'])
        expect(nodeShapesStr).toContain('root')
        expect(nodeShapesStr).toContain('punctuation.definition.node.circle.begin.unimap')
        expect(JSON.stringify(syntax.repository['mindmap-header'])).toContain('mindmap')
    })

    it('frontmatter highlights layout / theme / connection enum values', () => {
        const frontmatterStr = JSON.stringify(syntax.repository.frontmatter)
        expect(frontmatterStr).toContain('layout')
        expect(frontmatterStr).toContain('theme')
        expect(frontmatterStr).toContain('connection')
        for (const value of ['mind', 'tree', 'fishbone', 'org', 'light', 'dark', 'fresh', 'curve', 'straight', 'polyline']) {
            expect(frontmatterStr).toContain(value)
        }
    })

    it('language configuration defines comments and folding', () => {
        expect(langConfig.comments?.lineComment).toBe('#')
        expect(langConfig.folding?.markers?.start).toBeDefined()
        expect(langConfig.folding?.markers?.end).toBeDefined()
    })

    it('frontmatter puts custom enum/key rules before source.yaml fallback', () => {
        const fm = JSON.stringify(syntax.repository.frontmatter)
        expect(fm.indexOf('meta.property.enum.unimap')).toBeGreaterThanOrEqual(0)
        expect(fm.indexOf('meta.property.enum.unimap')).toBeLessThan(fm.indexOf('source.yaml'))
        expect(fm.indexOf('meta.property.yaml')).toBeGreaterThan(0)
        expect(fm.indexOf('meta.property.yaml')).toBeLessThan(fm.indexOf('source.yaml'))
    })

    it('mindmap-nodes provides depth-graded indented node title highlighting', () => {
        expect(syntax.repository['mindmap-nodes']).toBeDefined()
        expect(syntax.patterns.some((p: any) => p.include === '#mindmap-nodes')).toBe(true)
        const nodesStr = JSON.stringify(syntax.repository['mindmap-nodes'])
        expect(nodesStr).toContain('entity.name.class.unimap markup.heading.2.unimap')
        expect(nodesStr).toContain('entity.name.function.unimap markup.heading.3.unimap')
        expect(nodesStr).toContain('entity.name.tag.unimap')
        expect(nodesStr).toContain('variable.other.node.unimap')
        // 节点标题在 :: 指令前截断，标题内部仍支持内联格式与节点形状
        expect(nodesStr).toContain('(?=\\\\s*::')
        expect(nodesStr).toContain('#inline-formatting')
        expect(nodesStr).toContain('#node-shapes')
        // root((…)) 保持 heading.1
        expect(JSON.stringify(syntax.repository['node-shapes'])).toContain('entity.name.section.root.unimap markup.heading.1.unimap')
    })

    it('quoted node titles ["..."] highlight as strings with escapes', () => {
        const shapesStr = JSON.stringify(syntax.repository['node-shapes'])
        expect(shapesStr).toContain('string.quoted.double.node-title.unimap')
        expect(shapesStr).toContain('constant.character.escape.unimap')
        expect(shapesStr).toContain('entity.name.section.root.unimap markup.heading.1.unimap')
    })

    it('::id directive is muted with comment scopes before generic fallback', () => {
        const directivesStr = JSON.stringify(syntax.repository.directives)
        expect(directivesStr).toContain('::id')
        expect(directivesStr).toContain('punctuation.definition.directive.id.unimap')
        expect(directivesStr).toContain('comment.line.id.unimap')
        expect(directivesStr).toContain('comment.block.unimap')
        expect(directivesStr.indexOf('::id')).toBeLessThan(directivesStr.indexOf('generic'))
    })

    it('directives cover pos/collapsed/ref params and new directives before generic', () => {
        const directivesStr = JSON.stringify(syntax.repository.directives)
        expect(directivesStr).toContain('keyword.other.directive.pos.unimap')
        expect(directivesStr).toContain('constant.numeric.coordinate.unimap')
        expect(directivesStr).toContain('keyword.other.directive.collapsed.unimap')
        expect(directivesStr).toContain('storage.modifier.unimap')
        for (const d of ['::note', '::link', '::icon', '::priority', '::tags', '::summary', '::data']) {
            expect(directivesStr.indexOf(d)).toBeGreaterThanOrEqual(0)
            expect(directivesStr.indexOf(d)).toBeLessThan(directivesStr.indexOf('generic'))
        }
        const refIdx = directivesStr.indexOf('::ref')
        expect(refIdx).toBeGreaterThanOrEqual(0)
        const refSlice = directivesStr.slice(refIdx, directivesStr.indexOf('::code'))
        expect(refSlice).toContain('docId')
        expect(refSlice).toContain('nodeId')
        expect(refSlice).toContain('docName')
        expect(refSlice).toContain('support.type.property-name.unimap')
        expect(refSlice).toContain('string.other.reference.uri.unimap')
        expect(refSlice).toContain('unidataset')
        // ::style 数值 / 形状枚举高亮
        const styleIdx = directivesStr.indexOf('::style')
        const styleSlice = directivesStr.slice(styleIdx, directivesStr.indexOf('::progress'))
        expect(styleSlice).toContain('constant.numeric')
        expect(styleSlice).toContain('constant.language.shape.unimap')
    })

    it('top-level source.json is guarded to documents starting with {', () => {
        expect(syntax.patterns.filter((p: any) => p.include === 'source.json')).toHaveLength(0)
        const guard = syntax.patterns.find((p: any) => typeof p.begin === 'string' && p.begin.includes('(?=\\{)'))
        expect(guard).toBeDefined()
        expect(guard!.begin).toContain('\\A')
        expect(JSON.stringify(guard)).toContain('source.json')
    })

    it('fenced code blocks embed real language grammars with raw fallback', () => {
        const fenceStr = JSON.stringify(syntax.repository['fenced-code-block'])
        for (const scope of ['source.python', 'source.ts', 'source.js', 'source.rust', 'source.go', 'source.json']) {
            expect(fenceStr).toContain(scope)
        }
        expect(fenceStr.lastIndexOf('markup.raw.block.markdown')).toBeGreaterThan(fenceStr.indexOf('source.python'))
    })

    it('hash comments only match at line start or after whitespace and never steal hex colors', () => {
        const commentsStr = JSON.stringify(syntax.repository.comments)
        expect(commentsStr).toContain('(?<!\\\\S)#')
        expect(commentsStr).toMatch(/\(\?!#\?\[0-9a-fA-F\]/)
    })

    it('mermaid multi-diagram headers highlight via isolated diagram-block context', () => {
        expect(syntax.repository['diagram-block']).toBeDefined()
        expect(syntax.patterns.some((p: any) => p.include === '#diagram-block')).toBe(true)
        const block = syntax.repository['diagram-block']
        const blockStr = JSON.stringify(block)
        // 全部 Mermaid 多图头关键字纳入高亮（长者优先，stateDiagram-v2 先于 stateDiagram）
        for (const header of [
            'sequenceDiagram', 'flowchart', 'graph', 'classDiagram', 'stateDiagram-v2',
            'stateDiagram', 'erDiagram', 'gantt', 'pie', 'gitGraph', 'kanban', 'timeline',
            'quadrantChart', 'xychart-beta', 'sankey-beta', 'architecture-beta',
            'C4Context', 'C4Container', 'block-beta', 'packet-beta', 'journey',
            'requirementDiagram', 'ishikawa-beta', 'radar-beta', 'treemap-beta',
        ]) {
            expect(blockStr).toContain(header)
        }
        // 长者优先：stateDiagram-v2 在交替正则中先于 stateDiagram
        expect(blockStr.indexOf('stateDiagram-v2')).toBeLessThan(blockStr.indexOf('stateDiagram|'))
        expect(blockStr).toContain('keyword.control.diagram.header.unimap')
        // 图体上下文延续到文件末尾（subgraph 的 end 不终止上下文）
        expect(block.end).toContain('\\b\\B')
    })

    it('mermaid arrows / keywords / comments live only inside diagram-block (mindmap rules untouched)', () => {
        const arrows = JSON.stringify(syntax.repository['mermaid-arrows'])
        // JSON 序列化后 `\-` 转义为 `\\-`：箭头记号按正则双形态断言
        expect(arrows).toContain('-{2,}>')
        expect(arrows).toContain('={2,}>')
        expect(arrows).toContain('->>')
        expect(arrows).toContain('-\\\\.->')
        expect(syntax.repository['mermaid-arrows'].name).toBe('keyword.operator.arrow.mermaid.unimap')

        const keywords = JSON.stringify(syntax.repository['mermaid-keywords'])
        for (const kw of ['participant', 'actor', 'subgraph', 'end', 'title', 'section']) {
            expect(keywords).toContain(kw)
        }

        // %% 注释与引号字符串在图体上下文内高亮
        expect(syntax.repository['mermaid-comments'].name).toContain('comment')
        expect(syntax.repository['mermaid-strings'].name).toContain('string.quoted.double')

        // 主上下文不直接引用 mermaid 规则：仅经 diagram-block 进入，mindmap 规则不受影响
        const topIncludes = syntax.patterns.filter((p: any) => typeof p.include === 'string').map((p: any) => p.include)
        expect(topIncludes).not.toContain('#mermaid-arrows')
        expect(topIncludes).not.toContain('#mermaid-keywords')
        expect(topIncludes).toContain('#mindmap-nodes')
        expect(topIncludes).toContain('#node-shapes')
        expect(topIncludes).toContain('#directives')
    })
})
