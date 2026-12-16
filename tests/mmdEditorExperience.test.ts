import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
    createWebviewEditSync,
    noteWebviewEdit,
    resetWebviewEditSync,
    shouldPushTextToWebview,
} from '../vscode-unimap/src/mermaidSync'
import {
    DEFAULT_MINDMAP_MMD_DSL,
    firstMermaidContentLine,
    isMindmapSource,
    mermaidMindmapCapability,
} from '../vscode-unimap/src/mermaidKind'
import {
    MERMAID_EDITOR_DEFAULT_TEMPLATES,
    MERMAID_EDITOR_FONT_STACK,
    MERMAID_RENDER_DEBOUNCE_MS,
    renderMermaidEditorHtml,
} from '../vscode-unimap/src/mermaidHtml'
import { matchMermaidDiagramHeader } from '@uni/unimap-engine/codec'

/**
 * .mmd / 导图编辑体验专项回归：
 * 1. 重编译吞字 / 光标错位 / 画面闪烁（knownWebviewTexts 回声防护 + 400ms 防抖 + 字体同构）
 * 2. .um → .mmd 统一文本编辑前端 + 迅捷编辑模式权限（仅 mindmap / unimap）
 * 3. 文本模式预览固定关于图中心缩放（不随鼠标漂移）
 * 4. 导图树视图标题栏唯一搜索入口
 */

const readSrc = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), 'utf8')

describe('1. 重编译吞字 / 光标错位根因修复 (mermaidSync)', () => {
    it('快速连续输入的多条在途 edit：文档回声全部吞掉，绝不回推 setText', () => {
        const sync = createWebviewEditSync()
        // 用户连续输入：edit1("a b") 已 applyEdit 落盘、edit2("a bc") 尚在途
        noteWebviewEdit(sync, 'a b', 1)
        noteWebviewEdit(sync, 'a bc', 2)

        // onDidChangeTextDocument 先后回报 edit1、edit2 的文本：均为自身回声
        expect(shouldPushTextToWebview(sync, 'a b')).toBe(false)
        expect(shouldPushTextToWebview(sync, 'a bc')).toBe(false)
    })

    it('旧实现单变量比对的吞字场景：早先 edit 的文档事件不再误判为外部变更', () => {
        const sync = createWebviewEditSync()
        noteWebviewEdit(sync, 'flowchart TD\n  A --> B', 1)
        // 用户继续输入更新文本后，文档才回报第一条 edit 的内容
        noteWebviewEdit(sync, 'flowchart TD\n  A --> B2', 2)
        expect(shouldPushTextToWebview(sync, 'flowchart TD\n  A --> B')).toBe(false)
    })

    it('外部变更（undo / redo / 其他客户端）命中不了集合 → 回推 setText', () => {
        const sync = createWebviewEditSync()
        noteWebviewEdit(sync, 'a b', 1)
        expect(shouldPushTextToWebview(sync, 'a')).toBe(true)
        // 回声在 external 之后到达：仍正确吞掉
        expect(shouldPushTextToWebview(sync, 'a b')).toBe(false)
    })

    it('过期序列号的 edit 消息直接丢弃；集合容量有界', () => {
        const sync = createWebviewEditSync()
        expect(noteWebviewEdit(sync, 'x', 5)).toBe(true)
        expect(noteWebviewEdit(sync, 'older', 4)).toBe(false)
        expect(sync.knownWebviewTexts.has('older')).toBe(false)

        for (let i = 10; i < 200; i++) noteWebviewEdit(sync, `t${i}`, i)
        expect(sync.knownWebviewTexts.size).toBeLessThanOrEqual(64)
        resetWebviewEditSync(sync)
        expect(sync.knownWebviewTexts.size).toBe(0)
    })
})

describe('2. Unimap 标准思维导图格式注册（mindmap / unimap）', () => {
    it('引擎 Mermaid 注册表：unimap 头 → mindmap 类型', () => {
        expect(matchMermaidDiagramHeader('mindmap')).toBe('mindmap')
        expect(matchMermaidDiagramHeader('unimap')).toBe('mindmap')
        expect(matchMermaidDiagramHeader('unimap\n  root((x))')).toBe('mindmap')
        expect(matchMermaidDiagramHeader('flowchart TD')).toBe('flowchart')
    })

    it('mermaidMindmapCapability：mindmap / unimap → mindmap；其余图型 → diagram；JSON/frontmatter → unknown', () => {
        expect(mermaidMindmapCapability('mindmap\n  root((x))\n')).toBe('mindmap')
        expect(mermaidMindmapCapability('unimap\n  root((x))\n')).toBe('mindmap')
        expect(mermaidMindmapCapability('%% 注释\n  \nunimap\n  root((x))')).toBe('mindmap')
        expect(mermaidMindmapCapability('flowchart TD\n  A --> B')).toBe('diagram')
        expect(mermaidMindmapCapability('sequenceDiagram\n  A->>B: hi')).toBe('diagram')
        expect(mermaidMindmapCapability('stateDiagram-v2\n  [*] --> S')).toBe('diagram')
        expect(mermaidMindmapCapability('gantt\n  title t')).toBe('diagram')
        expect(mermaidMindmapCapability('{"app":"Unimap"}')).toBe('unknown')
        expect(mermaidMindmapCapability('---\nlayout: mind\n---\nmindmap\n  root')).toBe('mindmap')
        expect(mermaidMindmapCapability('')).toBe('unknown')
        expect(isMindmapSource('unimap\n  root((x))')).toBe(true)
        expect(isMindmapSource('pie\n  "a": 1')).toBe(false)
    })

    it('firstMermaidContentLine 跳过空行与 %% 整行注释', () => {
        expect(firstMermaidContentLine('\n%% c\n  mindmap\n')).toBe('mindmap')
        expect(firstMermaidContentLine('')).toBeNull()
    })

    it('新建 .mmd 默认内容为标准 Mermaid mindmap DSL', () => {
        expect(DEFAULT_MINDMAP_MMD_DSL).toBe('mindmap\n  root((未命名导图))\n    分支一\n    分支二\n')
        expect(mermaidMindmapCapability(DEFAULT_MINDMAP_MMD_DSL)).toBe('mindmap')
    })
})

describe('3. Webview 编辑器（mermaidHtml）：闪烁 / 光标 / 缩放 / 迅捷模式', () => {
    const html = renderMermaidEditorHtml({
        title: 'demo.mmd',
        fileName: 'demo.mmd',
        initialText: 'mindmap\n  root((中心))\n',
        cspSource: 'https://test.vscode-cdn.net',
        mermaidScriptSrc: 'https://test.vscode-cdn.net/mermaid.min.js',
        nonce: 'nonce-for-test',
        templates: MERMAID_EDITOR_DEFAULT_TEMPLATES,
    })

    it('双层 Overlay 字体栈 / 连字 / 字距 / 抗锯齿严格同构（光标与 CJK 字符错位根因）', () => {
        const sharedRule = /#highlighting, #editor \{[^}]+\}/.exec(html)?.[0] ?? ''
        expect(sharedRule).toContain(MERMAID_EDITOR_FONT_STACK)
        expect(sharedRule).toContain('font-variant-ligatures: none')
        expect(sharedRule).toContain('letter-spacing: normal')
        expect(sharedRule).toContain('-webkit-font-smoothing: subpixel-antialiased')
        expect(sharedRule).toContain('box-sizing: border-box')
        expect(sharedRule).toContain('white-space: pre')
        expect(sharedRule).toContain('tab-size: 2')
        // 行号槽使用同一字体栈（垂直行高一致）
        const gutterRule = /#gutter \{[^}]+\}/.exec(html)?.[0] ?? ''
        expect(gutterRule).toContain(MERMAID_EDITOR_FONT_STACK)
        expect(MERMAID_EDITOR_FONT_STACK).toContain('"PingFang SC"')
        expect(MERMAID_EDITOR_FONT_STACK).toContain('"Microsoft YaHei"')
        // 末尾换行占位同步保留（textarea 尾行换行 ↔ pre 零宽占位）
        expect(html).toContain("highlightMermaid(state.text) + '\\u200b'")
    })

    it('输入渲染防抖 400ms：高于击键间隔，打字期间不闪「渲染中…」', () => {
        expect(MERMAID_RENDER_DEBOUNCE_MS).toBe(400)
        expect(html).toContain('var RENDER_DEBOUNCE_MS = 400;')
        // 「渲染中」提示仅在无可展示内容（首次加载）时出现
        expect(html).toContain("if (!state.lastValidSvg) renderingPill.className = 'show';")
    })

    it('保留上次有效 SVG 平滑换入：模板解析一次性替换 + 清理 dmmd-svg-* 临时节点', () => {
        expect(html).toContain('function cleanupMermaidTempDom()')
        expect(html).toContain('[id^="dmmd-svg-"]')
        expect(html).toContain('function swapSvg(svgMarkup)')
        expect(html).toContain('svgHost.replaceChildren(frag)')
        expect(html).toContain("svgHost.replaceChildren()")
    })

    it('缩放固定关于视口/图中心：彻底移除鼠标坐标参与', () => {
        expect(html).toContain('var cx = previewPane.clientWidth / 2;')
        expect(html).toContain('var cy = previewPane.clientHeight / 2;')
        expect(html).not.toContain('clientX - rect.left')
        expect(html).not.toContain('clientY - rect.top')
        expect(html).toMatch(/setZoom\(state\.zoom \+ delta\)/)
        expect(html).toMatch(/setZoom\(state\.zoom \+ 0\.1\)/)
    })

    it('迅捷编辑模式按钮：仅 mindmap / unimap 激活，其余图型禁用并提示', () => {
        expect(html).toContain('id="open-canvas"')
        expect(html).toContain('迅捷编辑模式')
        expect(html).toContain("var MINDMAP_HEADERS = ('mindmap unimap').split(' ');")
        expect(html).toContain("canvasBtn.disabled = !allowed;")
        expect(html).toContain('仅思维导图支持迅捷图形编辑模式')
        expect(html).toContain("type: 'openInCanvas'")
        // 默认 disabled（等待首帧 detectDiagramKind 判定）
        expect(html).toMatch(/id="open-canvas"[^>]*disabled/)
    })

    it('吞字防线：textarea 聚焦且存在未同步本地输入时不覆盖，回传本地文本', () => {
        expect(html).toContain('var focused = document.activeElement === editorEl;')
        expect(html).toContain('var hasUnsyncedLocal = state.text !== state.hostText;')
        expect(html).toContain('已保留本地未保存编辑')
    })

    it('编辑消息携带单调 seq；无新改动不回传（回环抑制）', () => {
        expect(html).toContain("type: 'edit', text: state.text, seq: state.editSeq }")
        expect(html).toContain('if (state.text === state.hostText) return;')
    })

    it('纯文本逃生通道改发 openAsPlainText（不再循环路由统一文本前端）', () => {
        expect(html).toContain("type: 'openAsPlainText'")
        expect(html).not.toContain("type: 'openAsText'")
    })

    it('unimap 头纳入语法高亮关键字', () => {
        expect(html).toContain('mindmap|unimap|timeline')
    })
})

describe('4. Host 侧（mermaidEditor / extension）接线', () => {
    const editorSrc = readSrc('../vscode-unimap/src/mermaidEditor.ts')
    const extensionSrc = readSrc('../vscode-unimap/src/extension.ts')

    it('mermaidEditor：knownWebviewTexts 回声防护 + seq 过期丢弃', () => {
        expect(editorSrc).toContain("from './mermaidSync'")
        expect(editorSrc).toContain('noteWebviewEdit(editSync, text')
        expect(editorSrc).toContain('shouldPushTextToWebview(editSync, next)')
        expect(editorSrc).not.toContain('lastTextFromWebview')
    })

    it('mermaidEditor：openInCanvas → vscode.openWith unimap.editor', () => {
        expect(editorSrc).toContain("case 'openInCanvas'")
        expect(editorSrc).toMatch(/'vscode\.openWith', document\.uri, 'unimap\.editor'/)
    })

    it('mermaidEditor：openAsPlainText → default 文本编辑器（语言 mermaid/unimap）', () => {
        expect(editorSrc).toContain("case 'openAsPlainText'")
        expect(editorSrc).toMatch(/'vscode\.openWith', document\.uri, 'default'/)
    })

    it('extension：unimap.editor 守卫非 mindmap 图型并退回统一文本前端', () => {
        expect(extensionSrc).toContain('const rawDocText = document.getText()')
        expect(extensionSrc).toContain("mermaidMindmapCapability(rawDocText) === 'diagram'")
        expect(extensionSrc).toContain('迅捷图形编辑模式仅支持思维导图')
        expect(extensionSrc).toMatch(/resolveEditor[\s\S]*?'unimap\.mermaidEditor'/)
    })

    it('extension：quickOpenMap 命令别名为 findMapDialog（旧快捷键兼容）', () => {
        expect(extensionSrc).toMatch(/'unimap\.quickOpenMap', \(\) => findMapDialog\(\)/)
        expect(extensionSrc).not.toContain('quickOpenMapDialog')
    })

    it('extension：openAsText 统一路由 .mmd/.mermaid/.um/.olook → unimap.mermaidEditor', () => {
        expect(extensionSrc).toContain('/\\.(mmd|mermaid|um|olook)$/i.test(targetUri.path)')
        expect(extensionSrc).toMatch(/'unimap\.openAsText'[\s\S]*?'unimap\.mermaidEditor'/)
    })

    it('extension：新建导图（已是 .mmd）经 unimap.openMap 路由', () => {
        const newMapBlocks = extensionSrc.match(/'unimap\.newMap(?:InFolder)?'[\s\S]*?\}\),/g) ?? []
        expect(newMapBlocks.length).toBeGreaterThanOrEqual(2)
        for (const block of newMapBlocks) {
            expect(block).toContain("'unimap.openMap', relPath")
            expect(block).not.toContain("'unimap.editor'")
        }
    })
})

describe('5. package.json：唯一搜索入口 + 统一文本前端注册', () => {
    const pkg = JSON.parse(readSrc('../vscode-unimap/package.json'))

    it('视图标题栏仅保留唯一 findMap 搜索按钮（移除 quickOpenMap 重复放大镜）', () => {
        const viewTitle = pkg.contributes.menus['view/title'] as Array<{ command: string }>
        const commands = viewTitle.map(m => m.command)
        expect(commands).not.toContain('unimap.quickOpenMap')
        expect(commands.filter(c => c === 'unimap.findMap')).toHaveLength(1)
    })

    it('quickOpenMap 命令与旧快捷键保留（别名兼容）', () => {
        expect(pkg.contributes.commands.some((c: { command: string }) => c.command === 'unimap.quickOpenMap')).toBe(true)
        const kb = (pkg.contributes.keybindings as Array<{ command: string; key: string }>).find(k => k.command === 'unimap.quickOpenMap')
        expect(kb?.key).toBe('ctrl+alt+o')
    })

    it('unimap.mermaidEditor 能打开 *.mmd / *.mermaid / *.um / *.olook（统一文本编辑前端）', () => {
        const mermaidEditor = (pkg.contributes.customEditors as Array<{ viewType: string; selector: Array<{ filenamePattern: string }> }>)
            .find(e => e.viewType === 'unimap.mermaidEditor')
        expect(mermaidEditor).toBeDefined()
        const patterns = mermaidEditor!.selector.map(s => s.filenamePattern)
        expect(patterns).toEqual(expect.arrayContaining(['*.mmd', '*.mermaid', '*.um', '*.olook']))
    })

    it('mermaid 语言覆盖 .mmd 与 .mermaid 扩展名；版本自增', () => {
        const mermaidLang = pkg.contributes.languages.find((l: { id: string }) => l.id === 'mermaid')
        expect(mermaidLang.extensions).toContain('.mmd')
        expect(mermaidLang.extensions).toContain('.mermaid')
        expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
        const [major, minor, patch] = String(pkg.version).split('.').map(Number)
        expect(major > 0 || minor > 5 || (minor === 5 && patch >= 4)).toBe(true)
    })
})
