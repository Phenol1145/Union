/**
 * Unimap 侧边栏 / 底部面板 webview（toolbar / shelf 两种视图共用一个 bundle）
 *
 * 与扩展宿主的协议：
 * - 收：{ __onelookSidebarState: true, view, state, active, targetId } —— 活跃导图的 UI 状态快照与视图类型
 * - 发：{ __onelookSidebarAction: true, action, payload, targetId } —— 工具栏/缓存栏动作，
 *        宿主转发给当前激活的导图 webview（App.vue 的命令路由消费）
 *
 * shelf 视图同时服务两处装载位（同一 bundle）：
 * - 侧边栏 `unimap.shelf`（窄容器）
 * - 底部面板 `unimap.bottomShelf`（unimap-panel 容器，宽容器）
 * 渲染采用单行横向可滚动条带：当前缓存槽位与长期缓存各占一行不换行，
 * 顶部「Unikeys 键盘流控制台」（模式徽标 / 待决键提示 / 树选择徽标）。
 *
 * 缓存槽位与键盘流状态的线格式遵循通用数据契约 @uni/unidataset/shelf
 * （供 Unidit / Unipapers 等外部扩展同构复用）。
 *
 * 视图类型通过三种途径保障，彻底解决内联脚本 CSP 拦截问题：
 * 1. 静态注入：buildSidebarHtml 在 #sidebar-root 及 <body> 属性上打标 data-view="toolbar" | "shelf"；
 * 2. 宿主握手：宿主 postMessage 时显式附带 view: 'toolbar' | 'shelf'；
 * 3. 全局兼容：兜底读取 globalThis.__UNIMAP_VIEW__，最后 fallback 到 'toolbar'。
 */

import {
    describeShelfScope,
    normalizeKeyboardState,
    normalizeShelfState,
    type UnimapKeyboardState,
    type UnimapShelfSlotView,
} from '@uni/unidataset/shelf'
import { describePointerKind } from '@uni/unidataset/pointer'

type ShelfItemView = UnimapShelfSlotView

interface PinnedShelfItemView {
    id: string
    tier: 'current' | 'pinned'
    kind: string
    label: string
    pointerId?: string | null
    docId?: string | null
    docName?: string | null
    nodeId?: string | null
    relPath?: string | null
    scope?: 'node' | 'tree'
    nodeCount?: number | null
    previewText?: string
    updatedAt?: number
}

interface UiState {
    docName?: string
    dirty?: boolean
    nodeCount?: number
    zoom?: number
    canUndo?: boolean
    canRedo?: boolean
    layout?: string
    zenMode?: boolean
    hideEmptyEdgeTypes?: boolean
    rainbowBranch?: boolean
    connectionStyle?: string
    theme?: string
    shelf?: { items: ShelfItemView[]; activeIndex: number; pinnedItems?: PinnedShelfItemView[] }
    /** Unikeys 键盘流控制台快照（契约字段：mode/pendingKeys/hints/treeSelection/message） */
    keyboard?: UnimapKeyboardState
}

interface VsCodeApi {
    postMessage(msg: unknown): void
}

declare function acquireVsCodeApi(): VsCodeApi
declare const __UNIMAP_VIEW__: 'toolbar' | 'shelf' | undefined

const vscode = acquireVsCodeApi()

function detectView(): 'toolbar' | 'shelf' {
    const rootEl = document.getElementById('sidebar-root')
    const attr = rootEl?.getAttribute('data-view') || document.body?.dataset?.view
    if (attr === 'shelf' || attr === 'toolbar') return attr
    if (typeof __UNIMAP_VIEW__ !== 'undefined' && (__UNIMAP_VIEW__ === 'shelf' || __UNIMAP_VIEW__ === 'toolbar')) {
        return __UNIMAP_VIEW__
    }
    return 'toolbar'
}

let currentView: 'toolbar' | 'shelf' = detectView()

const root = document.getElementById('sidebar-root') as HTMLDivElement
root.className = `um-view um-view-${currentView}`

/** 最近一次状态（无活跃导图时为 null） */
let state: UiState | null = null

type HostMode = 'map' | 'text' | 'mermaid' | 'none'
let hostMode: HostMode = 'none'
let active: string | null = null
let targetId: string | null = null
/** text 模式下活跃文件标识（vault 相对路径或本机绝对路径） */
let textFile: string | null = null

function send(action: string, payload?: unknown, renderedTarget: string | null = null): void {
    if (renderedTarget !== targetId) return
    vscode.postMessage({ __onelookSidebarAction: true, action, payload, targetId: renderedTarget })
}

function h(tag: string, attrs: Record<string, string | boolean | undefined> = {}, ...children: (Node | string)[]): HTMLElement {
    const el = document.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === false) continue
        if (key === 'class') el.className = String(value)
        else if (key === 'text') el.textContent = String(value)
        else if (value === true) el.setAttribute(key, '')
        else el.setAttribute(key, String(value))
    }
    for (const child of children) {
        if (typeof child === 'string') el.appendChild(document.createTextNode(child))
        else el.appendChild(child)
    }
    return el
}

function button(label: string, action: string, opts: { title?: string; disabled?: boolean; payload?: unknown; primary?: boolean; class?: string } = {}): HTMLElement {
    const classes = ['um-btn']
    if (opts.primary) classes.push('um-btn-primary')
    if (opts.class) classes.push(opts.class)
    const el = h('button', {
        class: classes.join(' '),
        title: opts.title ?? label,
        type: 'button',
    }, label)
    if (opts.disabled) el.setAttribute('disabled', '')
    const renderedTarget = targetId
    el.addEventListener('click', () => send(action, opts.payload, renderedTarget))
    return el
}

function btnGroup(...buttons: HTMLElement[]): HTMLElement {
    return h('div', { class: 'um-btn-group' }, ...buttons)
}

// ---------- 工具栏视图 ----------

function renderTarget(): HTMLElement {
    const name = active || state?.docName || '当前导图'
    return h('div', { class: 'um-target' },
        h('span', { class: 'um-target-label', text: '当前导图' }),
        h('strong', { class: 'um-target-name', title: name, text: name }),
        ...(state?.dirty ? [h('span', { class: 'um-unsaved', text: '未保存' })] : []),
    )
}

function renderEmpty(): HTMLElement {
    return h('div', { class: 'um-empty' },
        h('div', { class: 'um-empty-title', text: active ? '正在载入导图' : '当前没有选中的导图' }),
        h('div', { class: 'um-empty-sub', text: active || '请切换到导图标签，或从导图树中打开一篇导图。' }),
    )
}

function renderToolbar(): void {
    root.replaceChildren()

    if (hostMode === 'text' || hostMode === 'mermaid') {
        const preview = hostMode === 'mermaid'
        const mermaid = /\.(mmd|mermaid)$/i.test(textFile ?? '')
        const switchButton = preview
            ? button('纯文本显示', 'open-as-text', { primary: true })
            : mermaid
                ? button('打开 Mermaid 预览', 'open-as-mermaid', { primary: true })
                : button('进入导图模式', 'open-as-map', { primary: true })
        const panel = h('div', { class: 'um-textmode' },
            h('div', { class: 'um-textmode-badge', text: preview ? 'Mermaid 双栏预览' : mermaid ? 'Mermaid 源码' : '导图源码' }),
            h('div', { class: 'um-textmode-file', title: textFile ?? '', text: textFile || '未识别文件' }),
        )
        root.appendChild(panel)
        root.appendChild(h('div', { class: 'um-group' },
            h('div', { class: 'um-group-title', text: '模式切换' }),
            h('div', { class: 'um-btn-grid' }, switchButton),
        ))
        return
    }

    if (!state) {
        root.appendChild(renderEmpty())
        return
    }
    root.appendChild(renderTarget())

    const groups: { title: string; items: HTMLElement[] }[] = [
        {
            title: '编辑与节点',
            items: [
                btnGroup(
                    button('↶ 撤销', 'undo', { title: '撤销 (Ctrl+Z)', disabled: !state.canUndo }),
                    button('↷ 重做', 'redo', { title: '重做 (Ctrl+Y)', disabled: !state.canRedo }),
                ),
                button('+ 子节点', 'add-child', { title: '添加子节点 (Tab)' }),
                button('+ 同级', 'add-sibling', { title: '添加同级节点 (Enter)' }),
                btnGroup(
                    button('+ 表格', 'add-table-node', { title: '插入表格子节点' }),
                    button('+ 代码', 'add-code-node', { title: '插入代码块子节点' }),
                    button('+ 公式', 'add-math-node', { title: '插入公式子节点 (LaTeX)' }),
                ),
                button('赋予类型…', 'assign-node-type', { title: '为选中节点赋予类型 (Shift+T)' }),
                button('管理类型…', 'edit-node-types', { title: '打开 UniMap 节点类型可视化编辑器' }),
                button('去类型化', 'untype-node', { title: '移除节点类型并无损拍平边类型枢纽 (Shift+T)' }),
                button(
                    state.hideEmptyEdgeTypes ? '空边节点：隐藏' : '空边节点：显示',
                    'toggle-empty-edge-types',
                    { title: '切换隐藏/显示无连接的类型化边节点 (S)', primary: !!state.hideEmptyEdgeTypes },
                ),
                button('删除', 'delete-node', { title: '删除节点 (Delete)' }),
                button('搜索', 'search', { title: '搜索节点 (Ctrl+F)' }),
                btnGroup(
                    button('B', 'format-bold', { title: '加粗：选区包裹 ** (Ctrl+B)' }),
                    button('I', 'format-italic', { title: '斜体：选区包裹 * (Ctrl+I)' }),
                    button('S', 'format-strike', { title: '删除线：选区包裹 ~~' }),
                    button('∑', 'format-math', { title: '行内公式：选区包裹 $' }),
                ),
            ],
        },
        {
            title: '视图与导航',
            items: [
                btnGroup(
                    button('−', 'zoom-out', { title: '缩小' }),
                    button(`${state.zoom ?? 100}%`, 'zoom-reset', { title: '重置缩放 (100%)' }),
                    button('＋', 'zoom-in', { title: '放大' }),
                ),
                button('纯文本显示', 'open-as-text', { title: '以纯文本 DSL 方式打开当前导图' }),
                button('全屏', 'fullscreen', { title: '全屏模式' }),
                button(state.zenMode ? '退出禅' : '禅模式', 'zen', { title: '禅模式 (Esc 退出)', primary: !!state.zenMode }),
                button('大纲', 'outline', { title: '大纲面板' }),
                button('属性', 'properties', { title: '属性面板' }),
                button('演说', 'pitch', { title: '演说幻灯片模式' }),
                button('命令面板', 'palette', { title: '命令面板 (Ctrl+K)' }),
            ],
        },
        {
            title: '布局与样式',
            items: [
                btnGroup(
                    button('思维导图', 'layout', { payload: 'mind', primary: state.layout === 'mind' }),
                    button('树形', 'layout', { payload: 'tree', primary: state.layout === 'tree' }),
                    button('鱼骨图', 'layout', { payload: 'fishbone', primary: state.layout === 'fishbone' }),
                    button('组织架构', 'layout', { payload: 'org', primary: state.layout === 'org' }),
                ),
                btnGroup(
                    button('曲线', 'connection-style', { payload: 'curve', primary: state.connectionStyle === 'curve' }),
                    button('直线', 'connection-style', { payload: 'straight', primary: state.connectionStyle === 'straight' }),
                    button('折线', 'connection-style', { payload: 'polyline', primary: state.connectionStyle === 'polyline' }),
                ),
                btnGroup(
                    button('亮色', 'theme', { payload: 'light', primary: state.theme === 'light' }),
                    button('暗色', 'theme', { payload: 'dark', primary: state.theme === 'dark' }),
                    button('清新', 'theme', { payload: 'fresh', primary: state.theme === 'fresh' }),
                ),
                button(state.rainbowBranch ? '彩虹分支：开' : '彩虹分支：关', 'rainbow', { primary: !!state.rainbowBranch }),
            ],
        },
        {
            title: '产物导出 (Product)',
            items: [
                button('Bake Markdown', 'bake-product', { payload: { format: 'markdown' }, title: 'Bake document to productRoot (Markdown)' }),
                button('Bake Mermaid', 'bake-product', { payload: { format: 'mermaid' }, title: 'Bake document to productRoot (Mermaid)' }),
                button('Bake HTML', 'bake-product', { payload: { format: 'html' }, title: 'Bake document to productRoot (HTML)' }),
                button('Bake JSON', 'bake-product', { payload: { format: 'json' }, title: 'Bake document to productRoot (JSON)' }),
            ],
        },
    ]

    for (const group of groups) {
        root.appendChild(h('div', { class: 'um-group' },
            h('div', { class: 'um-group-title', text: group.title }),
            h('div', { class: 'um-btn-grid' }, ...group.items),
        ))
    }
}

// ---------- 缓存栏视图（侧边栏窄容器 + 底部面板宽容器响应式） ----------

/** 内置三态徽标文案；自定义 unikeys 模式直接展示模式 id */
function modeBadgeLabel(mode: string): string {
    if (mode === 'observe') return '观察模式 (OBSERVE)'
    if (mode === 'layout') return '布局模式 (LAYOUT)'
    if (mode === 'editing') return '编辑模式 (EDIT)'
    return `自定义模式 ${mode}`
}

/** 模式徽标样式类：observe 灰 / layout 蓝 / editing 绿 / 自定义紫（与 App.vue 状态栏同色系） */
function modeBadgeClass(mode: string): string {
    if (mode === 'observe') return 'um-kb-mode mode-observe'
    if (mode === 'layout') return 'um-kb-mode mode-layout'
    if (mode === 'editing') return 'um-kb-mode mode-editing'
    return 'um-kb-mode mode-custom'
}

function kbd(key: string): HTMLElement {
    return h('kbd', { class: 'um-kbd', text: key })
}

function hintTag(key: string, label: string): HTMLElement {
    return h('span', { class: 'um-kb-hint' }, kbd(key), h('span', { class: 'um-kb-hint-label', text: label }))
}

/** 无待决键时的静态按键提示（镜像 App.vue 状态栏；自定义模式展示引擎 hints） */
function renderStaticHints(kb: UnimapKeyboardState, hasShelfItems: boolean): HTMLElement {
    if (kb.mode === 'observe') {
        return h('span', { class: 'um-kb-static', text: 'f 聚焦 · : 命令（新建/设置）· 方向键 平移 · +/− 缩放' })
    }
    if (kb.mode === 'layout') {
        const wrap = h('span', { class: 'um-kb-static' },
            h('span', { text: 'hjkl 移动 · ⇥/⏎ 子级/同级 · t/c/g 视图 · y 浅绑定 · Y 深度绑定 · d 剪切 · u 解绑 · space 编辑 · Esc 观察' }),
        )
        if (hasShelfItems) {
            wrap.appendChild(h('span', { class: 'um-kb-static-shelf', text: ' · 缓存 [ ] 切换 · p 子级 · P 同级 · r 替换 · x 释放' }))
        }
        return wrap
    }
    if (kb.mode === 'editing') {
        return h('span', { class: 'um-kb-static', text: 'Enter 提交 · Shift+Enter 换行 · ⌘/Ctrl+Enter / Shift+Enter 代码块保存 · ⌘/Ctrl+S 保存 · Esc 取消' })
    }
    // 自定义 unikeys 模式：直接展示该状态下可用的按键提示标签
    if (kb.hints.length) {
        return h('span', { class: 'um-kb-hints' }, ...kb.hints.map(hint => hintTag(hint.key, hint.label)))
    }
    return h('span', { class: 'um-kb-static', text: `Unikeys 模式 ${kb.mode}` })
}

/**
 * Unikeys 键盘流控制台：模式徽标 + 待决键序列 which-key 提示 + 树选择徽标 + 槽位相对位置。
 * 宽容器（底部面板）单行横向铺开；窄容器（侧边栏）自动换行堆叠。
 */
export function renderKeyboardConsole(kb: UnimapKeyboardState, shelfTotal: number, activeIndex: number): HTMLElement {
    const consoleEl = h('div', { class: 'um-kb-console' })

    const head = h('div', { class: 'um-kb-head' },
        h('span', { class: modeBadgeClass(kb.mode), text: `-- ${modeBadgeLabel(kb.mode)} --` }),
    )
    if (kb.treeSelection) {
        head.appendChild(h('span', {
            class: 'um-kb-tree',
            title: `已选中子树「${kb.treeSelection.rootText}」共 ${kb.treeSelection.count} 节点`,
            text: `树选择「${kb.treeSelection.rootText}」· ${kb.treeSelection.count} 节点`,
        }))
    }
    consoleEl.appendChild(head)

    const body = h('div', { class: 'um-kb-body' })
    if (kb.pendingKeys.length) {
        const pending = h('span', { class: 'um-kb-pending' },
            h('span', { class: 'um-kb-pending-keys', text: `${kb.pendingKeys.join(' ')} ›` }),
        )
        for (const hint of kb.hints) pending.appendChild(hintTag(hint.key, hint.label))
        body.appendChild(pending)
    } else {
        body.appendChild(renderStaticHints(kb, shelfTotal > 0))
    }
    if (shelfTotal > 0) {
        const clampedActive = Math.max(0, Math.min(activeIndex, shelfTotal - 1))
        body.appendChild(h('span', { class: 'um-kb-message', text: `${clampedActive + 1} / ${shelfTotal}` }))
    }
    consoleEl.appendChild(body)
    return consoleEl
}

let savedCurrentScrollLeft = 0
let savedPinnedScrollLeft = 0
let lastActiveTrackKey = ''

export function computeCenteredScrollLeft(
    itemOffsetLeft: number,
    itemWidth: number,
    containerWidth: number,
    scrollWidth: number,
): number {
    const maxScroll = Math.max(0, scrollWidth - containerWidth)
    const raw = Math.round(itemOffsetLeft - (containerWidth - itemWidth) / 2)
    return Math.max(0, Math.min(raw, maxScroll))
}

export function centerShelfItem(list: HTMLElement, itemEl: HTMLElement, smooth: boolean): void {
    const containerWidth = list.clientWidth
    const scrollWidth = list.scrollWidth
    if (containerWidth <= 0 || scrollWidth <= containerWidth) {
        savedCurrentScrollLeft = 0
        if (typeof list.scrollTo === 'function') {
            list.scrollTo({ left: 0, behavior: smooth ? 'smooth' : 'auto' })
        } else {
            list.scrollLeft = 0
        }
        return
    }
    const listRect = typeof list.getBoundingClientRect === 'function' ? list.getBoundingClientRect() : null
    const itemRect = typeof itemEl.getBoundingClientRect === 'function' ? itemEl.getBoundingClientRect() : null
    const hasRect = Boolean(listRect && itemRect && (itemRect.width > 0 || listRect.width > 0))
    const itemWidth = hasRect && itemRect!.width > 0 ? itemRect!.width : itemEl.offsetWidth
    const itemOffsetLeft = hasRect
        ? itemRect!.left - listRect!.left - (list.clientLeft || 0) + list.scrollLeft
        : itemEl.offsetLeft
    const targetLeft = computeCenteredScrollLeft(itemOffsetLeft, itemWidth, containerWidth, scrollWidth)
    savedCurrentScrollLeft = targetLeft
    if (typeof list.scrollTo === 'function') {
        list.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' })
    } else {
        list.scrollLeft = targetLeft
    }
}

function attachHorizontalWheelScroll(el: HTMLElement, onScroll: (scrollLeft: number) => void): void {
    el.addEventListener('wheel', (e: WheelEvent) => {
        if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.preventDefault()
            el.scrollLeft += e.deltaY
            onScroll(el.scrollLeft)
        }
    }, { passive: false })
    el.addEventListener('scroll', () => {
        onScroll(el.scrollLeft)
    }, { passive: true })
}

function renderShelf(): void {
    const prevCurrentList = root.querySelector<HTMLElement>('.um-shelf-list:not(.um-pinned-list)')
    if (prevCurrentList) savedCurrentScrollLeft = prevCurrentList.scrollLeft
    const prevPinnedList = root.querySelector<HTMLElement>('.um-pinned-list')
    if (prevPinnedList) savedPinnedScrollLeft = prevPinnedList.scrollLeft

    root.replaceChildren()

    if (!state) {
        lastActiveTrackKey = ''
        savedCurrentScrollLeft = 0
        savedPinnedScrollLeft = 0
        root.appendChild(renderEmpty())
        return
    }

    const renderedTarget = targetId
    const items = state.shelf?.items ?? []
    const activeIndex = state.shelf?.activeIndex ?? 0
    const clampedActive = items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : 0
    const pinnedItems = state.shelf?.pinnedItems ?? []

    // 顶部：Unikeys 键盘流控制台（按键实时提示；宽容器时与槽位卡片纵向分区）
    if (state.keyboard) {
        root.appendChild(renderKeyboardConsole(state.keyboard, items.length, clampedActive))
    }

    const header = h('div', { class: 'um-shelf-header' },
        renderTarget(),
        h('span', { class: 'um-shelf-title', text: '当前缓存槽位' }),
        h('span', { class: 'um-shelf-count', text: String(items.length) }),
    )
    if (items.length > 0) {
        header.appendChild(h('span', { class: 'um-shelf-active', text: `活跃 ${clampedActive + 1}` }))
        header.appendChild(btnGroup(
            button('‹', 'shelf-prev', { title: '上一槽位 ([)' }),
            button('›', 'shelf-next', { title: '下一槽位 (])' }),
        ))
        header.appendChild(button('清空 (X)', 'shelf-clear', { title: '清空全部缓存槽位 (Shift+X)' }))
    }
    root.appendChild(header)

    if (items.length === 0) {
        lastActiveTrackKey = ''
        savedCurrentScrollLeft = 0
        root.appendChild(h('div', { class: 'um-shelf-guide' },
            h('div', { class: 'um-guide-title', text: '暂无收集的节点块' }),
            h('div', { class: 'um-guide-desc', text: '在导图编辑区中选中节点，可通过以下快捷键收集排队：' }),
            h('ul', { class: 'um-guide-list' },
                h('li', {}, kbd('y'), ' 复制单个节点（加入槽位）'),
                h('li', {}, kbd('d'), ' 剪切单个节点（加入槽位）'),
                h('li', {}, kbd('a'), ' 选中整棵子树放入槽位'),
            ),
            h('div', { class: 'um-guide-desc', text: '收集后可单击槽位切换，或按键绑定与粘贴：' }),
            h('ul', { class: 'um-guide-list' },
                h('li', {}, kbd('p'), ' 绑定为当前节点的子级'),
                h('li', {}, kbd('P'), ' 绑定为当前节点的同级'),
                h('li', {}, kbd('r'), ' 替换当前选中节点'),
                h('li', {}, kbd('['), ' / ', kbd(']'), ' 切换槽位，', kbd('x'), ' 释放槽位，', kbd('Shift+X'), ' 清空全部'),
            ),
        ))
    } else {
        const list = h('div', { class: 'um-shelf-list' })
        let activeRowEl: HTMLElement | null = null
        items.forEach((item, index) => {
            const isSelected = index === clampedActive
            const row = h('div', { class: isSelected ? 'um-shelf-item active' : 'um-shelf-item' })
            if (isSelected) activeRowEl = row
            row.title = item.scope === 'tree'
                ? `槽位 ${index + 1}：整棵树（${item.nodeCount ?? '?'} 节点）· ${item.docName} · ${item.text}`
                : `槽位 ${index + 1}：节点 · ${item.docName} · ${item.text}`

            row.appendChild(h('span', { class: 'um-shelf-slot', text: String(index + 1) }))

            // 徽标：通用指针槽位展示指针类别（导图节点/导图树/数据表/文献摘录/代码切片/文档活块），
            // legacy 槽位（无 pointer）回退到原 scope 徽标（节点/树）
            if (item.pointer) {
                const isTree = item.pointer.kind === 'map_tree'
                row.title = `槽位 ${index + 1}：${describePointerKind(item.pointer.kind)}${isTree ? `（${item.nodeCount ?? '?'} 节点）` : ''} · ${item.docName} · ${item.text}\n${item.pointer.uri}`
                row.appendChild(h('span', {
                    class: `um-shelf-kind kind-${item.pointer.kind}`,
                    title: `通用指针 · ${describePointerKind(item.pointer.kind)}\n${item.pointer.uri}`,
                    text: `${describePointerKind(item.pointer.kind)}${isTree && item.nodeCount ? ` ${item.nodeCount}` : ''}`,
                }))
            } else {
                row.appendChild(h('span', {
                    class: item.scope === 'tree' ? 'um-shelf-scope is-tree' : 'um-shelf-scope',
                    title: item.scope === 'tree' ? `整棵子树 · ${item.nodeCount ?? '?'} 节点` : '单节点引用',
                    text: `${describeShelfScope(item.scope)}${item.scope === 'tree' && item.nodeCount ? ` ${item.nodeCount}` : ''}`,
                }))
            }
            const main = h('div', { class: 'um-shelf-main' },
                h('span', { class: 'um-shelf-text', text: item.text || '（空节点）' }),
                h('span', { class: 'um-shelf-doc', text: item.docName }),
            )
            row.appendChild(main)

            // 通用指针槽位（数据表/文献/代码/文档活块）无法按 p/P/r 绑定为导图引用，只保留固定与释放
            const bindable = !item.pointer || item.pointer.kind === 'map_node' || item.pointer.kind === 'map_tree'
            const opButtons: HTMLElement[] = []
            if (bindable) {
                opButtons.push(
                    button('子', 'shelf-paste-child', { title: '绑定为子节点 (p)', payload: index }),
                    button('同', 'shelf-paste-sibling', { title: '绑定为同级节点 (P)', payload: index }),
                    button('替', 'shelf-replace', { title: '替换选中节点 (r)', payload: index }),
                )
            }
            opButtons.push(button('固定', 'shelf-pin', { title: '固定到 Unidit 长期缓存 (跨 VSCode 重启保留)', payload: index }))
            opButtons.push(button('×', 'shelf-release', { title: '释放该槽位 (x)', payload: index }))
            const ops = h('div', { class: 'um-shelf-ops' }, ...opButtons)
            row.appendChild(ops)

            row.addEventListener('click', (e: MouseEvent) => {
                if ((e.target as HTMLElement).closest('.um-shelf-ops')) return
                send('shelf-select', index, renderedTarget)
            })
            list.appendChild(row)
        })
        root.appendChild(list)

        list.scrollLeft = savedCurrentScrollLeft
        attachHorizontalWheelScroll(list, (left) => { savedCurrentScrollLeft = left })
        const activeTrackKey = `${clampedActive}:${items[clampedActive]?.id ?? ''}:${items.length}`
        if (activeTrackKey !== lastActiveTrackKey) {
            const hadPrevActive = lastActiveTrackKey !== ''
            lastActiveTrackKey = activeTrackKey
            const targetEl = activeRowEl as HTMLElement | null
            if (targetEl) {
                const schedule = typeof requestAnimationFrame === 'function'
                    ? requestAnimationFrame
                    : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)
                schedule(() => centerShelfItem(list, targetEl, hadPrevActive))
            }
        }
    }

    if (pinnedItems.length > 0) {
        const pinnedSection = h('div', { class: 'um-pinned-section' })
        pinnedSection.appendChild(h('div', { class: 'um-shelf-header um-pinned-header' },
            h('span', { class: 'um-shelf-title', text: 'Unidit 长期缓存 (关闭 VSCode 不丢失)' }),
            h('span', { class: 'um-shelf-count', text: String(pinnedItems.length) }),
        ))
        const pinnedList = h('div', { class: 'um-shelf-list um-pinned-list' })
        pinnedItems.forEach((pItem, pIndex) => {
            const row = h('div', { class: 'um-shelf-item um-pinned-item' })
            const sourceText = pItem.docName || pItem.relPath || pItem.kind
            row.title = `长期缓存 #${pIndex + 1}：${pItem.label} · ${sourceText}`

            row.appendChild(h('span', { class: 'um-shelf-pin-badge', text: 'PIN' }))
            row.appendChild(h('span', {
                class: pItem.scope === 'tree' ? 'um-shelf-scope is-tree' : 'um-shelf-scope',
                text: `${describeShelfScope(pItem.scope)}${pItem.scope === 'tree' && pItem.nodeCount ? ` ${pItem.nodeCount}` : ''}`,
            }))
            row.appendChild(h('div', { class: 'um-shelf-main' },
                h('span', { class: 'um-shelf-text', text: pItem.label || pItem.previewText || '（空节点）' }),
                h('span', { class: 'um-shelf-doc', text: sourceText }),
            ))
            row.appendChild(h('div', { class: 'um-shelf-ops um-pinned-ops' },
                button('使用', 'shelf-activate-pinned', { title: '载入当前缓存槽位并立即激活 (按 p / P / r 粘贴)', payload: pItem, primary: true }),
                button('取消固定', 'shelf-unpin', { title: '从长期缓存取消固定', payload: pItem.id }),
            ))
            row.addEventListener('click', (e: MouseEvent) => {
                if ((e.target as HTMLElement).closest('.um-shelf-ops')) return
                send('shelf-activate-pinned', pItem, renderedTarget)
            })
            pinnedList.appendChild(row)
        })
        pinnedSection.appendChild(pinnedList)
        root.appendChild(pinnedSection)

        pinnedList.scrollLeft = savedPinnedScrollLeft
        attachHorizontalWheelScroll(pinnedList, (left) => { savedPinnedScrollLeft = left })
    } else {
        savedPinnedScrollLeft = 0
    }
}

// ---------- 状态接入与渲染 ----------

function render(): void {
    if (currentView === 'toolbar') renderToolbar()
    else renderShelf()
}

window.addEventListener('message', (ev: MessageEvent) => {
    const data = ev.data as {
        __onelookSidebarState?: boolean
        view?: 'toolbar' | 'shelf'
        state?: UiState | null
        hostMode?: HostMode
        targetId?: string | null
        active?: string | null
        textFile?: string | null
    } | undefined
    if (!data || data.__onelookSidebarState !== true) return
    if (data.view && (data.view === 'toolbar' || data.view === 'shelf')) {
        currentView = data.view
        root.className = `um-view um-view-${currentView}`
    }
    hostMode = data.hostMode ?? (data.state ? 'map' : 'none')
    textFile = data.textFile || null
    active = hostMode === 'map' ? data.active ?? null : null
    targetId = data.targetId ?? null
    if (hostMode === 'map' && data.state && typeof data.state === 'object') {
        // 线格式经通用数据契约归一化：异常/缺字段的快照降级渲染而不抛错
        const shelfState = normalizeShelfState(data.state.shelf)
        const keyboardState = normalizeKeyboardState(data.state.keyboard)
        const rawPinned = (data.state.shelf as { pinnedItems?: unknown } | undefined)?.pinnedItems
        const pinnedItems: PinnedShelfItemView[] = Array.isArray(rawPinned)
            ? rawPinned.filter((p): p is PinnedShelfItemView => (
                Boolean(p) && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string' && typeof (p as { label?: unknown }).label === 'string'
            ))
            : []
        state = {
            ...data.state,
            shelf: shelfState ? { ...shelfState, ...(pinnedItems.length > 0 ? { pinnedItems } : {}) } : undefined,
            keyboard: keyboardState ?? undefined,
        }
    } else {
        state = null
    }
    render()
})

window.addEventListener('resize', () => {
    if (currentView !== 'shelf') return
    const list = root.querySelector<HTMLElement>('.um-shelf-list:not(.um-pinned-list)')
    const activeEl = list?.querySelector<HTMLElement>('.um-shelf-item.active')
    if (list && activeEl) {
        centerShelfItem(list, activeEl, false)
    }
})

render()

// 立即向宿主发送就绪信号，请求回放当前活跃导图的状态快照（解决冷启动消息丢失问题）
send('sidebar-ready')

// 样式
const css = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size, 12px);
  color: var(--vscode-foreground);
  background: var(--vscode-sideBar-background);
  line-height: 1.4;
}
.um-view {
  padding: 4px 8px;
  user-select: none;
}

.um-target {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  padding: 4px 2px;
}
.um-target-label, .um-unsaved {
  flex: none;
  color: var(--vscode-descriptionForeground);
  font-size: 11px;
}
.um-target-name {
  min-width: 0;
  overflow-wrap: anywhere;
  font-weight: 600;
}
.um-shelf-header .um-target-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.um-shelf-header .um-target-label {
  display: none;
}
.um-empty {
  padding: 24px 8px;
  text-align: center;
  overflow-wrap: anywhere;
}
.um-empty-title {
  font-weight: 600;
  margin-bottom: 6px;
  font-size: 12px;
}
.um-empty-sub {
  color: var(--vscode-descriptionForeground);
  line-height: 1.6;
  font-size: 11px;
}

/* 纯文本 DSL 模式面板 */
.um-textmode {
  padding: 10px 8px;
  margin-bottom: 8px;
  border-radius: 5px;
  background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.06));
  border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.18));
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.um-textmode-badge {
  align-self: flex-start;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.5px;
  padding: 1px 7px;
  border-radius: 4px;
  color: #fff;
  background: #0891b2;
}
.um-textmode-file {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 分组与网格 */
.um-group {
  margin-bottom: 8px;
}
.um-group-title {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--vscode-descriptionForeground);
  margin-bottom: 4px;
  padding: 0 1px;
}
.um-btn-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  align-items: center;
}

/* 按钮基础 */
.um-btn {
  font-family: inherit;
  font-size: 11px;
  padding: 2px 6px;
  height: 22px;
  line-height: 16px;
  border-radius: 3px;
  border: 1px solid var(--vscode-panel-border, transparent);
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.1s ease;
}
.um-btn:hover:not(:disabled) {
  background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
}
.um-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.um-btn-primary {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
  border-color: transparent;
  font-weight: 500;
}
.um-btn-primary:hover:not(:disabled) {
  background: var(--vscode-button-hoverBackground);
}

/* 并列微型按钮组 */
.um-btn-group {
  display: inline-flex;
  align-items: stretch;
}
.um-btn-group > .um-btn {
  border-radius: 0;
  margin-right: -1px;
}
.um-btn-group > .um-btn:first-child {
  border-top-left-radius: 3px;
  border-bottom-left-radius: 3px;
}
.um-btn-group > .um-btn:last-child {
  border-top-right-radius: 3px;
  border-bottom-right-radius: 3px;
  margin-right: 0;
}
.um-btn-group > .um-btn:hover,
.um-btn-group > .um-btn:focus,
.um-btn-group > .um-btn-primary {
  z-index: 1;
}

/* 缓存栏 Shelf 样式 */
.um-shelf-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 2px 4px;
  font-weight: 600;
  border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
  margin-bottom: 4px;
}
.um-shelf-title {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--vscode-descriptionForeground);
}
.um-shelf-count {
  min-width: 16px;
  padding: 0 5px;
  border-radius: 8px;
  text-align: center;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
  font-size: 10px;
  line-height: 15px;
  font-weight: normal;
}
.um-shelf-header .um-btn {
  margin-left: auto;
  padding: 1px 6px;
  font-size: 10px;
  height: 18px;
  line-height: 14px;
}

.um-shelf-guide {
  padding: 10px 8px;
  background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.05));
  border-radius: 4px;
  border-left: 3px solid var(--vscode-button-background);
}
.um-guide-title {
  font-weight: 600;
  font-size: 12px;
  margin-bottom: 6px;
}
.um-guide-desc {
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
  margin-top: 6px;
  margin-bottom: 4px;
  line-height: 1.4;
}
.um-guide-list {
  list-style: none;
  padding-left: 4px;
}
.um-guide-list li {
  font-size: 11px;
  line-height: 1.7;
}
.um-guide-list kbd {
  font-family: inherit;
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.4));
  background: var(--vscode-editor-background);
  color: var(--vscode-editor-foreground);
  box-shadow: 0 1px 0 rgba(0,0,0,0.2);
}

.um-shelf-list {
  position: relative;
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 6px;
  width: 100%;
  scrollbar-width: thin;
  scrollbar-color: var(--vscode-scrollbarSlider-background, rgba(128, 128, 128, 0.45)) transparent;
}
.um-shelf-list::-webkit-scrollbar {
  height: 6px;
}
.um-shelf-list::-webkit-scrollbar-track {
  background: transparent;
}
.um-shelf-list::-webkit-scrollbar-thumb {
  background: var(--vscode-scrollbarSlider-background, rgba(128, 128, 128, 0.45));
  border-radius: 999px;
}
.um-shelf-list::-webkit-scrollbar-thumb:hover {
  background: var(--vscode-scrollbarSlider-hoverBackground, rgba(128, 128, 128, 0.7));
}
.um-shelf-item {
  flex: 0 0 auto;
  min-width: 190px;
  max-width: 300px;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
  border: 1px solid transparent;
  background: var(--vscode-list-inactiveSelectionBackground, transparent);
  transition: background 0.1s;
}
.um-shelf-item:hover {
  background: var(--vscode-list-hoverBackground);
}
.um-shelf-item.active {
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground);
  border-color: var(--vscode-focusBorder);
}
.um-shelf-slot {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 600;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
}
.um-shelf-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.um-shelf-text {
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.um-shelf-doc {
  font-size: 10px;
  color: var(--vscode-descriptionForeground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.um-shelf-item.active .um-shelf-doc {
  color: var(--vscode-list-activeSelectionForeground);
  opacity: 0.85;
}
.um-shelf-tree {
  display: inline-block;
  margin-right: 4px;
  padding: 0 3px;
  border: 1px solid var(--vscode-contrastBorder, currentColor);
  border-radius: 2px;
  font-size: 9px;
  line-height: 12px;
}
.um-shelf-scope {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  line-height: 14px;
  border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.4));
  color: var(--vscode-descriptionForeground);
  background: var(--vscode-editor-background, transparent);
}
.um-shelf-scope.is-tree {
  color: var(--vscode-symbolEnumMemberForeground, #8b5cf6);
  border-color: rgba(139, 92, 246, 0.55);
}
/* 通用指针类别徽标：各类目标专属色（缓存栏多元指针槽位识别） */
.um-shelf-kind {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  line-height: 14px;
  font-weight: 600;
  border: 1px solid transparent;
  color: #fff;
  white-space: nowrap;
}
.um-shelf-kind.kind-map_node { background: #3b82f6; }
.um-shelf-kind.kind-map_tree { background: #8b5cf6; }
.um-shelf-kind.kind-table_cell { background: #0891b2; }
.um-shelf-kind.kind-table_slice { background: #0d9488; }
.um-shelf-kind.kind-literature_clip { background: #d97706; }
.um-shelf-kind.kind-code_slice { background: #16a34a; }
.um-shelf-kind.kind-unidoc_block { background: #db2777; }
.um-shelf-active {
  flex: none;
  font-size: 10px;
  color: var(--vscode-descriptionForeground);
  padding: 0 4px;
}

/* Unikeys 键盘流控制台 */
.um-kb-console {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 8px;
  margin-bottom: 4px;
  border-radius: 5px;
  background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.06));
  border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.18));
}
.um-kb-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.um-kb-mode {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.5px;
  padding: 1px 7px;
  border-radius: 4px;
  color: #fff;
  background: var(--vscode-badge-background, #6b7280);
}
.um-kb-mode.mode-observe { background: #6b7280; }
.um-kb-mode.mode-layout { background: var(--vscode-button-background, #3b82f6); }
.um-kb-mode.mode-editing { background: #16a34a; }
.um-kb-mode.mode-custom { background: #8b5cf6; }
.um-kb-tree {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 10px;
  font-weight: 500;
  color: #8b5cf6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.um-kb-body {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
}
.um-kb-pending {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.um-kb-pending-keys {
  font-family: var(--vscode-editor-font-family, 'SF Mono', Menlo, monospace);
  font-weight: 600;
  color: var(--vscode-button-background, #3b82f6);
}
.um-kb-hints {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.um-kb-hint {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.um-kb-hint-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.um-kb-static {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.9;
}
.um-kb-static-shelf {
  color: var(--vscode-button-background, #3b82f6);
  opacity: 0.95;
}
.um-kb-message {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 10px;
  font-weight: 500;
  color: #16a34a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.um-kbd {
  display: inline-block;
  min-width: 16px;
  padding: 0 4px;
  text-align: center;
  font-family: inherit;
  font-size: 10px;
  line-height: 14px;
  border-radius: 3px;
  border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.4));
  border-bottom-width: 2px;
  background: var(--vscode-editor-background);
  color: var(--vscode-editor-foreground, inherit);
  box-shadow: 0 1px 0 rgba(0, 0, 0, 0.15);
}
.um-shelf-ops {
  display: none;
  flex-wrap: nowrap;
  gap: 2px;
  flex: none;
}
.um-shelf-item:hover .um-shelf-ops,
.um-shelf-item.active .um-shelf-ops {
  display: flex;
}
.um-shelf-ops .um-btn {
  padding: 1px 4px;
  font-size: 10px;
  height: 18px;
  line-height: 14px;
  border-radius: 2px;
}

.um-pinned-section {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dashed var(--vscode-panel-border, rgba(128, 128, 128, 0.3));
}
.um-pinned-header {
  margin-bottom: 4px;
}
.um-pinned-item {
  border-left: 2px solid var(--vscode-button-background, #3b82f6);
}
.um-shelf-pin-badge {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  background: var(--vscode-button-background, #3b82f6);
  color: var(--vscode-button-foreground, #fff);
}
.um-pinned-ops {
  display: flex;
  flex-wrap: nowrap;
}

/* ---------- 宽容器（BottomPanel / unimap.bottomShelf）响应式布局 ----------
   窄宽度：单行横向可滚动条带 + 悬停/激活显示操作按钮；
   宽底部面板：单行横向可滚动条带（严禁换行）、操作按钮常显、
   键盘流控制台横向铺开。以 webview 视口宽度 560px 为分界。 */
@media (min-width: 560px) {
  .um-view {
    padding: 6px 10px;
  }
  .um-kb-console {
    flex-direction: row;
    align-items: center;
    gap: 6px 14px;
  }
  .um-kb-head {
    flex: 0 1 auto;
  }
  .um-kb-body {
    flex: 1 1 auto;
  }
  .um-shelf-ops {
    display: flex;
    flex-wrap: nowrap;
    gap: 2px;
    flex: none;
    opacity: 1;
  }
}
/* 中等宽度解除操作按钮隐藏，保证触控/鼠标可用性 */
@media (min-width: 380px) and (max-width: 559px) {
  .um-shelf-ops {
    display: flex;
    flex-wrap: nowrap;
    gap: 2px;
    flex: none;
    opacity: 0.35;
    transition: opacity 0.1s ease;
  }
  .um-shelf-item:hover .um-shelf-ops,
  .um-shelf-item.active .um-shelf-ops {
    opacity: 1;
  }
}
`
const style = document.createElement('style')
style.textContent = css
document.head.appendChild(style)
