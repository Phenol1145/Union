/// <reference lib="dom" />
import { createSharedEditor, type EditorCompile, type EditorSlot, type EntityView, type HostMessage } from './sharedTypeEditorState'
import { createTypeRecompilePlan } from './typeRecompilePlan'

type Editor = ReturnType<typeof createSharedEditor>
type Post = Parameters<typeof createSharedEditor>[0]

// Runs inside the webview only. All workspace content goes through textContent or value.
function mount(editor: Editor, post: Post, planCompile: typeof createTypeRecompilePlan) {
    const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
    const el = <T extends keyof HTMLElementTagNameMap>(tag: T, text = '', className = '') => {
        const node = document.createElement(tag)
        node.className = className
        node.textContent = text
        return node
    }
    function button(id: string, text: string, click: () => void) {
        const b = el('button', text)
        b.id = id
        b.addEventListener('click', click)
        return b
    }
    function field(text: string, child: HTMLElement) {
        const label = el('label')
        label.append(el('span', text), child)
        return label
    }
    function input(name: string, value: string | undefined, change: (value: string) => void) {
        const node = el('input')
        node.name = name
        node.value = value ?? ''
        node.addEventListener('input', () => {
            change(node.value)
            feedback()
        })
        return node
    }
    function select(name: string, choices: [string, string][], selected: string, change: (value: string) => void) {
        const node = el('select')
        node.name = name
        if (!choices.some(([id]) => id === selected)) choices.push([selected, selected + ' · 当前配置'])
        for (const [id, label] of choices) node.add(new Option(label, id, false, id === selected))
        node.addEventListener('change', () => change(node.value))
        return node
    }
    const save = byId<HTMLButtonElement>('save')
    const search = byId<HTMLInputElement>('search')
    const form = byId<HTMLFieldSetElement>('form')
    const dialog = byId<HTMLDialogElement>('template')
    const finder = byId<HTMLDialogElement>('find')
    const recompile = byId<HTMLButtonElement>('recompile')
    const compileDialog = byId<HTMLDialogElement>('compile-dialog')
    const confirmCompile = byId<HTMLButtonElement>('confirm-compile')
    const key = (component: { id: string, version: string }) => component.id + '@' + component.version

    function sidebar() {
        const list = byId('list')
        const query = search.value.trim().toLowerCase()
        list.replaceChildren()
        for (const doc of editor.documents.values()) {
            const { typeId, entry } = doc
            if (![typeId, entry.name, entry.description, ...entry.slots.map(s => s.label)]
                .some(text => text?.toLowerCase().includes(query))) continue
            const item = button('', entry.name || '未命名', () => { editor.select(typeId); render() })
            item.dataset.typeId = typeId
            item.setAttribute('aria-current', String(doc === editor.active))
            const state = doc.recovery ? '待恢复' : doc.pending !== undefined ? '待修复'
                : doc.conflict ? '有冲突' : doc.dirty ? '未保存' : ''
            item.append(el('small', [typeId, state].filter(Boolean).join(' · ')))
            list.append(item)
        }
        if (!list.childElementCount) list.append(el('p', query ? '未找到匹配类型。' : '目录为空。'))
    }

    function feedback() {
        sidebar()
        const doc = editor.active
        const status = byId('status')
        byId('compile-result').textContent = doc?.compileMessage ?? ''
        if (!doc) {
            save.disabled = recompile.disabled = true
            status.textContent = editor.notice || '请选择类型或新建类型。'
            return
        }
        const errors = editor.errors()
        save.disabled = !editor.canSave(errors.invalid)
        recompile.disabled = !editor.canRecompile(errors.invalid)
        const invalidFields = errors.slots.filter(Boolean).length + Number(!!errors.name) + Number(!!errors.component) + Number(!!errors.views)
        const count = invalidFields + Number(!!errors.template)
        byId('name-error').textContent = errors.name
        byId('component-error').textContent = errors.component
        byId('views-error').textContent = errors.views
        byId('template-error').textContent = errors.template
        byId<HTMLButtonElement>('extract').disabled = !!invalidFields
        errors.slots.forEach((error, i) => { byId('error-' + i).textContent = error })
        const pending = doc.pending !== undefined
        const message = doc.recovery ? '发现本机草稿，请选择是否恢复。'
            : doc.conflict ? doc.conflict.message
            : pending ? '语义已保存，文件待修复'
            : doc.error || (count ? '请检查 ' + count + ' 处问题'
            : doc.compiling ? '正在重编译…'
            : doc.saving !== undefined ? '正在保存…'
            : doc.dirty ? '有未保存的更改' : '已保存')
        status.textContent = message
        status.className = doc.conflict || doc.error || count ? 'error' : pending ? 'warning' : ''
    }

    function banner() {
        const doc = editor.active
        const box = byId('banner')
        box.replaceChildren()
        if (!doc) return
        function inspect(title: string, data: unknown) {
            const details = el('details')
            details.append(el('summary', title), el('pre', JSON.stringify(data, null, 2)))
            box.append(details)
        }
        if (doc.recovery || doc.conflict) {
            if (doc.recovery) {
                inspect('预览本机草稿 · ' + doc.recovery.name, doc.recovery)
                box.append(button('recover', '恢复草稿', () => { editor.recover(); render() }))
            } else {
                box.append(el('p', '有并发修改，本机内容已保留。请核对两个版本。'))
                inspect('本机草稿', doc.entry)
                if (doc.conflict?.remote) inspect('工作区版本', doc.conflict.remote)
            }
            box.append(button('discard', '放弃本机草稿', () => { editor.discard(); render() }))
        } else if (doc.pending !== undefined) {
            box.append(el('p', doc.error || '可以继续编辑。修复文件后即可提交新修改。'))
            const retry = button('retry', doc.retrying ? '正在修复…' : '重试文件写入', () => { editor.retry(); banner() })
            retry.disabled = !!doc.retrying
            box.append(retry)
        }
    }

    function components() {
        const current = editor.active!.entry.component
        const options = editor.matchingComponents()
        const choices: [string, string][] = [['', '跟随默认设置']]
        for (const c of options) choices.push([key(c), c.label + ' · v' + c.version])
        const picker = select('component', choices, current ? key(current) : '', value => {
            const match = options.find(c => key(c) === value)
            editor.edit({ component: match ? { id: match.id, version: match.version } : null })
            components()
            feedback()
            byId('component').focus()
        })
        picker.id = 'component'
        const match = options.find(c => key(c) === picker.value)
        const reason = match?.reason ?? (current ? '保留当前组件配置。' :
            options.map(c => c.label + ' · ' + c.reason).join('　') || '暂无匹配组件。')
        byId('components').replaceChildren(field('显示组件', picker), el('small', reason))
    }

    function views() {
        const { entityViews = [], slots } = editor.active!.entry
        const list = byId('views')
        const add = byId<HTMLButtonElement>('add-view')
        add.disabled = !Array.isArray(entityViews) || entityViews.length >= 16
        if (!Array.isArray(entityViews)) {
            list.replaceChildren(button('', '清除无效配置', () => {
                editor.edit({ entityViews: [] })
                views()
                feedback()
            }))
            return
        }
        const roles = slots.filter(s => s.role && s.role.trim() === s.role && s.role.toLowerCase() !== 'sorry')
        list.replaceChildren()
        for (const [i, view] of entityViews.entries()) {
            const row = el('section', '', 'slot')
            row.dataset.view = String(i)
            const line = el('div', '', 'line')
            line.append(el('strong', i === 0 ? '默认显示' : '显示方式 ' + (i + 1)))
            if (i > 0 && view) line.append(button('', '设为默认', () => {
                editor.defaultEntityView(i)
                views()
                feedback()
                list.querySelector<HTMLInputElement>('[name=view-label]')?.focus()
            }))
            line.append(button('', '移除', () => {
                editor.removeEntityView(i)
                views()
                feedback()
                add.focus()
            }))
            row.append(line)
            list.append(row)
            if (!view || typeof view !== 'object') continue
            const grid = el('div', '', 'grid')
            const label = input('view-label', typeof view.label === 'string' ? view.label : '',
                value => editor.changeEntityView(i, { label: value }))
            label.addEventListener('blur', () => { label.value = label.value.trim() })
            const kind = select('view-kind', Object.entries(editor.viewKinds), view.kind, value => {
                editor.changeEntityView(i, { kind: value as EntityView['kind'] })
                views()
                feedback()
                list.querySelector<HTMLElement>('[data-view="' + i + '"] [name=view-kind]')?.focus()
            })
            const sources: [string, string][] = [['', view.kind === 'table' ? '全部字段' : '节点正文']]
            for (const slot of roles) sources.push([slot.role, slot.label + ' · ' + slot.role])
            const source = select('view-role', sources, view.role ?? '', value => {
                editor.changeEntityView(i, { role: value || undefined })
                feedback()
            })
            grid.append(field('显示名称', label), field('格式', kind), field('内容来源', source))
            if (view.kind === 'code') {
                const language = input('view-language', view.language,
                    value => editor.changeEntityView(i, { language: value || undefined }))
                language.placeholder = 'text'
                grid.append(field('备用语言', language))
            }
            row.append(grid)
            if (view.kind === 'code') row.append(el('small', '优先使用已有代码的语言，无语言时使用备用语言。'))
            if (view.kind === 'table') row.append(el('small', '可展示整张表格，或选择一个字段单独显示。'))
        }
    }

    function choose(slot: EditorSlot, apply: (patch: Partial<EditorSlot>, focus: string) => void) {
        const query = byId<HTMLInputElement>('candidate-search')
        const list = byId('candidates')
        function update() {
            list.replaceChildren()
            for (const item of editor.candidates(slot, query.value)) {
                const instance = item.preview !== undefined
                const choice = button('', (instance ? '引用 ' : '选用 ') + item.label, () => {
                    finder.close()
                    if (instance) apply({ input: { kind: 'ref', instanceId: item.id } }, 'instanceId')
                    else apply(editor.typeOptions(slot).get(item.id)!.patch, 'targetType')
                })
                choice.append(el('small', item.reason))
                if (item.preview) choice.append(el('span', item.preview, 'excerpt'))
                list.append(choice)
            }
            if (!list.childElementCount) list.append(el('p', '没有匹配类型或已授权的兼容实例。'))
        }
        query.value = ''
        query.oninput = update
        update()
        finder.showModal()
        query.focus()
    }

    function renderSlot(slot: EditorSlot, i: number) {
        const row = el('section', '', 'slot')
        row.dataset.slot = String(i)
        const head = el('div', '', 'line')
        const slots = editor.active!.entry.slots
        function move(offset: number) {
            // The row stays mounted during typing. Read the latest draft, not the render-time snapshot.
            const reordered = [...editor.active!.entry.slots]
            const [current] = reordered.splice(i, 1)
            reordered.splice(i + offset, 0, current)
            editor.edit({ slots: reordered })
            render()
            focusSlot(i + offset)
        }
        const up = button('', '上移', () => move(-1))
        const down = button('', '下移', () => move(1))
        up.disabled = i === 0
        down.disabled = i === slots.length - 1
        head.append(el('strong', '字段 ' + (i + 1)), up, down, button('', '移除', () => {
            editor.edit({ slots: editor.active!.entry.slots.filter((_, index) => index !== i) })
            render()
        }))

        function change(patch: Partial<EditorSlot>, focus: string) {
            editor.changeSlot(i, patch)
            const next = renderSlot(editor.active!.entry.slots[i], i)
            row.replaceWith(next)
            components()
            feedback()
            next.querySelector<HTMLElement>('[name="' + focus + '"]')?.focus()
        }
        function property(name: 'label' | 'role' | 'color' | 'ankiField', label: string) {
            return field(label, input(name, slot[name], value => {
                editor.changeSlot(i, { [name]: value })
                if (name === 'role' || name === 'label') views()
            }))
        }
        const grid = el('div', '', 'grid')
        const target = slot.targetType ?? '*'
        const options = editor.typeOptions(slot)
        const selected = editor.typeKey(slot)
        const targetPicker = select('targetType', [...options].map(([id, item]) => [id, item.label]), selected,
            key => change(options.get(key)!.patch, 'targetType'))
        const counts: [string, string][] = [['1', '必选单值 (1)'], ['?', '可选单值 (?)'], ['*', '任意多值 (*)'], ['+', '至少一个 (+)']]
        const count = select('multiplicity', counts, editor.multiplicity(slot), multiplicity => change({ multiplicity }, 'multiplicity'))
        grid.append(property('label', '字段名称'), property('role', '角色标识'), field('类型', targetPicker), field('数量', count))
        const kind = slot.input?.kind ?? 'hole'
        const literalType = slot.valueType ?? target
        const choices = Object.entries(editor.kinds).filter(([id]) => id === kind || editor.supports(target, id as typeof kind, slot.valueType))
        const construction = select('kind', choices, kind, raw => {
            const kind = raw as keyof typeof editor.kinds
            const value = literalType === 'null' ? 'null' : literalType === 'boolean' ? 'true' : ''
            change({ input: kind === 'value' ? { kind, value } : { kind } }, 'kind')
        })
        grid.append(field('初始内容', construction))
        const instances = editor.matchingInstances(target, slot.valueType)
        const item = instances.find(instance => instance.id === slot.input?.instanceId)
        if (kind === 'value') {
            const literal = input('value', slot.input?.value, value => editor.changeSlot(i, { input: { kind, value } }))
            if (literalType === 'date') literal.placeholder = 'YYYY-MM-DD'
            grid.append(field('初始值', literal))
        } else if (kind === 'ref') {
            const refs: [string, string][] = [['', '选择已有实例']]
            for (const instance of instances) refs.push([instance.id, instance.label + ' · ' + instance.typeId])
            const ref = select('instanceId', refs, slot.input?.instanceId ?? '', instanceId => change({ input: { kind, instanceId } }, 'instanceId'))
            grid.append(field('引用实例', ref))
        }
        const schema = editor.catalog.get(target)
        const source = slot.valueType ? options.get(selected)!.label + ' · 可直接输入'
            : schema ? '工作区 · ' + (schema.description || schema.name + ' 有 ' + schema.slots.length + ' 个字段')
            : target === '*' ? '不限类型，可引用任意已授权实例'
            : editor.builtins.has(target) ? '内置 · 目标为' + editor.builtins.get(target) : '类型标识 · ' + target
        const reason = instances.length ? ' · ' + instances.length + ' 个实例符合字段要求' : ''
        const lookup = el('div', '', 'line')
        lookup.append(button('', '查找类型或实例', () => choose(editor.active!.entry.slots[i], change)), el('small', source + reason))
        row.append(head, grid, lookup)
        if (item) row.append(el('small', item.reason), el('pre', item.preview))
        const error = el('div', '', 'error')
        error.id = 'error-' + i
        error.setAttribute('role', 'alert')
        const mapping = el('details')
        const styles = el('div', '', 'grid')
        styles.append(property('color', '字段颜色'), property('ankiField', 'Anki 字段'))
        mapping.append(el('summary', '样式与卡片映射'), styles)
        row.append(error, mapping)
        return row
    }

    function render() {
        dialog.close()
        finder.close()
        compileDialog.close()
        const doc = editor.active
        form.hidden = !doc
        form.disabled = !!doc?.recovery
        if (doc) {
            const entry = doc.entry
            byId('type-id').textContent = entry.id
            for (const name of ['name', 'description', 'badgeColor', 'edgeStyle'] as const) {
                const node = byId<HTMLInputElement>(name)
                node.value = entry[name] ?? ''
                node.oninput = () => { editor.edit({ [name]: node.value }); feedback() }
            }
            components()
            views()
            const rows = entry.slots.map(renderSlot)
            byId('slots').replaceChildren(...(rows.length ? rows : [el('p', '还没有字段。添加字段后可选择类型和初始内容。')]))
            byId('extract').textContent = entry.template ? '更新模板' : '提取模板'
        }
        banner()
        feedback()
    }
    function focusSlot(i: number) {
        form.querySelector<HTMLInputElement>('[data-slot="' + i + '"] [name=label]')?.focus()
    }
    function refreshForm() {
        // Refresh authorized choices and previews, preserving the active field and its caret.
        const focused = document.activeElement
        const group = focused?.closest<HTMLElement>('[data-slot], [data-view]')?.dataset
        const input = focused instanceof HTMLInputElement ? focused : undefined
        const start = input?.selectionStart
        const end = input?.selectionEnd
        render()
        if (!group || !(focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement)) return
        const row = group.view !== undefined ? '[data-view="' + group.view + '"]' : '[data-slot="' + group.slot + '"]'
        const current = form.querySelector<HTMLElement>(row + ' [name="' + focused.name + '"]')
        const details = current?.closest('details')
        if (details) details.open = true
        current?.focus({ preventScroll: true })
        if (current instanceof HTMLInputElement && start != null && end != null) current.setSelectionRange(start, end)
    }
    function saveActive() {
        if (dialog.open || finder.open || compileDialog.open) return
        editor.save()
        feedback()
    }
    function compileOptions(): EditorCompile {
        return {
            strict: byId<HTMLSelectElement>('compile-mode').value === 'strict',
            scope: byId<HTMLSelectElement>('compile-scope').value as EditorCompile['scope'],
            instances: byId<HTMLSelectElement>('compile-instances').value as EditorCompile['instances'],
            keep: byId<HTMLInputElement>('compile-keep').checked,
        }
    }
    function previewCompile() {
        const doc = editor.active
        confirmCompile.disabled = true
        if (!doc || !editor.canRecompile()) return
        const options = compileOptions()
        const plan = planCompile([...editor.catalog.values()], doc.entry, editor.instances, options)
        byId('compile-note').textContent = options.strict
            ? '严格验证会拦截兼容性风险、未完成的占位和无法核验的引用。'
            : '非严格验证允许带警告继续。字段错误和 Lean 编译错误仍会阻止保存。'
        byId('compile-coverage').textContent = editor.instances.length
            ? '只检查已授权且可见的实例，不改写实例数据。可见数量不能代表全库总数。'
            : '当前目录没有提供可见实例。本次只能检查类型定义，无法确认已有数据是否兼容。'
        byId('compile-summary').textContent = '将检查 ' + plan.ids.length + ' 个类型 · ' + plan.instanceCount + ' 个可见实例'
        const names = plan.ids.map(id => id === doc.typeId ? doc.entry.name : editor.catalog.get(id)?.name ?? id)
        byId('compile-names').textContent = names.join('、')
        function lines(id: string, list: string[]) {
            byId(id).replaceChildren(...list.map(text => el('li', text)))
        }
        lines('compile-changes', plan.changes.length ? plan.changes : ['未发现名称或字段约束变化，将按所选范围重新验证。'])
        lines('compile-errors', plan.errors)
        lines('compile-warnings', plan.warnings)
        confirmCompile.disabled = plan.errors.length > 0
    }
    recompile.addEventListener('click', () => {
        if (!editor.canRecompile()) return
        byId<HTMLInputElement>('compile-keep').checked = false
        previewCompile()
        compileDialog.showModal()
    })
    compileDialog.addEventListener('change', previewCompile)
    byId('cancel-compile').addEventListener('click', () => compileDialog.close())
    confirmCompile.addEventListener('click', () => {
        if (!compileDialog.open || !editor.canRecompile() || confirmCompile.disabled) return
        compileDialog.close()
        editor.save(compileOptions())
        feedback()
    })
    save.addEventListener('click', saveActive)
    byId('new').addEventListener('click', () => { editor.create(); render(); byId<HTMLInputElement>('name').select() })
    byId('source').addEventListener('click', () => post({ type: 'open-source' }))
    search.addEventListener('input', sidebar)
    byId('add-slot').addEventListener('click', () => { editor.addSlot(); render(); focusSlot(editor.active!.entry.slots.length - 1) })
    byId('add-view').addEventListener('click', () => {
        editor.addEntityView()
        views()
        feedback()
        byId('views').lastElementChild?.querySelector<HTMLInputElement>('[name=view-label]')?.select()
    })
    byId('close-search').addEventListener('click', () => finder.close())
    byId('extract').addEventListener('click', () => {
        const examples = editor.examples()
        const sources: [string, string][] = [['', '仅使用当前字段']]
        for (const example of examples) sources.push([example.id, example.label + ' · ' + example.typeId])
        function preview(id: string) {
            const example = examples.find(item => item.id === id)
            byId('example').textContent = example ? example.reason + '。保留同名角色，只补入缺少的字段。' : ''
            const preview = editor.previewTemplate(id)
            const list = byId('preview')
            list.replaceChildren()
            for (const field of preview.fields) {
                const current = editor.active!.entry.slots.find(slot => slot.role === field.role)
                const title = current ? current.label + ' · ' + current.role : '新增字段 · ' + field.role
                const item = el('li', title)
                const initial = field.input
                const kind = editor.kinds[initial?.kind ?? 'hole']
                const value = initial?.value ?? initial?.instanceId
                const typeName = editor.typeOptions(field).get(editor.typeKey(field))!.label
                item.append(el('small', [typeName, field.multiplicity, kind, value]
                    .filter(text => text !== undefined).join(' · ')))
                list.append(item)
            }
            if (!preview.fields.length) list.append(el('li', '当前没有字段，将创建空模板。'))
            byId('confirm-template').onclick = () => { editor.applyTemplate(id); render() }
        }
        const picker = select('source', sources, '', preview)
        picker.id = 'template-source'
        byId('template-options').replaceChildren(field('从实例补充字段', picker))
        byId('template-options').hidden = !examples.length
        preview('')
        dialog.showModal()
    })
    byId('cancel-template').addEventListener('click', () => dialog.close())
    document.addEventListener('keydown', event => {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
            event.preventDefault()
            if (!event.isComposing) saveActive()
        }
    })
    window.addEventListener('message', ({ data }: MessageEvent<HostMessage>) => {
        if (!data || typeof data !== 'object') return
        if (data.type === 'host-mode') {
            const banner = document.getElementById('union-host-mode-banner')
            if (banner) {
                banner.textContent = data.message
                banner.dataset.providerMode = data.providerMode
                if (data.fallbackReason) banner.dataset.fallbackReason = data.fallbackReason
                else delete banner.dataset.fallbackReason
            }
            return
        }
        if (data.type === 'save-active') return saveActive()
        const before = editor.active
        const entry = before?.entry
        editor.receive(data)
        const doc = editor.active
        if (data.type === 'init' || data.type === 'select') {
            render()
            if (doc && !doc.recovery) {
                if (data.create) byId<HTMLInputElement>('name').select()
                if (data.addSlot) focusSlot(doc.entry.slots.length - 1)
                else if (data.role) focusSlot(doc.entry.slots.findIndex(s => s.role === data.role))
            }
        } else if (before !== doc) render()
        else if (data.type === 'catalog' || entry !== doc?.entry) refreshForm()
        else { banner(); feedback() }
    })
    post({ type: 'ready' })
}

export function renderSharedTypeEditorHtml({ nonce }: { nonce: string }) {
    if (!/^[a-zA-Z0-9_+/=-]+$/.test(nonce)) throw new Error('Invalid webview nonce')
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>类型编辑器</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
[hidden],:where(.error,#banner):empty{display:none}
body{--border:var(--vscode-panel-border,GrayText);--muted:var(--vscode-descriptionForeground,GrayText);
  margin:0;padding:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);
  font:var(--vscode-font-size,13px)/1.55 var(--vscode-font-family,system-ui);overflow-wrap:anywhere}
.layout{display:grid;grid-template-columns:clamp(180px,23vw,270px) minmax(0,1fr);height:100vh}
aside,main{overflow:auto;min-width:0}
aside{border-right:1px solid var(--border);padding:14px 10px;background:var(--vscode-sideBar-background);color:var(--vscode-sideBar-foreground)}
main{padding:0 clamp(12px,3vw,32px) 28px}
header{display:flex;align-items:center;gap:8px;position:sticky;top:0;z-index:1;padding:12px 0;
  background:var(--vscode-editor-background,Canvas);border-bottom:1px solid var(--border)}
#status,.line strong{margin-right:auto}
h1,h2,p,pre{margin:0}
h1{font-size:1.13em} h2{font-size:1.08em}
button,select,input{font:inherit;color:inherit;border-radius:3px;min-width:0;padding:4px 8px}
button{cursor:pointer;border:1px solid transparent;background:var(--vscode-button-secondaryBackground,ButtonFace);
  color:var(--vscode-button-secondaryForeground,ButtonText);flex:none}
button:hover{background:var(--vscode-button-secondaryHoverBackground,ButtonFace)}
.primary{background:var(--vscode-button-background,Highlight);color:var(--vscode-button-foreground,HighlightText)}
.primary:hover{background:var(--vscode-button-hoverBackground,Highlight)}
:disabled{opacity:.64;cursor:default}
input,select{width:100%;background:var(--vscode-input-background,Field);color:var(--vscode-input-foreground,FieldText);
  border:1px solid var(--vscode-input-border,var(--border))}
:focus-visible{outline:1px solid var(--vscode-focusBorder,Highlight);outline-offset:1px}
#search{margin:12px 0 8px}
#list button{display:block;width:100%;text-align:left;color:inherit;background:transparent;overflow-wrap:anywhere;padding:7px 10px}
#list button:hover{background:var(--vscode-list-hoverBackground)}
#list [aria-current=true]{background:var(--vscode-list-activeSelectionBackground,Highlight);color:var(--vscode-list-activeSelectionForeground,HighlightText)}
#list [aria-current=true] small{color:inherit}
fieldset{padding:0;min-width:0;border:none;margin:16px auto;max-width:960px}
.line{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.line h1,.line h2{margin-right:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(168px,100%),1fr));gap:10px 14px;margin:10px 0}
label{display:grid;gap:4px;min-width:0}
label span,small,summary{font-size:.94em;color:var(--muted)}
small{display:block;margin-top:3px}
summary{cursor:pointer;margin-top:8px}
code,pre{font:1em/1.5 var(--vscode-editor-font-family,monospace)}
pre{white-space:pre-wrap;overflow:auto;max-height:38vh;padding:8px;background:var(--vscode-textCodeBlock-background);margin:8px 0}
#components{margin-top:12px}
#fields,#view-heading{margin:20px 0 10px}
.slot,#banner,dialog{margin:10px 0;padding:12px 14px;border:1px solid var(--border);border-radius:5px}
.slot{scroll-margin-top:65px}
.slot:focus-within{border-color:var(--vscode-focusBorder,Highlight)}
#banner{border-left:3px solid var(--vscode-editorWarning-foreground,GrayText)}
#banner button{margin:8px 6px 0 0}
.error{color:var(--vscode-errorForeground,MarkText)}
.warning{color:var(--vscode-editorWarning-foreground)}
dialog{margin:auto;width:min(90%,520px);background:var(--vscode-editorWidget-background,Canvas);color:inherit}
dialog p{margin-top:8px}
#compile-dialog{width:min(94%,590px)}
#compile-dialog ul{margin:6px 0;padding-left:1.5em}
#compile-dialog ul:empty,#compile-result:empty{display:none}
#compile-impact,#compile-result{border-left:3px solid var(--vscode-focusBorder,Highlight);
  margin-top:12px;padding:6px 10px;overflow:auto;max-height:30vh}
#compile-result{white-space:pre-wrap;user-select:text}
#compile-keep{width:auto;margin:0}
#compile-dialog footer{justify-content:flex-end;margin-top:14px}
#preview{max-height:42vh;overflow:auto;padding-left:2em}
#preview li{padding-bottom:6px}
#candidates{display:grid;gap:6px;max-height:55vh;overflow:auto;margin-top:10px}
#candidates button{text-align:left;overflow-wrap:anywhere}
.excerpt{display:block;max-height:6em;overflow:auto;white-space:pre-wrap}
dialog::backdrop{background:var(--vscode-widget-shadow,transparent)}
@media(max-width:640px){
  .layout{grid-template-columns:100%;grid-template-rows:auto 1fr}
  aside{border:none;border-bottom:1px solid var(--border);padding:8px 12px;max-height:30vh}
  #search{margin:6px 0}
  #list{display:flex;overflow:auto;gap:4px}
  #list button{width:auto;white-space:nowrap;padding:4px 8px}
  header{flex-wrap:wrap;padding:8px 0}
  .slot{padding:10px}
}
</style>
</head>
<body>
<div class="layout">
  <aside>
    <div class="line"><h1>类型目录</h1><button id="new">新建类型</button></div>
    <input type="search" id="search" aria-label="搜索类型" placeholder="搜索名称、标识或字段">
    <nav id="list" aria-label="工作区类型"></nav>
  </aside>
  <main>
    <header><span id="status" role="status">正在读取目录…</span><button id="source">打开源码</button>
      <button id="recompile" disabled aria-haspopup="dialog">重编译…</button>
      <button class="primary" id="save" disabled title="保存当前类型 (Ctrl / Cmd + S)">保存</button></header>
    <div id="compile-result" role="status"></div>
    <div id="banner"></div>
    <fieldset id="form" hidden>
      <div class="line"><h2>类型信息</h2><code id="type-id"></code></div>
      <div class="grid">
        <label><span>类型名称</span><input id="name" aria-describedby="name-error"></label>
        <label><span>说明</span><input id="description"></label>
      </div>
      <div id="name-error" class="error" role="alert"></div>
      <details><summary>导图样式</summary>
        <div class="grid">
          <label><span>标记颜色</span><input id="badgeColor"></label>
          <label><span>连线样式</span><input id="edgeStyle"></label>
        </div>
      </details>
      <div id="components"></div>
      <div id="component-error" class="error" role="alert"></div>
      <div class="line" id="fields"><h2>字段与构造</h2><button id="extract">提取模板</button><button id="add-slot">添加字段</button></div>
      <div id="template-error" class="error" role="alert"></div>
      <div id="slots"></div>
      <div class="line" id="view-heading"><h2>导图显示方式</h2><button id="add-view">添加显示方式</button></div>
      <small>首项为默认显示。每个节点可单独切换，正文和字段保持不变。</small>
      <div id="views-error" class="error" role="alert"></div>
      <div id="views"></div>
    </fieldset>
  </main>
</div>
<dialog id="compile-dialog" aria-labelledby="compile-title">
  <h2 id="compile-title">重编译类型</h2>
  <p>编译通过后保存当前定义，其他类型按已保存的版本检查。编译失败时保留原修订和本机草稿。</p>
  <div class="grid">
    <label><span>验证程度</span>
      <select id="compile-mode"><option value="strict">严格</option><option value="relaxed">非严格</option></select>
    </label>
    <label><span>类型范围</span>
      <select id="compile-scope"><option value="current">仅当前类型</option>
        <option value="dependents">含直接或间接引用它的类型</option><option value="all">当前目录全部类型</option></select>
    </label>
    <label><span>实例范围</span>
      <select id="compile-instances"><option value="references">仅定义引用的实例</option>
        <option value="visible">所有可见的匹配实例</option></select>
    </label>
  </div>
  <small id="compile-note"></small>
  <small id="compile-coverage"></small>
  <div id="compile-impact" aria-live="polite">
    <strong id="compile-summary"></strong><small id="compile-names"></small>
    <ul id="compile-changes"></ul>
    <ul id="compile-errors" class="error"></ul>
    <ul id="compile-warnings" class="warning"></ul>
  </div>
  <p><label class="line"><input type="checkbox" id="compile-keep">在本机保留本次编译的 .olean 和字段映射</label></p>
  <footer class="line"><button id="cancel-compile">取消</button>
    <button id="confirm-compile" class="primary" disabled>重编译并保存</button></footer>
</dialog>
<dialog id="find" aria-labelledby="find-title">
  <div class="line"><h2 id="find-title">查找类型或实例</h2><button id="close-search">关闭</button></div>
  <input id="candidate-search" aria-label="查找类型或实例" type="search" placeholder="搜索类型、内容块或兼容实例">
  <div id="candidates"></div>
</dialog>
<dialog id="template" aria-labelledby="preview-title">
  <h2 id="preview-title">确认提取模板</h2>
  <p>将当前字段顺序、角色、类型、数量及初始内容写入此类型的模板。确认后替换草稿中的旧模板，保存后生效。</p>
  <div id="template-options"></div>
  <p id="example"></p>
  <ol id="preview"></ol>
  <div class="line"><button id="confirm-template" class="primary">确认提取</button><button id="cancel-template">取消</button></div>
</dialog>
<script nonce="${nonce}">
function boot(){
    const vscode = acquireVsCodeApi()
    const post = message => vscode.postMessage(message)
    ;(${mount.toString()})((${createSharedEditor.toString()})(post), post, (${createTypeRecompilePlan.toString()}))
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
else boot()
</script>
</body>
</html>`
}
