import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    hasPendingNodeTypeEdits, openNodeTypesEditorPanel, refreshNodeTypesEditorIfOpen, type NodeTypesEditorDeps,
} from '../src/nodeTypesEditor'
import type { UmtConfigFile } from '../src/volFs'

vi.mock('vscode', () => ({
    ViewColumn: { Active: -1 },
    window: { createWebviewPanel: vi.fn() },
}))
import * as vscode from 'vscode'

function state(name = '任务') {
    const config: UmtConfigFile = {
        kind: 'unimap.types', version: 1,
        types: [{ id: 'task', name, slots: [
            { role: 'due', label: '截止', targetType: 'event', valueType: 'date', multiplicity: '?' },
        ] }, { id: 'event', name: '事件', slots: [] }],
    }
    return { config, filePath: 'UniMap/node-types.umt' }
}

// VS Code and DOM events are the only doubles. Run the actual Webview script and
// the actual extension message handler together, including the save round trip.
async function openEditor(overrides: Partial<NodeTypesEditorDeps> = {}) {
    const deps = {
        loadConfig: async () => state(),
        saveConfig: async (config: UmtConfigFile) => ({ ...state(), config }),
        importFromUnidit: async () => {},
        extractToUnidit: async () => {},
        openSource: async () => {},
        ...overrides,
    }
    const listeners = new Map<string, (event: any) => void>()
    const emit = (key: string, event: any = {}) => listeners.get(key)?.(event)
    const events = (id: string) => ({
        addEventListener: (name: string, handler: (event: any) => void) => listeners.set(id + ':' + name, handler),
    })
    const elements: Record<string, any> = {}
    let receive: (msg: any) => Promise<void>
    const requests: any[] = []
    const panel = {
        reveal() {},
        onDidDispose: (handler: () => void) => { afterEachDispose = handler },
        webview: {
            html: '',
            onDidReceiveMessage: (handler: typeof receive) => { receive = handler },
            postMessage: async (data: any) => emit('window:message', { data: structuredClone(data) }),
        },
    }
    vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(panel as unknown as vscode.WebviewPanel)
    await openNodeTypesEditorPanel(deps)
    const html = panel.webview.html
    for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
        elements[id] = { ...events(id), dataset: {}, textContent: '', disabled: false, focus() {}, select() {} }
    }
    elements['nte-initial-state'].textContent = html.match(/<script id="nte-initial-state"[^>]*>(.*?)<\/script>/s)![1]
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
        document: { readyState: 'complete', getElementById: (id: string) => elements[id] },
        window: events('window'),
        acquireVsCodeApi: () => ({ postMessage: (msg: any) => {
            if (msg.type === 'dirty') void receive(structuredClone(msg))
            else requests.push(structuredClone(msg))
        } }),
    })
    return {
        deps, requests, html,
        main: elements['nte-main'],
        enterId: (value: string) => emit('nte-main:input', { target: { id: 'field-id', value, setAttribute() {} } }),
        click: (id: string) => { if (!elements[id]?.disabled) emit(id + ':click') },
        field: (id: string, value: string) => emit('nte-main:input', { target: { id, value } }),
        change: (key: string, value: string) => emit('nte-main:change', {
            target: { value, getAttribute: (attr: string) => attr === 'data-slot-index' ? '0' : key },
        }),
        status: elements['nte-status'],
        send: (data: object) => panel.webview.postMessage(data),
        button: (id: string) => elements[id],
        deliver: (msg = requests.at(-1)) => receive!(msg),
        shortcut: () => emit('window:keydown', { key: 's', metaKey: true, preventDefault() {} }),
    }
}
let afterEachDispose: () => void
afterEach(() => afterEachDispose?.())

describe('节点类型编辑与同步', () => {
    it('窗口重载检查涵盖编辑、保存中和上次提交后的新修改', async () => {
        const pending = Promise.withResolvers<ReturnType<typeof state>>()
        const editor = await openEditor({ saveConfig: () => pending.promise })
        expect(hasPendingNodeTypeEdits()).toBe(false)
        editor.field('field-name', '记录')
        expect(hasPendingNodeTypeEdits()).toBe(true)
        editor.shortcut()
        const saving = editor.deliver()
        expect(hasPendingNodeTypeEdits()).toBe(true)
        editor.change('valueType', 'integer')
        pending.resolve(state('记录'))
        await saving
        expect(hasPendingNodeTypeEdits()).toBe(true)
        editor.shortcut()
        await editor.deliver()
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('保存失败仍阻止重载，明确放弃草稿后解除', async () => {
        const editor = await openEditor({ saveConfig: async () => { throw new Error('离线') } })
        editor.field('field-desc', '草稿')
        editor.shortcut()
        await editor.deliver()
        expect(hasPendingNodeTypeEdits()).toBe(true)
        await refreshNodeTypesEditorIfOpen(async () => state('外部'))
        expect(hasPendingNodeTypeEdits()).toBe(true)
        editor.click('btn-discard-draft')
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('关闭后清理草稿状态，旧面板的迟到回执不影响新面板', async () => {
        const pending = Promise.withResolvers<ReturnType<typeof state>>()
        const first = await openEditor({ saveConfig: () => pending.promise })
        first.field('field-name', '旧面板')
        first.shortcut()
        const saving = first.deliver()
        expect(hasPendingNodeTypeEdits()).toBe(true)
        afterEachDispose()
        expect(hasPendingNodeTypeEdits()).toBe(false)
        const second = await openEditor()
        second.field('field-name', '新草稿')
        pending.resolve(state('旧面板'))
        await saving
        expect(hasPendingNodeTypeEdits()).toBe(true)
    })

    it('尚未写完时，即使视图报告已清理也不允许重载', async () => {
        const pending = Promise.withResolvers<ReturnType<typeof state>>()
        const editor = await openEditor({ saveConfig: () => pending.promise })
        editor.field('field-name', '新草稿')
        editor.shortcut()
        const saving = editor.deliver()
        await editor.deliver({ type: 'dirty', value: false })
        expect(hasPendingNodeTypeEdits()).toBe(true)
        pending.resolve(state('新草稿'))
        await saving
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('清除基本值限制仅移除 valueType，不改写目标类型或基数', async () => {
        const editor = await openEditor()
        editor.change('valueType', '')
        editor.click('btn-save')
        expect(editor.requests[0].config.types[0].slots[0]).toEqual({
            role: 'due', label: '截止', targetType: 'event', multiplicity: '?',
        })
    })

    it('选择显式空值后禁用提取和导入，保存后可提取新版本', async () => {
        const saveConfig = vi.fn(async (config: UmtConfigFile) => ({ ...state(), config }))
        const editor = await openEditor({ saveConfig })
        editor.change('valueType', 'null')
        expect(editor.button('btn-extract').disabled).toBe(true)
        expect(editor.button('btn-import').disabled).toBe(true)
        editor.click('btn-save')
        await editor.deliver()
        expect(saveConfig.mock.calls[0][0].types[0].slots[0]).toMatchObject({
            valueType: 'null', targetType: 'event', multiplicity: '?',
        })
        expect(editor.status.dataset.level).toBe('ok')
        expect(editor.button('btn-extract').disabled).toBe(false)
    })

    it('重复打开仅聚焦，保留之前未保存的描述', async () => {
        const editor = await openEditor()
        editor.field('field-desc', '保留草稿')
        await openNodeTypesEditorPanel(editor.deps)
        editor.shortcut()
        expect(editor.requests[0].config.types[0].description).toBe('保留草稿')
    })

    it('外部变更等待明确选择，保留后提交当前草稿', async () => {
        const editor = await openEditor()
        editor.field('field-name', '草稿')
        await refreshNodeTypesEditorIfOpen(async () => state('外部'))
        editor.shortcut()
        expect(editor.requests).toHaveLength(0)
        editor.click('btn-keep-draft')
        editor.shortcut()
        expect(editor.requests[0].config.types[0].name).toBe('草稿')
    })

    it('明确放弃草稿后采用新的配置', async () => {
        const editor = await openEditor()
        editor.field('field-name', '草稿')
        await refreshNodeTypesEditorIfOpen(async () => state('外部'))
        expect(editor.status.dataset.level).toBe('dirty')
        editor.click('btn-discard-draft')
        editor.field('field-desc', '新描述')
        editor.shortcut()
        expect(editor.requests[0].config.types[0].name).toBe('外部')
    })

    it('保存过程中快捷键不会重复写入，响应也不清掉后续编辑', async () => {
        const editor = await openEditor()
        editor.change('valueType', 'number')
        editor.shortcut()
        editor.field('field-name', '继续编辑')
        editor.shortcut()
        expect(editor.requests).toHaveLength(1)
        await editor.deliver()
        expect(editor.status.dataset.level).toBe('dirty')
        editor.shortcut()
        expect(editor.requests[1].config.types[0].name).toBe('继续编辑')
        await editor.deliver()
        expect(editor.status.dataset.level).toBe('ok')
    })

    it('保存失败保留草稿，原位重试只提交最新内容', async () => {
        const saveConfig = vi.fn(async (config: UmtConfigFile) => ({ ...state(), config }))
            .mockRejectedValueOnce(new Error('离线'))
        const editor = await openEditor({ saveConfig })
        editor.field('field-desc', '首次编辑')
        editor.shortcut()
        await editor.deliver()
        expect(editor.status.dataset.level).toBe('error')
        expect(editor.status.textContent).toContain('离线')
        expect(editor.button('btn-save-text')?.textContent).toContain('重试')
        expect(editor.button('btn-save').disabled).toBe(false)
        editor.change('valueType', 'integer')
        editor.click('btn-save')
        await editor.deliver()
        expect(saveConfig.mock.calls[1][0].types[0]).toMatchObject({
            description: '首次编辑', slots: [{ valueType: 'integer' }],
        })
        expect(editor.status.dataset.level).toBe('ok')
    })

    it('刷新失败不丢草稿，手动重载也要确认放弃草稿', async () => {
        const editor = await openEditor()
        editor.field('field-name', '草稿')
        await refreshNodeTypesEditorIfOpen(async () => { throw new Error('不可用') })
        expect(editor.status.dataset.level).toBe('error')
        editor.click('btn-refresh')
        expect(editor.requests[0]?.type).toBe('refresh')
        await editor.deliver()
        editor.click('btn-keep-draft')
        editor.shortcut()
        expect(editor.requests.at(-1).config.types[0].name).toBe('草稿')
    })

    it('忽略无关的保存回执', async () => {
        const editor = await openEditor()
        editor.field('field-name', '草稿')
        editor.shortcut()
        await editor.send({ type: 'save-result', requestId: -1, ok: true, ...state('旧版本') })
        expect(editor.button('btn-save').disabled).toBe(true)
        await editor.deliver()
        expect(editor.status.dataset.level).toBe('ok')
    })

    it('保存期间外部配置改变时不自动替换本次确认的版本', async () => {
        const editor = await openEditor()
        editor.field('field-name', '本地')
        editor.shortcut()
        await refreshNodeTypesEditorIfOpen(async () => state('外部版本'))
        await editor.deliver()
        expect(editor.button('nte-conflict').hidden).toBe(false)
        editor.click('btn-keep-draft')
        editor.field('field-desc', '继续')
        editor.shortcut()
        expect(editor.requests.at(-1).config.types[0].name).toBe('本地')
    })

    it('不能用缺少类型列表的保存消息把已有配置清空', async () => {
        const saveConfig = vi.fn(async (config: UmtConfigFile) => ({ ...state(), config }))
        const editor = await openEditor({ saveConfig })
        await editor.deliver({ type: 'save', requestId: 42, config: {} })
        expect(saveConfig).not.toHaveBeenCalled()
    })

    it('保存前发起的慢刷新不能覆盖保存后的新版本', async () => {
        const editor = await openEditor()
        const pending = Promise.withResolvers<ReturnType<typeof state>>()
        const refresh = refreshNodeTypesEditorIfOpen(() => pending.promise)
        editor.field('field-name', '已确认版本')
        editor.shortcut()
        await editor.deliver()
        pending.resolve(state('旧版本'))
        await refresh
        editor.field('field-desc', '继续')
        editor.shortcut()
        expect(editor.requests[1].config.types[0].name).toBe('已确认版本')
    })
})

function draftStore() {
    let value: unknown
    const storage = {
        read: vi.fn(() => structuredClone(value)),
        write: vi.fn((next: unknown) => { value = structuredClone(next) }),
        clear: vi.fn(() => { value = undefined }),
    }
    const draftFor = vi.fn(async (_path: string) => storage)
    return { storage, draftFor }
}

describe('关闭后恢复节点类型草稿', () => {
    it('每次编辑都覆盖本机副本，重新打开只还原到编辑器，明确保存后清理', async () => {
        const { draftFor, storage } = draftStore()
        const first = await openEditor({ draftFor })
        expect(draftFor).toHaveBeenCalledWith(state().filePath)
        first.field('field-name', '初稿')
        first.field('field-name', '第二版')
        first.change('valueType', 'integer')
        expect(storage.write).toHaveBeenCalledTimes(3)
        afterEachDispose()
        const saveConfig = vi.fn(async (config: UmtConfigFile) => ({ ...state(), config }))
        const second = await openEditor({ draftFor, saveConfig })
        expect(hasPendingNodeTypeEdits()).toBe(true)
        expect(second.status.textContent).toContain('已恢复本地草稿')
        expect(second.main.innerHTML).toContain('value="第二版"')
        expect(saveConfig).not.toHaveBeenCalled()
        expect(storage.clear).not.toHaveBeenCalled()
        second.shortcut()
        expect(second.requests[0].config.types[0].slots[0].valueType).toBe('integer')
        await second.deliver()
        expect(storage.clear).toHaveBeenCalledTimes(1)
        expect(storage.read()).toBeUndefined()
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('外部更新后重开保留草稿并要求确认，可明确放弃', async () => {
        const { draftFor, storage } = draftStore()
        const first = await openEditor({ draftFor })
        first.field('field-name', '我的草稿')
        afterEachDispose()
        const second = await openEditor({ draftFor, loadConfig: async () => state('文件版本') })
        expect(second.button('nte-conflict').hidden).toBe(false)
        expect(second.main.innerHTML).toContain('value="我的草稿"')
        second.shortcut()
        expect(second.requests).toHaveLength(0)
        expect(storage.clear).not.toHaveBeenCalled()
        second.click('btn-discard-draft')
        expect(second.main.innerHTML).toContain('value="文件版本"')
        expect(storage.clear).toHaveBeenCalledTimes(1)
        expect(hasPendingNodeTypeEdits()).toBe(false)
    })

    it('暂时未填的角色和重复 ID 可恢复，原始输入不会作为 HTML 执行', async () => {
        const { draftFor, storage } = draftStore()
        const first = await openEditor({ draftFor })
        first.click('btn-new-type')
        first.field('field-name', '</script><img src=x onerror=alert(1)>')
        first.change('valueType', 'text')
        first.change('role', '')
        first.enterId('task')
        afterEachDispose()
        const second = await openEditor({ draftFor })
        expect(second.html).not.toContain('</script><img')
        expect(second.main.innerHTML).toContain('&lt;/script&gt;&lt;img')
        expect(second.main.innerHTML).toContain('value="task" aria-invalid="true"')
        expect(second.main.innerHTML).toContain('data-slot-field="role" data-slot-index="0" value=""')
        second.shortcut()
        expect(second.requests).toHaveLength(0)
        second.enterId('new-task')
        second.shortcut()
        await second.deliver()
        expect(second.status.dataset.level).toBe('error')
        expect(storage.clear).not.toHaveBeenCalled()
    })

    it('丢失回执、保存失败或保存期间追加的输入不能删除新草稿', async () => {
        const { draftFor, storage } = draftStore()
        const pending = Promise.withResolvers<ReturnType<typeof state>>()
        const first = await openEditor({ draftFor, saveConfig: () => pending.promise })
        first.field('field-name', '提交中')
        first.shortcut()
        const task = first.deliver()
        first.field('field-name', '追加')
        pending.resolve(state('提交中'))
        await task
        expect(storage.clear).not.toHaveBeenCalled()
        afterEachDispose()
        const second = await openEditor({ draftFor, loadConfig: async () => state('提交中'),
            saveConfig: async () => { throw new Error('离线') } })
        expect(second.main.innerHTML).toContain('value="追加"')
        expect(second.button('nte-conflict').hidden).toBe(true)
        second.shortcut()
        await second.deliver()
        expect(second.status.dataset.level).toBe('error')
        expect(storage.clear).not.toHaveBeenCalled()
        await second.deliver({type: 'dirty', value: false})
        expect(storage.clear).not.toHaveBeenCalled()
        expect(hasPendingNodeTypeEdits()).toBe(true)
    })

    it('恢复副本损坏时提示且不覆盖，原件仍可编辑', async () => {
        const { draftFor, storage } = draftStore()
        storage.read.mockReturnValueOnce({config: {types:[null]}})
        const editor = await openEditor({ draftFor })
        expect(editor.main.innerHTML).toContain('value="任务"')
        expect(editor.button('nte-draft-warning').textContent).toContain('读取')
        editor.field('field-name','已修改')
        expect(storage.write).not.toHaveBeenCalled()
    })

    it('本机副本写入失败和清理失败分别提示，不掩盖原件已保存的结果', async () => {
        const { draftFor, storage } = draftStore()
        storage.write.mockImplementationOnce(() => { throw new Error('只读') })
        const editor = await openEditor({ draftFor })
        editor.field('field-name', '编辑')
        expect(editor.button('nte-draft-warning').textContent).toContain('写入')
        expect(hasPendingNodeTypeEdits()).toBe(true)
        editor.field('field-name', '重试')
        expect(editor.button('nte-draft-warning').hidden).toBe(true)
        storage.clear.mockImplementationOnce(() => { throw new Error('只读') })
        editor.shortcut()
        await editor.deliver()
        expect(editor.button('nte-draft-warning').textContent).toContain('清理')
        expect(editor.status.dataset.level).toBe('ok')
    })
})
