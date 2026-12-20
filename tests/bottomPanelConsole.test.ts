import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
    UNIMAP_SHELF_CONTRACT_VERSION,
    UNIMAP_SHELF_ACTIONS,
    makeShelfReferenceUri,
    parseShelfReferenceUri,
    isUnimapShelfAction,
    normalizeShelfState,
    normalizeKeyboardState,
    normalizeConsoleState,
    describeShelfScope,
} from '@uni/unidataset/shelf'

/**
 * Task 3 自证：BottomPanel（unimap.bottomShelf）缓存与按键控制台 +
 * Unikeys 键盘流实时推送 + 缓存引用通用数据契约（@uni/unidataset/shelf）。
 */

const readRepoFile = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), 'utf8')

describe('BottomPanel 容器与视图注册', () => {
    const pkg = JSON.parse(readRepoFile('../vscode-unimap/package.json'))

    it('viewsContainers.panel 注册 unimap-panel 容器（标题 + 图标）', () => {
        const panelContainers = pkg.contributes.viewsContainers.panel
        expect(Array.isArray(panelContainers)).toBe(true)
        const container = panelContainers.find((c: any) => c.id === 'unimap-panel')
        expect(container).toBeDefined()
        expect(container.title).toBe('UniMap 缓存与按键控制台')
        expect(container.icon).toBe('media/icon.svg')
    })

    it('unimap-panel 容器下注册 unimap.bottomShelf webview 视图', () => {
        const views = pkg.contributes.views['unimap-panel']
        expect(views).toBeDefined()
        const view = views.find((v: any) => v.id === 'unimap.bottomShelf')
        expect(view).toEqual({ id: 'unimap.bottomShelf', name: '缓存槽位与按键指引', type: 'webview' })
    })

    it('侧边栏 unimap.shelf 已彻底下线，移至底部面板', () => {
        const sidebarViews = pkg.contributes.views.unimap
        expect(sidebarViews.some((v: any) => v.id === 'unimap.shelf')).toBe(false)
    })

    it('extension.ts 以 shelf bundle 注册 unimap.bottomShelf Provider', () => {
        const ext = readRepoFile('../vscode-unimap/src/extension.ts')
        expect(ext).toContain(
            "vscode.window.registerWebviewViewProvider('unimap.bottomShelf', makeSidebarProvider(context, 'shelf'))",
        )
    })
})

describe('Unikeys 键盘流状态实时推送（App.vue -> 宿主 -> 底部面板）', () => {
    const app = readRepoFile('../src/App.vue')

    it('snapshotUiState 附带 keyboard 契约字段', () => {
        for (const field of [
            'keyboard: {',
            'mode: keyboardStatus.mode',
            'pendingKeys: [...keyboardStatus.pendingKeys]',
            'hints: keyboardStatus.hints.map',
            'rootText: keyboardStatus.treeSelection.rootText',
            'count: keyboardStatus.treeSelection.count',
            'message: keyboardStatus.message',
        ]) {
            expect(app).toContain(field)
        }
    })

    it('键盘流变化（模式 / 待决键 / 提示）实时触发 UI 状态推送', () => {
        expect(app).toContain('keyboardStatus.mode,')
        expect(app).toContain('keyboardStatus.pendingKeys.length,')
        expect(app).toContain('keyboardStatus.hints,')
        // 推送动作与缓存栏切槽同构：不经节流的实时通道
        const watchBlock = app.slice(
            app.indexOf('Unikeys 键盘流（模式 / 待决键 / 提示 / 树选择 / 回显）'),
            app.indexOf('Unikeys 键盘流（模式 / 待决键 / 提示 / 树选择 / 回显）') + 600,
        )
        expect(watchBlock).toContain('pushUiState(snapshotUiState())')
    })
})

describe('Shelf 视图升级（宽布局 + Unikeys 键盘流控制台 + 居中跟随与相对位置）', () => {
    const sidebar = readRepoFile('../src/sidebar/main.ts')

    it('UiState 接入 keyboard 契约字段并复用 @uni/unidataset/shelf', () => {
        expect(sidebar).toContain("from '@uni/unidataset/shelf'")
        expect(sidebar).toContain('keyboard?: UnimapKeyboardState')
        expect(sidebar).toContain('normalizeShelfState')
        expect(sidebar).toContain('normalizeKeyboardState')
    })

    it('渲染 Unikeys 键盘流控制台：模式徽标 / 待决键 which-key 提示 / 树选择徽标 / 相对位置指示', () => {
        expect(sidebar).toContain('renderKeyboardConsole')
        expect(sidebar).toContain('-- ${modeBadgeLabel(kb.mode)} --')
        expect(sidebar).toContain('观察模式 (OBSERVE)')
        expect(sidebar).toContain('布局模式 (LAYOUT)')
        expect(sidebar).toContain('编辑模式 (EDIT)')
        expect(sidebar).toContain('um-kb-pending-keys')
        expect(sidebar).toContain('hintTag(hint.key, hint.label)')
        expect(sidebar).toContain('树选择「${kb.treeSelection.rootText}」')
        expect(sidebar).toContain('${clampedActive + 1} / ${shelfTotal}')
    })

    it('单行横向可滚动条带布局：不换行、可见滚动条、滚轮横滚与居中跟随', () => {
        expect(sidebar).toContain('@media (min-width: 560px)')
        expect(sidebar).not.toContain('grid-template-columns')
        expect(sidebar).toContain('flex-direction: row;')
        expect(sidebar).toContain('flex-wrap: nowrap;')
        expect(sidebar).toContain('overflow-x: auto;')
        expect(sidebar).toContain('scrollbar-width: thin;')
        expect(sidebar).toContain('.um-shelf-list::-webkit-scrollbar')
        expect(sidebar).toContain('min-width: 190px;')
        expect(sidebar).toContain('max-width: 300px;')
        expect(sidebar).toContain('savedCurrentScrollLeft')
        expect(sidebar).toContain('savedPinnedScrollLeft')
        expect(sidebar).toContain('lastActiveTrackKey')
        expect(sidebar).toContain('computeCenteredScrollLeft')
        expect(sidebar).toContain('centerShelfItem')
        expect(sidebar).toContain('attachHorizontalWheelScroll')
        // 作用域徽标（树/节点）与活跃槽位提示；移除重复底部快捷键 footer
        expect(sidebar).toContain('um-shelf-scope')
        expect(sidebar).toContain('um-shelf-active')
        expect(sidebar).not.toContain('um-shelf-footer')
        expect(sidebar).not.toContain('快捷键：p 子级')
    })
})

describe('Shelf 相对位置指示与居中跟随行为单元测试', () => {
    interface FakeEl {
        tagName: string
        className: string
        textContent: string
        title: string
        children: FakeEl[]
        attributes: Record<string, string>
        listeners: Record<string, Array<(ev: any) => void>>
        scrollLeft: number
        clientWidth: number
        clientLeft: number
        scrollWidth: number
        offsetLeft: number
        offsetWidth: number
        scrollToCalls: Array<{ left: number; behavior: string }>
        rect?: { left: number; width: number }
        setAttribute(k: string, v: string): void
        getAttribute(k: string): string | null
        appendChild(child: FakeEl): FakeEl
        replaceChildren(...nodes: FakeEl[]): void
        addEventListener(type: string, cb: (ev: any) => void): void
        querySelector(sel: string): FakeEl | null
        getBoundingClientRect(): { left: number; width: number }
        scrollTo(opts: { left: number; behavior: string }): void
        closest(sel: string): FakeEl | null
    }

    function matchesSelector(el: FakeEl, sel: string): boolean {
        if (sel.startsWith('.um-shelf-list:not(.um-pinned-list)')) {
            const classes = el.className.split(/\s+/)
            if (!classes.includes('um-shelf-list') || classes.includes('um-pinned-list')) return false
            if (sel.includes('.um-shelf-item.active')) return false
            return true
        }
        const required = sel.split('.').filter(Boolean)
        const classes = el.className.split(/\s+/)
        return required.every(c => classes.includes(c))
    }

    function findFirst(root: FakeEl, sel: string): FakeEl | null {
        for (const child of root.children) {
            if (matchesSelector(child, sel)) return child
            const nested = findFirst(child, sel)
            if (nested) return nested
        }
        return null
    }

    function makeFakeEl(tagName: string): FakeEl {
        const el: FakeEl = {
            tagName,
            className: '',
            textContent: '',
            title: '',
            children: [],
            attributes: {},
            listeners: {},
            scrollLeft: 0,
            clientWidth: 0,
            clientLeft: 0,
            scrollWidth: 0,
            offsetLeft: 0,
            offsetWidth: 0,
            scrollToCalls: [],
            setAttribute(k: string, v: string) {
                el.attributes[k] = v
                if (k === 'class') el.className = v
            },
            getAttribute(k: string) {
                return el.attributes[k] ?? null
            },
            appendChild(child: FakeEl) {
                el.children.push(child)
                return child
            },
            replaceChildren(...nodes: FakeEl[]) {
                el.children = [...nodes]
            },
            addEventListener(type: string, cb: (ev: any) => void) {
                if (!el.listeners[type]) el.listeners[type] = []
                el.listeners[type].push(cb)
            },
            querySelector(sel: string) {
                return findFirst(el, sel)
            },
            getBoundingClientRect() {
                return el.rect ?? { left: 0, width: 0 }
            },
            scrollTo(opts: { left: number; behavior: string }) {
                el.scrollToCalls.push(opts)
                el.scrollLeft = opts.left
            },
            closest(sel: string) {
                return matchesSelector(el, sel) ? el : null
            },
        }
        return el
    }

    async function loadSidebarModule() {
        vi.resetModules()
        const rootEl = makeFakeEl('div')
        rootEl.setAttribute('data-view', 'shelf')
        const headEl = makeFakeEl('head')
        const windowListeners: Record<string, Array<(ev: any) => void>> = {}
        const rafQueue: Array<() => void> = []
        const posted: any[] = []

        vi.stubGlobal('acquireVsCodeApi', () => ({
            postMessage: (msg: unknown) => {
                posted.push(msg)
            },
        }))
        vi.stubGlobal('document', {
            body: { dataset: { view: 'shelf' } },
            head: headEl,
            getElementById: (id: string) => (id === 'sidebar-root' ? rootEl : null),
            createElement: (tag: string) => makeFakeEl(tag),
            createTextNode: (text: string) => {
                const node = makeFakeEl('#text')
                node.textContent = text
                return node
            },
        })
        vi.stubGlobal('window', {
            addEventListener: (type: string, cb: (ev: any) => void) => {
                if (!windowListeners[type]) windowListeners[type] = []
                windowListeners[type].push(cb)
            },
        })
        vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
            rafQueue.push(cb)
            return rafQueue.length
        })

        const mod = await import('../src/sidebar/main')
        return {
            mod,
            rootEl,
            posted,
            windowListeners,
            flushRaf: () => {
                while (rafQueue.length > 0) {
                    const cb = rafQueue.shift()!
                    cb()
                }
            },
            emitWindow: (type: string, ev: any = {}) => {
                for (const cb of windowListeners[type] ?? []) cb(ev)
            },
        }
    }

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    function visibleText(el: FakeEl): string {
        return [el.textContent, ...el.children.map(visibleText)].join('')
    }

    function findButton(el: FakeEl, label: string): FakeEl | undefined {
        if (el.tagName === 'button' && visibleText(el) === label) return el
        for (const child of el.children) {
            const found = findButton(child, label)
            if (found) return found
        }
    }

    it.each(['toolbar', 'shelf'])('%s 显示完整目标，失去导图上下文时撤下所有旧操作', async view => {
        const { emitWindow, rootEl, posted } = await loadSidebarModule()
        const data = {
            __onelookSidebarState: true, view, hostMode: 'map', active: '项目甲/demo.um', targetId: '123',
            state: { docName: 'Demo', shelf: { items: [{ id: '1', text: '分支', docName: 'Demo' }], activeIndex: 0 } },
        }
        emitWindow('message', { data })
        expect(visibleText(rootEl)).toContain('项目甲/demo.um')
        const label = view === 'toolbar' ? '删除' : '替'
        const original = findButton(rootEl, label)!
        original.listeners.click[0]({})
        expect(posted[posted.length - 1]).toMatchObject({ targetId: '123', action: view === 'toolbar' ? 'delete-node' : 'shelf-replace' })
        emitWindow('message', { data: { ...data, hostMode: 'none', active: null, targetId: null } })
        expect(findButton(rootEl, label)).toBeUndefined()
        expect(visibleText(rootEl)).not.toContain('demo.um')
        expect(visibleText(rootEl)).toContain('导图')
    })

    it('工具栏根据文本类型显示可用入口，并在切换到 Mermaid 预览后提供返回源码操作', async () => {
        const { emitWindow, rootEl, posted } = await loadSidebarModule()
        const data = { __onelookSidebarState: true, view: 'toolbar', hostMode: 'text', textFile: '流程.mmd', targetId: 'mmd' }
        emitWindow('message', { data })
        expect(findButton(rootEl, '进入导图模式')).toBeUndefined()
        findButton(rootEl, '打开 Mermaid 预览')!.listeners.click[0]({})
        expect(posted[posted.length - 1]).toMatchObject({ action: 'open-as-mermaid', targetId: 'mmd' })
        emitWindow('message', { data: { ...data, hostMode: 'mermaid', targetId: 'preview' } })
        findButton(rootEl, '纯文本显示')!.listeners.click[0]({})
        expect(posted[posted.length - 1]).toMatchObject({ action: 'open-as-text', targetId: 'preview' })
        emitWindow('message', { data: { ...data, textFile: '导图.um', targetId: 'um' } })
        findButton(rootEl, '进入导图模式')!.listeners.click[0]({})
        expect(posted[posted.length - 1]).toMatchObject({ action: 'open-as-map', targetId: 'um' })
    })

    it('切换导图时排队的旧按钮点击不能借用新目标', async () => {
        const { emitWindow, rootEl, posted } = await loadSidebarModule()
        const data = { __onelookSidebarState: true, view: 'toolbar', hostMode: 'map', active: 'A.um', targetId: 'A', state: {} }
        emitWindow('message', { data })
        const old = findButton(rootEl, '删除')!
        emitWindow('message', { data: { ...data, active: 'B.um', targetId: 'B' } })
        old.listeners.click[0]({})
        expect(posted.filter(m => m.action === 'delete-node')).toEqual([])
    })

    it('renderKeyboardConsole 严格显示相对位置 (${clampedActive + 1} / ${shelfTotal})，空缓存时完全省略', async () => {
        const { mod } = await loadSidebarModule()
        const kb = {
            mode: 'layout',
            pendingKeys: [],
            hints: [],
            treeSelection: null,
            message: '已加入缓存槽位：非常冗长的提示文本',
        }

        const consoleEl = mod.renderKeyboardConsole(kb, 10, 2) as unknown as FakeEl
        const msgEl = consoleEl.querySelector('.um-kb-message')
        expect(msgEl).not.toBeNull()
        expect(msgEl!.textContent).toBe('3 / 10')

        // 越界索引被安全钳位
        const clampedHigh = (mod.renderKeyboardConsole(kb, 10, 99) as unknown as FakeEl).querySelector('.um-kb-message')
        expect(clampedHigh!.textContent).toBe('10 / 10')
        const clampedLow = (mod.renderKeyboardConsole(kb, 10, -4) as unknown as FakeEl).querySelector('.um-kb-message')
        expect(clampedLow!.textContent).toBe('1 / 10')

        // shelfTotal === 0 时即使 kb.message 非空也完全省略 .um-kb-message
        const emptyConsole = mod.renderKeyboardConsole(kb, 0, 0) as unknown as FakeEl
        expect(emptyConsole.querySelector('.um-kb-message')).toBeNull()
    })

    it('computeCenteredScrollLeft 正确计算居中偏移并钳位到有效范围', async () => {
        const { mod } = await loadSidebarModule()
        // 居中计算：offsetLeft=600, width=200, container=500, scrollWidth=1500 => 600 - (500-200)/2 = 450
        expect(mod.computeCenteredScrollLeft(600, 200, 500, 1500)).toBe(450)
        // 左边界钳位
        expect(mod.computeCenteredScrollLeft(20, 200, 500, 1500)).toBe(0)
        // 右边界钳位：maxScroll = 1500 - 500 = 1000
        expect(mod.computeCenteredScrollLeft(1300, 200, 500, 1500)).toBe(1000)
        // 容器宽于总内容时返回 0
        expect(mod.computeCenteredScrollLeft(100, 200, 600, 500)).toBe(0)
    })

    it('centerShelfItem 支持 rect 坐标计算、offsetLeft 兜底以及无 scrollTo 降级赋值', async () => {
        const { mod } = await loadSidebarModule()

        // 1) 通过 getBoundingClientRect + scrollLeft 计算（不受 offsetParent 影响）
        const listWithRect = makeFakeEl('div')
        listWithRect.clientWidth = 400
        listWithRect.scrollWidth = 1200
        listWithRect.scrollLeft = 100
        listWithRect.rect = { left: 50, width: 400 }

        const itemWithRect = makeFakeEl('div')
        itemWithRect.rect = { left: 550, width: 200 } // content offset = 550 - 50 + 100 = 600

        mod.centerShelfItem(listWithRect as unknown as HTMLElement, itemWithRect as unknown as HTMLElement, true)
        // target = 600 - (400 - 200) / 2 = 500
        expect(listWithRect.scrollToCalls).toEqual([{ left: 500, behavior: 'smooth' }])

        // 2) 无布局 rect 时回退 offsetLeft / offsetWidth，且无 scrollTo 时直接写 scrollLeft
        const listFallback = makeFakeEl('div') as any
        listFallback.scrollTo = undefined
        listFallback.clientWidth = 400
        listFallback.scrollWidth = 1200
        const itemFallback = makeFakeEl('div')
        itemFallback.offsetLeft = 700
        itemFallback.offsetWidth = 200

        mod.centerShelfItem(listFallback as HTMLElement, itemFallback as unknown as HTMLElement, false)
        // target = 700 - (400 - 200) / 2 = 600
        expect(listFallback.scrollLeft).toBe(600)
    })

    it('状态消息驱动首帧瞬时居中、切换槽位平滑居中、同键保留手动滚动、resize 即时重居中', async () => {
        const { rootEl, emitWindow, flushRaf, windowListeners } = await loadSidebarModule()
        expect(windowListeners['resize']).toHaveLength(1)

        const makeItems = (count: number) =>
            Array.from({ length: count }, (_, idx) => ({
                id: `slot-${idx}`,
                text: `节点 ${idx + 1}`,
                docName: 'TestMap',
                scope: 'node',
            }))

        const pushState = (activeIndex: number, items = makeItems(8), pendingKeys: string[] = []) => {
            emitWindow('message', {
                data: {
                    __onelookSidebarState: true,
                    view: 'shelf',
                    state: {
                        shelf: { items, activeIndex },
                        keyboard: {
                            mode: 'layout',
                            pendingKeys,
                            hints: [],
                            treeSelection: null,
                            message: '不应显示的旧消息',
                        },
                    },
                },
            })
        }

        const hydrateLayout = (activeIdx: number) => {
            const list = rootEl.querySelector('.um-shelf-list:not(.um-pinned-list)')!
            list.clientWidth = 400
            list.scrollWidth = 1600
            list.children.forEach((child, i) => {
                child.offsetLeft = i * 200
                child.offsetWidth = 190
            })
            const activeEl = list.children[activeIdx]!
            expect(activeEl.className).toContain('active')
            return { list, activeEl }
        }

        // 1) 初次渲染：.um-kb-message 为 "3 / 8"，rAF 触发瞬时居中 (behavior: 'auto')，且不再渲染重复底部 .um-shelf-footer
        pushState(2)
        expect(rootEl.querySelector('.um-kb-message')!.textContent).toBe('3 / 8')
        expect(rootEl.querySelector('.um-shelf-footer')).toBeNull()
        const collectText = (el: FakeEl): string =>
            [el.textContent, ...el.children.map(collectText)].filter(Boolean).join(' ')
        expect(collectText(rootEl)).not.toContain('快捷键：p 子级')
        const first = hydrateLayout(2)
        flushRaf()
        // item 2: offsetLeft=400, width=190, container=400 => 400 - (400-190)/2 = 295
        expect(first.list.scrollToCalls).toEqual([{ left: 295, behavior: 'auto' }])

        // 2) 切换槽位 activeIndex=4：.um-kb-message 更新为 "5 / 8"，rAF 平滑居中 (behavior: 'smooth')
        pushState(4)
        expect(rootEl.querySelector('.um-kb-message')!.textContent).toBe('5 / 8')
        const second = hydrateLayout(4)
        flushRaf()
        // item 4: offsetLeft=800, width=190, container=400 => 800 - 105 = 695
        expect(second.list.scrollToCalls).toEqual([{ left: 695, behavior: 'smooth' }])

        // 3) 仅键盘 pendingKeys 变更（activeIndex 与 items 未变）：保留用户手动滚轮位置，不触发居中
        second.list.scrollLeft = 123
        second.list.scrollToCalls.length = 0
        pushState(4, makeItems(8), ['g'])
        const third = hydrateLayout(4)
        expect(third.list.scrollLeft).toBe(123)
        flushRaf()
        expect(third.list.scrollToCalls).toEqual([])

        // 4) 面板宽度变化触发 window resize：即时重居中 (behavior: 'auto')
        third.list.clientWidth = 300
        emitWindow('resize')
        // item 4: offsetLeft=800, width=190, container=300 => 800 - (300-190)/2 = 745
        expect(third.list.scrollToCalls).toEqual([{ left: 745, behavior: 'auto' }])

        // 5) 清空槽位后省略 .um-kb-message，再次加入时重新瞬时定位
        pushState(0, [])
        expect(rootEl.querySelector('.um-kb-message')).toBeNull()
        pushState(1, makeItems(4))
        expect(rootEl.querySelector('.um-kb-message')!.textContent).toBe('2 / 4')
        const fourth = hydrateLayout(1)
        flushRaf()
        // item 1: offsetLeft=200, width=190, container=400 => 200 - 105 = 95
        expect(fourth.list.scrollToCalls).toEqual([{ left: 95, behavior: 'auto' }])
    })
})

describe('缓存引用通用数据契约（@uni/unidataset/shelf，供 Unidit 复用）', () => {
    it('契约版本与动作集合稳定', () => {
        expect(UNIMAP_SHELF_CONTRACT_VERSION).toBeGreaterThanOrEqual(1)
        expect(UNIMAP_SHELF_ACTIONS).toContain('shelf-paste-child')
        expect(UNIMAP_SHELF_ACTIONS).toContain('shelf-paste-sibling')
        expect(UNIMAP_SHELF_ACTIONS).toContain('shelf-replace')
        expect(isUnimapShelfAction('shelf-select')).toBe(true)
        expect(isUnimapShelfAction('nope')).toBe(false)
    })

    it('槽位引用 URI 与 Unimap 内部引用同构（unimap://doc/<docId>?node=<nodeId>）', () => {
        const uri = makeShelfReferenceUri('思考录', 'node-42')
        expect(uri).toBe('unimap://doc/%E6%80%9D%E8%80%83%E5%BD%95?node=node-42')
        expect(parseShelfReferenceUri(uri)).toEqual({ documentId: '思考录', nodeId: 'node-42' })
        expect(parseShelfReferenceUri('onelook://doc/x?node=y')).toEqual({ documentId: 'x', nodeId: 'y' })
        expect(parseShelfReferenceUri('unimap://doc/ok')).toEqual({ documentId: 'ok' })
        expect(parseShelfReferenceUri('https://x.dev/doc/a')).toBeNull()
    })

    it('normalize 守卫约束跨进程投递的状态快照', () => {
        const shelfState = normalizeShelfState({
            items: [
                { id: 's1', text: '节点 A', docName: 'Map', scope: 'tree', nodeCount: 5 },
                { broken: true },
            ],
            activeIndex: 99,
        })
        expect(shelfState?.items).toHaveLength(1)
        expect(shelfState?.items[0]).toMatchObject({ id: 's1', scope: 'tree', nodeCount: 5 })
        expect(shelfState?.activeIndex).toBe(0)

        const kb = normalizeKeyboardState({
            mode: 'layout',
            pendingKeys: ['t'],
            hints: [{ key: 'p', label: '绑定子级' }],
            treeSelection: null,
            message: '',
        })
        expect(kb).toEqual({
            mode: 'layout',
            pendingKeys: ['t'],
            hints: [{ key: 'p', label: '绑定子级' }],
            treeSelection: null,
            message: '',
        })
        expect(normalizeKeyboardState({})).toBeNull()

        const consoleState = normalizeConsoleState({ shelf: { items: [], activeIndex: 0 }, junk: 1 })
        expect(consoleState.shelf).toEqual({ items: [], activeIndex: 0 })
        expect(consoleState.keyboard).toBeUndefined()
        expect(describeShelfScope('tree')).toBe('树')
        expect(describeShelfScope('node')).toBe('节点')
    })
})
