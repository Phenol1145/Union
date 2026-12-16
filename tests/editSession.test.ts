import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
    editSession,
    beginSession,
    commitSession,
    cancelSession,
    endSession,
    resetEditSessionForTest,
    isImeComposing,
    isDomTextInput,
    resolveNodeEditorKeyAction,
    isExternalActionAllowedDuringTextEdit,
    type ActiveEditSessionKind,
} from '@/services/editSession'
import { _resetVsCodeStateForTest } from '@/services/vscodeVol'

const readRepoFile = (rel: string): string =>
    fs.readFileSync(path.resolve(__dirname, rel), 'utf8')

describe('EditSession 唯一前端编辑会话状态机', () => {
    beforeEach(() => {
        resetEditSessionForTest()
        _resetVsCodeStateForTest()
        delete (globalThis as any).__onelookVsCodeApi
        delete (globalThis as any).acquireVsCodeApi
    })

    afterEach(() => {
        resetEditSessionForTest()
        _resetVsCodeStateForTest()
        delete (globalThis as any).__onelookVsCodeApi
        delete (globalThis as any).acquireVsCodeApi
        vi.restoreAllMocks()
    })

    describe('1. 单会话互斥与安全切换', () => {
        it('开启新会话前自动 commit 上一个文本会话，不丢失未保存修改', () => {
            const committed: string[] = []
            let draftA = '节点 A 草稿'

            beginSession(
                { kind: 'node-text', targetId: 'node-a', source: 'NodeEditor' },
                {
                    commit: () => {
                        committed.push(`saved:${draftA}`)
                    },
                },
            )
            expect(editSession.kind).toBe('node-text')
            expect(editSession.targetId).toBe('node-a')

            draftA = '节点 A 已修改'

            // 直接切换至表格单元格编辑 → 必须先自动提交节点 A
            beginSession(
                { kind: 'table-cell', targetId: 'table-1:0:1', source: 'MindMapCanvas' },
                {
                    commit: () => {
                        committed.push('saved:cell')
                    },
                },
            )

            expect(committed).toEqual(['saved:节点 A 已修改'])
            expect(editSession.kind).toBe('table-cell')
            expect(editSession.targetId).toBe('table-1:0:1')

            // 手动提交当前会话
            expect(commitSession()).toBe(true)
            expect(committed).toEqual(['saved:节点 A 已修改', 'saved:cell'])
            expect(editSession.kind).toBe('none')
            expect(editSession.isAnyEditing).toBe(false)
        })

        it('开启新会话前若前一个会话是 modal，自动调用 cancel() 关闭旧模态', () => {
            const events: string[] = []

            beginSession(
                { kind: 'modal', targetId: 'context-menu' },
                {
                    commit: () => events.push('modal-commit'),
                    cancel: () => events.push('modal-cancel'),
                },
            )
            expect(editSession.isModalOpen).toBe(true)

            beginSession({ kind: 'node-code', targetId: 'code-1' })

            expect(events).toEqual(['modal-cancel'])
            expect(editSession.kind).toBe('node-code')
            expect(editSession.isModalOpen).toBe(false)
            expect(editSession.isTextEditing).toBe(true)
        })

        it('同一 (kind, targetId) 重复 beginSession 不误触发 commit，仅刷新回调', () => {
            const firstCommit = vi.fn()
            const secondCommit = vi.fn()

            const t1 = beginSession({ kind: 'property-form', targetId: 'n1:text' }, { commit: firstCommit })
            const t2 = beginSession({ kind: 'property-form', targetId: 'n1:text' }, { commit: secondCommit })

            expect(t2).toBe(t1)
            expect(firstCommit).not.toHaveBeenCalled()

            commitSession()
            expect(firstCommit).not.toHaveBeenCalled()
            expect(secondCommit).toHaveBeenCalledTimes(1)
        })

        it('endSession 校验 expectedKind 与 expectedToken，防止晚到的 blur 误关新会话', () => {
            const tokenA = beginSession({ kind: 'node-text', targetId: 'node-a' })
            const tokenB = beginSession({ kind: 'table-cell', targetId: 't1:0:0' })

            // 旧编辑器延迟 blur 尝试结束 node-text 或旧 token → 必须忽略
            expect(endSession('node-text', tokenA)).toBe(false)
            expect(endSession('table-cell', tokenA)).toBe(false)
            expect(editSession.kind).toBe('table-cell')
            expect(editSession.token).toBe(tokenB)

            // 精确匹配才释放
            expect(endSession('table-cell', tokenB)).toBe(true)
            expect(editSession.kind).toBe('none')
        })

        it('graph-canvas 切换至同节点 graph-label 时，commit 钩子可识别 next 并平滑接力', () => {
            let graphEditing = true
            beginSession(
                { kind: 'graph-canvas', targetId: 'g1' },
                {
                    commit: (next) => {
                        if (next?.kind === 'graph-label' && next.targetId?.startsWith('g1:')) return
                        graphEditing = false
                    },
                },
            )

            beginSession({ kind: 'graph-label', targetId: 'g1:particle-7' })
            expect(graphEditing).toBe(true)
            expect(editSession.kind).toBe('graph-label')
            expect(editSession.isTextEditing).toBe(true)

            cancelSession('graph-label')
            expect(editSession.kind).toBe('none')
        })
    })

    describe('2. 派生状态与 VSCode 宿主同步协议', () => {
        const TEXT_KINDS: ActiveEditSessionKind[] = [
            'node-text',
            'node-code',
            'code-lang',
            'table-cell',
            'graph-label',
            'graph-yaml',
            'outline-node',
            'property-form',
            'diagram-source',
            'flow-node',
        ]

        it('全部 10 类文本编辑会话均派生 isTextEditing=true 且阻塞画布快捷键', () => {
            for (const kind of TEXT_KINDS) {
                beginSession({ kind, targetId: `target-${kind}` })
                expect(editSession.isTextEditing).toBe(true)
                expect(editSession.isModalOpen).toBe(false)
                expect(editSession.isAnyEditing).toBe(true)
                expect(editSession.isBlockingCanvasShortcuts).toBe(true)
                endSession(kind)
            }
            expect(editSession.isTextEditing).toBe(false)
            expect(editSession.isBlockingCanvasShortcuts).toBe(false)
        })

        it('graph-canvas 与 modal 派生状态准确区分', () => {
            beginSession({ kind: 'graph-canvas', targetId: 'g-node' })
            expect(editSession.isTextEditing).toBe(false)
            expect(editSession.isModalOpen).toBe(false)
            expect(editSession.isAnyEditing).toBe(true)
            expect(editSession.isBlockingCanvasShortcuts).toBe(true)

            beginSession({ kind: 'modal', targetId: 'search-dialog' })
            expect(editSession.isTextEditing).toBe(false)
            expect(editSession.isModalOpen).toBe(true)
            expect(editSession.isAnyEditing).toBe(true)
            expect(editSession.isBlockingCanvasShortcuts).toBe(true)

            cancelSession('modal')
            expect(editSession.kind).toBe('none')
            expect(editSession.isBlockingCanvasShortcuts).toBe(false)
        })

        it('VSCode Webview 下 isTextEditing || isModalOpen 变化时发送 edit-session-changed，同活切换不闪烁', () => {
            const postMessage = vi.fn()
            ;(globalThis as any).__onelookVsCodeApi = { postMessage }

            // 1. none -> node-text (false -> true)
            beginSession({ kind: 'node-text', targetId: 'n1' })
            expect(postMessage).toHaveBeenCalledTimes(1)
            expect(postMessage).toHaveBeenLastCalledWith({
                type: 'edit-session-changed',
                active: true,
                kind: 'node-text',
            })

            // 2. node-text -> table-cell (保持 active=true，即使旧 commit 调用 endSession 也不产生 active=false 闪烁)
            beginSession(
                { kind: 'table-cell', targetId: 't1:0:0' },
                { commit: () => { endSession('table-cell') } },
            )
            expect(postMessage).toHaveBeenCalledTimes(1)

            // 3. table-cell -> graph-canvas (true -> false)
            beginSession({ kind: 'graph-canvas', targetId: 'g1' })
            expect(postMessage).toHaveBeenCalledTimes(2)
            expect(postMessage).toHaveBeenLastCalledWith({
                type: 'edit-session-changed',
                active: false,
                kind: 'graph-canvas',
            })

            // 4. graph-canvas -> modal (false -> true)
            beginSession({ kind: 'modal', targetId: 'palette' })
            expect(postMessage).toHaveBeenCalledTimes(3)
            expect(postMessage).toHaveBeenLastCalledWith({
                type: 'edit-session-changed',
                active: true,
                kind: 'modal',
            })

            // 5. modal -> none (true -> false)
            endSession('modal')
            expect(postMessage).toHaveBeenCalledTimes(4)
            expect(postMessage).toHaveBeenLastCalledWith({
                type: 'edit-session-changed',
                active: false,
                kind: 'none',
            })
        })

        it('非 VSCode 浏览器/测试环境下同步通知安全空操作不抛错', () => {
            expect(() => {
                beginSession('node-text')
                commitSession()
                beginSession('modal')
                cancelSession()
            }).not.toThrow()
        })
    })

    describe('3. isImeComposing 与 isDomTextInput（含 SVG foreignObject 嵌套）', () => {
        it('isImeComposing 正确识别 isComposing=true 与 keyCode=229', () => {
            expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true)
            expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true)
            expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false)
            expect(isImeComposing({ isComposing: false, keyCode: 27 })).toBe(false)
            expect(isImeComposing(null)).toBe(false)
            expect(isImeComposing(undefined)).toBe(false)
        })

        it('isDomTextInput 严格识别 INPUT / TEXTAREA / SELECT / contenteditable，不因嵌套在 <svg><foreignObject> 而豁免', () => {
            const svg = { tagName: 'svg', parentElement: null }
            const foreignObject = { tagName: 'foreignObject', parentElement: svg }
            const wrapperDiv = { tagName: 'DIV', parentElement: foreignObject }
            const nestedTextarea = { tagName: 'TEXTAREA', parentElement: wrapperDiv }
            const nestedInput = { tagName: 'input', parentElement: wrapperDiv }
            const nestedSelect = { tagName: 'SELECT', parentElement: wrapperDiv }

            // 关键回归：SVG <foreignObject> 内部的 textarea / input / select 必须判定为文本输入！
            expect(isDomTextInput(nestedTextarea as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(nestedInput as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(nestedSelect as unknown as EventTarget)).toBe(true)

            // contenteditable 及子节点（含 TextNode）
            const ceDiv = {
                tagName: 'DIV',
                isContentEditable: true,
                getAttribute: (k: string) => (k === 'contenteditable' ? 'true' : null),
                parentElement: foreignObject,
            }
            const ceChildSpan = { tagName: 'SPAN', isContentEditable: false, parentElement: ceDiv }
            const ceTextNode = { nodeType: 3, parentElement: ceChildSpan }
            const cePlaintextOnly = {
                tagName: 'DIV',
                getAttribute: (k: string) => (k === 'contenteditable' ? 'plaintext-only' : null),
                parentElement: null,
            }
            const ceFalse = {
                tagName: 'DIV',
                isContentEditable: false,
                getAttribute: (k: string) => (k === 'contenteditable' ? 'false' : null),
                parentElement: null,
            }

            expect(isDomTextInput(ceDiv as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(ceChildSpan as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(ceTextNode as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(cePlaintextOnly as unknown as EventTarget)).toBe(true)
            expect(isDomTextInput(ceFalse as unknown as EventTarget)).toBe(false)

            // 非输入元素
            expect(isDomTextInput(svg as unknown as EventTarget)).toBe(false)
            expect(isDomTextInput(wrapperDiv as unknown as EventTarget)).toBe(false)
            expect(isDomTextInput({ tagName: 'BUTTON', parentElement: null } as unknown as EventTarget)).toBe(false)
            expect(isDomTextInput(null)).toBe(false)
        })
    })

    describe('4. NodeEditor 按键契约（node-text vs node-code）', () => {
        it('node-text：Enter 提交、Shift+Enter 换行、Cmd/Ctrl+Enter 提交、Esc 取消', () => {
            expect(resolveNodeEditorKeyAction('text', { key: 'Enter' })).toBe('submit')
            expect(resolveNodeEditorKeyAction('text', { key: 'Enter', shiftKey: true })).toBe('newline')
            expect(resolveNodeEditorKeyAction('text', { key: 'Enter', ctrlKey: true })).toBe('submit')
            expect(resolveNodeEditorKeyAction('text', { key: 'Enter', metaKey: true })).toBe('submit')
            expect(resolveNodeEditorKeyAction('text', { key: 'Escape' })).toBe('cancel')
        })

        it('node-code：Enter 换行、Cmd/Ctrl+Enter 与 Shift+Enter 均可提交保存、Esc 取消', () => {
            expect(resolveNodeEditorKeyAction('code', { key: 'Enter' })).toBe('newline')
            expect(resolveNodeEditorKeyAction('code', { key: 'Enter', shiftKey: true })).toBe('submit')
            expect(resolveNodeEditorKeyAction('code', { key: 'Enter', ctrlKey: true })).toBe('submit')
            expect(resolveNodeEditorKeyAction('code', { key: 'Enter', metaKey: true })).toBe('submit')
            expect(resolveNodeEditorKeyAction('code', { key: 'Escape' })).toBe('cancel')
        })

        it('支持 macOS metaKey 与 Ctrl 的格式/保存/缩进快捷键，并在 IME 组合态全部忽略', () => {
            expect(resolveNodeEditorKeyAction('text', { key: 'b', ctrlKey: true })).toBe('format-bold')
            expect(resolveNodeEditorKeyAction('text', { key: 'B', metaKey: true })).toBe('format-bold')
            expect(resolveNodeEditorKeyAction('text', { key: 'i', ctrlKey: true })).toBe('format-italic')
            expect(resolveNodeEditorKeyAction('text', { key: 'i', metaKey: true })).toBe('format-italic')
            expect(resolveNodeEditorKeyAction('code', { key: 's', metaKey: true })).toBe('save-doc')
            expect(resolveNodeEditorKeyAction('text', { key: 's', ctrlKey: true })).toBe('save-doc')
            expect(resolveNodeEditorKeyAction('code', { key: 'Tab' })).toBe('indent')
            expect(resolveNodeEditorKeyAction('code', { key: 'Tab', shiftKey: true })).toBe('outdent')

            // IME 组合态一律忽略
            expect(resolveNodeEditorKeyAction('text', { key: 'Enter', isComposing: true })).toBe('ignore-ime')
            expect(resolveNodeEditorKeyAction('code', { key: 'Enter', metaKey: true, keyCode: 229 })).toBe('ignore-ime')
            expect(resolveNodeEditorKeyAction('text', { key: 'Escape', isComposing: true })).toBe('ignore-ime')
        })
    })

    describe('5. 文本编辑态外部命令白名单与关键回归守卫', () => {
        it('文本编辑态仅放行 save / flush-save / format-* 等安全命令，拒绝树结构变更命令', () => {
            expect(isExternalActionAllowedDuringTextEdit('save')).toBe(true)
            expect(isExternalActionAllowedDuringTextEdit('flush-save')).toBe(true)
            expect(isExternalActionAllowedDuringTextEdit('format-bold')).toBe(true)
            expect(isExternalActionAllowedDuringTextEdit('format-italic')).toBe(true)
            expect(isExternalActionAllowedDuringTextEdit('format-math')).toBe(true)

            expect(isExternalActionAllowedDuringTextEdit('split-node')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('split-node-to-folder')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('layout:split-node-to-folder')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('paste-bind')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('shelf-paste-child')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('layout:delete')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('delete-node')).toBe(false)
            expect(isExternalActionAllowedDuringTextEdit('layout:add-child')).toBe(false)
        })

        it('回归守卫：各关键前端入口均已完成治本接线', () => {
            const canvas = readRepoFile('../src/components/editor/MindMapCanvas.vue')
            expect(canvas).not.toContain('if (!inCanvas &&')
            expect(canvas).toContain('editSession.isBlockingCanvasShortcuts')
            expect(canvas).toContain('openNodeEditOrPicker')
            expect(canvas).toContain('editSession.isTextEditing')

            const gvNode = readRepoFile('../src/components/editor/GraphViewNode.vue')
            expect(gvNode).not.toContain("window.addEventListener('keydown', onGlobalKeydown, true)")
            expect(gvNode).toContain("'graph-label'")

            const palette = readRepoFile('../src/components/editor/CommandPalette.vue')
            expect(palette).not.toContain("event.key === 'k'")

            const diagram = readRepoFile('../src/components/diagram/MermaidDiagramCanvas.vue')
            expect(diagram).toContain('compositionstart')
            expect(diagram).toContain('compositionend')
            expect(diagram).toContain("'diagram-source'")

            const app = readRepoFile('../src/App.vue')
            const sidebar = readRepoFile('../src/sidebar/main.ts')
            const expectedHint = 'Enter 提交 · Shift+Enter 换行 · ⌘/Ctrl+Enter / Shift+Enter 代码块保存 · ⌘/Ctrl+S 保存 · Esc 取消'
            expect(app).toContain(expectedHint)
            expect(sidebar).toContain(expectedHint)
        })
    })
})
