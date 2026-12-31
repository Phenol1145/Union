import type { UnionTypeSchema, UnionTypeSlot } from './volFs'
import type { RecompileOptions } from './typeRecompilePlan'

type InitialInput = { kind: 'hole' | 'value' | 'construct' | 'ref' | 'template', value?: string, instanceId?: string }
export interface EditorSlot extends UnionTypeSlot { input?: InitialInput }
export interface EntityView {
    id: string
    label: string
    kind: 'math' | 'markdown' | 'source' | 'table' | 'code'
    role?: string
    language?: string
}
interface ComponentRef { id: string, version: string }
interface Component extends ComponentRef { label: string, targets: string[], reason: string }
type ValueType = NonNullable<EditorSlot['valueType']>
type SlotType = Pick<EditorSlot, 'targetType' | 'valueType'>
export interface EditorInstance {
    id: string
    typeId: string
    valueType?: ValueType
    label: string
    reason: string
    preview: string
    shape?: { role: string; targetType?: string; valueType?: string }[]
    suggestions?: Pick<EditorSlot, 'role' | 'targetType' | 'valueType' | 'multiplicity'>[]
}
export interface EditorEntry extends UnionTypeSchema {
    slots: EditorSlot[]
    component?: ComponentRef | null
    entityViews?: EntityView[]
    template?: unknown
}
interface Draft { typeId: string, entry: EditorEntry, version: number, revision?: string }
export type EditorCompile = Required<RecompileOptions>
interface Selection { typeId?: string, create?: boolean, role?: string, addSlot?: boolean }
interface Catalog {
    entries: EditorEntry[]
    pending?: string[]
    components?: Component[]
    instances?: EditorInstance[]
    versions?: Record<string, number>
    revisions?: Record<string, string>
}

export type HostMessage =
    | ({ type: 'init', drafts?: (Draft & { saving?: number, retrying?: boolean })[] } & Selection & Catalog)
    | ({ type: 'catalog' } & Catalog)
    | ({ type: 'select' } & Selection)
    | { type: 'save-active' }
    | { type: 'host-mode', providerMode: string, message: string, fallbackReason?: string }
    | { type: 'saved', typeId: string, version: number, entry?: EditorEntry, pending?: boolean, revision?: string, compileMessage?: string }
    | { type: 'status', typeId: string, version?: number, state: 'pending' | 'conflict' | 'error' | 'repaired',
        message: string, remote?: EditorEntry, revision?: string, pending?: boolean }

type WebMessage =
    | ({ type: 'draft' | 'save', compile?: EditorCompile } & Draft)
    | { type: 'select' | 'recover' | 'discard' | 'retry', typeId: string }
    | { type: 'open-source' | 'ready' }

interface DocumentState extends Draft {
    dirty: boolean
    recovery?: EditorEntry
    saving?: number
    pending?: number
    retrying?: boolean
    conflict?: { message: string, remote?: EditorEntry }
    error?: string
    compiling?: boolean
    compileMessage?: string
}

// This factory is embedded verbatim in the isolated webview. Keep runtime dependencies inside it.
export function createSharedEditor(post: (message: WebMessage) => void) {
    const documents = new Map<string, DocumentState>()
    const catalog = new Map<string, EditorEntry>()
    // The catalog may advance independently of the revision used to start each draft.
    const heads = new Map<string, string>()
    const generations = new Map<string, number>()
    const values = new Map<ValueType, string>([
        ['text', '文本'], ['integer', '整数'], ['number', '实数'],
        ['date', '日期'], ['boolean', '布尔值'], ['null', '显式空值'],
    ])
    const builtins = new Map<string, string>([['*', '不限类型'], ...values, ['code', '代码块'], ['table', '表格']])
    const kinds = { hole: '留待补全', value: '直接输入', ref: '已有实例', construct: '新建实例', template: '从模板构造' }
    const viewKinds: Record<EntityView['kind'], string> = {
        math: '公式', markdown: 'Markdown', source: '原文', table: '表格', code: '代码',
    }
    let components: Component[] = []
    let instances: EditorInstance[] = []
    let active: DocumentState | undefined
    let notice = ''

    function matchingComponents() {
        const targets = new Set(['*', active?.typeId, ...(active?.entry.slots.map(slot => slot.targetType) ?? [])])
        return components.filter(component => component.targets.some(target => targets.has(target)))
    }
    function matchingInstances(target: string, valueType?: ValueType) {
        return instances.filter(item => (target === '*' || target === 'none' || item.typeId === target) &&
            (valueType === undefined || item.valueType === valueType))
    }
    function targets() {
        const names = new Map(builtins)
        for (const item of instances) if (!names.has(item.typeId)) names.set(item.typeId, item.typeId)
        for (const entry of catalog.values()) names.set(entry.id, entry.name)
        if (active) names.set(active.typeId, active.entry.name)
        return names
    }
    // A workspace type may be called "date". Never infer a new value constraint from its name.
    function typeKey({ targetType = '*', valueType }: SlotType) {
        if (!valueType) return targetType
        return targetType === '*' ? 'value:' + valueType : JSON.stringify([targetType, valueType])
    }
    function typeOptions(slot: SlotType) {
        const options = new Map<string, { label: string, patch: SlotType }>()
        const names = targets()
        const target = slot.targetType ?? '*'
        function add(patch: SlotType, label: string) {
            options.set(typeKey(patch), { label, patch })
        }
        add({ targetType: '*', valueType: undefined }, '不限类型')
        for (const [valueType, label] of values) {
            add({ targetType: '*', valueType }, label + ' · ' + valueType)
        }
        for (const [id, name] of names) {
            if (id === '*') continue
            const workspace = catalog.has(id) || active?.typeId === id
            const legacy = values.has(id as ValueType)
            if (legacy && !workspace && id !== target && !instances.some(item => item.typeId === id)) continue
            const label = id === name ? name : name + ' · ' + id
            add({ targetType: id, valueType: undefined }, legacy ? label + (workspace ? ' · 工作区' : ' · 已有类型') : label)
        }
        if (!options.has(typeKey(slot))) {
            const name = names.get(target) ?? target
            const suffix = slot.valueType ? '（正文为' + (values.get(slot.valueType) ?? slot.valueType) + '）' : ''
            add({ targetType: target, valueType: slot.valueType }, name + suffix + ' · 当前配置')
        }
        return options
    }
    function candidates(slot: EditorSlot, raw: string) {
        const target = slot.targetType ?? '*'
        const query = raw.trim().toLowerCase()
        const result: { id: string, label: string, reason: string, preview?: string }[] = []
        for (const instance of matchingInstances(target, slot.valueType)) {
            const { id, label, typeId, reason, preview } = instance
            if ([id, label, typeId].some(text => text.toLowerCase().includes(query))) {
                result.push({ id, label: label + ' · ' + typeId, reason, preview })
            }
        }
        const selected = typeKey(slot)
        for (const [id, { label, patch }] of typeOptions(slot)) {
            const key = patch.targetType ?? '*'
            const entry = catalog.get(key)
            if (![key, label, entry?.description].some(text => text?.toLowerCase().includes(query))) continue
            const same = slot.label === entry?.name || slot.role === (patch.valueType ?? id)
            const source = entry || key === active?.typeId ? '工作区' : builtins.has(key) ? '内置' : '已有类型'
            const why = id === selected ? '当前字段的类型' : same ? '与字段名称或角色相同'
                : supports(key, 'template') ? '有可复用的模板' : supports(key, 'value', patch.valueType) ? '可直接输入' : '可新建实例'
            const item = { id, label, reason: source + ' · ' + why }
            if (id === selected || same) result.unshift(item)
            else result.push(item)
        }
        return result
    }
    function supports(target: string, kind: InitialInput['kind'], valueType?: ValueType) {
        if (kind === 'value') return valueType !== undefined || target === 'real' || values.has(target as ValueType)
        if (kind === 'template') return (catalog.get(target)?.template as {version?: number} | undefined)?.version === 1
        if (kind === 'ref') return matchingInstances(target, valueType).length > 0
        return true
    }
    function inputError({ targetType = '*', valueType, input }: EditorSlot) {
        if (valueType !== undefined && !values.has(valueType)) return '请选择有效的字段类型。'
        if (!input) return ''
        if (input.kind === 'ref' && !matchingInstances(targetType, valueType).some(item => item.id === input.instanceId)) {
            return '请选择符合目标类型的实例。'
        }
        if (input.kind === 'template' && !supports(targetType, 'template')) return '目标类型尚无已保存的模板。'
        if (input.kind !== 'value') return ''
        const target = valueType ?? targetType
        if (!supports(target, 'value')) return '此类型不支持直接输入，请选择其他构造方式。'
        const value = input.value ?? ''
        // Match parseBasic at the explicit text boundary. Keep the original target-only spellings readable.
        if (/[\ud800-\udfff]/u.test(value)) return '请输入有效的文本。'
        if (target === 'integer') {
            const format = valueType ? /^-?(?:0|[1-9]\d*)$/ : /^[+-]?\d+$/
            if (!format.test(value) || !Number.isSafeInteger(Number(value))) return '请输入安全范围内的整数。'
        }
        if (target === 'number' || target === 'real') {
            const format = valueType ? /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
            if (!format.test(value) || !Number.isFinite(Number(value)) ||
                (valueType && Number(value) === 0 && /[1-9]/.test(value.split(/e/i)[0]))) return '请输入有限数值。'
        }
        if (target === 'date') {
            const date = new Date(value + 'T00:00:00Z')
            if (!/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000') || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
                return '请输入有效日期（YYYY-MM-DD）。'
            }
        }
        if (target === 'boolean' && !['true', 'false'].includes(value)) return '布尔值只能是 true 或 false。'
        if (target === 'null' && value !== 'null') return '空值只能是 null。'
        return ''
    }
    function viewError(views: EntityView[] | undefined, roles: Map<string, number>) {
        if (views === undefined) return ''
        if (!Array.isArray(views)) return '显示方式列表无效，请检查源文件。'
        if (views.length > 16) return '每个类型最多支持 16 种显示方式。'
        const ids = new Set<string>()
        const labels = new Set<string>()
        for (const [i, view] of views.entries()) {
            const prefix = '第 ' + (i + 1) + ' 种显示方式，'
            if (!view || typeof view.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(view.id)
                || ids.has(view.id) || Object.keys(view).some(key => !['id', 'label', 'kind', 'role', 'language'].includes(key))) {
                return prefix + '配置无效或标识重复，请移除后重建。'
            }
            if (typeof view.label !== 'string' || !view.label || view.label !== view.label.trim()
                || /[\0\ud800-\udfff]/u.test(view.label) || [...view.label].length > 48) {
                return prefix + '请填写 1 至 48 个字符的名称。'
            }
            if (labels.has(view.label)) return prefix + '名称重复，请更换名称。'
            if (typeof view.kind !== 'string' || !Object.hasOwn(viewKinds, view.kind)) return prefix + '请选择显示格式。'
            if (view.role !== undefined && (typeof view.role !== 'string' || !view.role
                || view.role.toLowerCase() === 'sorry' || roles.get(view.role) !== 1)) {
                return prefix + '来源字段已缺失或不唯一，请重新选择。'
            }
            if (view.language !== undefined && (view.kind !== 'code' || typeof view.language !== 'string'
                || !/^[a-zA-Z0-9_+#.-]{1,32}$/.test(view.language))) {
                return prefix + '代码语言限 32 个字符，可用英文字母、数字和 _ + # . -。'
            }
            ids.add(view.id)
            labels.add(view.label)
        }
        return ''
    }
    function errors() {
        const entry = active?.entry
        const available = targets()
        const roles = new Map<string, number>()
        for (const slot of entry?.slots ?? []) {
            const role = slot.role.trim()
            roles.set(role, (roles.get(role) ?? 0) + 1)
        }
        const slots = entry?.slots.map(slot => {
            const role = slot.role.trim()
            if (!slot.label.trim()) return '请填写字段名称。'
            if (!role) return '请填写角色标识。'
            if (role !== slot.role) return '角色标识首尾不能有空格。'
            if (role.toLowerCase() === 'sorry') return 'sorry 是系统保留的角色标识。'
            if (roles.get(role)! > 1) return '角色标识重复，请为每个字段指定不同的标识。'
            const target = slot.targetType ?? '*'
            const existing = catalog.get(entry!.id)?.slots.some(s => s.role === role && s.targetType === target)
            if (!available.has(target) && target !== 'real' && target !== 'none' && !existing) return '目录中没有这个目标类型，请选择已有类型。'
            return inputError(slot)
        }) ?? []
        const known = components.find(c => c.id === entry?.component?.id && c.version === entry.component.version)
        const component = known && !matchingComponents().includes(known) ? '组件与当前字段不匹配，请重新选择。' : ''
        const name = entry?.name.trim() ? '' : '请填写类型名称。'
        const extracted = entry?.template && JSON.stringify(entry.template)
        const template = extracted && extracted !== JSON.stringify(catalog.get(entry!.id)?.template) &&
            extracted !== JSON.stringify(previewTemplate()) ? '字段已变更，请重新提取模板。' : ''
        const views = viewError(entry?.entityViews, roles)
        return { name, slots, component, views, template, invalid: !!(name || template || component || views || slots.some(Boolean)) }
    }

    function send(type: 'draft' | 'save', doc: DocumentState, compile?: EditorCompile) {
        const { typeId, version, entry, revision } = doc
        post({ type, typeId, version, entry, ...(revision && { revision }), ...(compile && { compile }) })
    }
    function edit(patch: Partial<Omit<EditorEntry, 'id'>>) {
        if (!active || active.recovery) return
        active.entry = { ...active.entry, ...patch, id: active.typeId }
        active.version++
        generations.set(active.typeId, active.version)
        active.dirty = true
        active.error = undefined
        active.compileMessage = undefined
        send('draft', active)
    }
    function changeSlot(index: number, patch: Partial<EditorSlot>) {
        if (!active?.entry.slots[index]) return
        const slots = [...active.entry.slots]
        slots[index] = { ...slots[index], ...patch }
        if (slots[index].valueType === undefined) delete slots[index].valueType
        edit({ slots })
    }
    function addEntityView() {
        const views = active?.entry.entityViews ?? []
        if (!active || !Array.isArray(views) || views.length >= 16) return
        // A deleted choice may still be pinned by an existing map. Never reuse its position or label as its ID.
        const id = 'view-' + Array.from(crypto.getRandomValues(new Uint8Array(12)),
            byte => byte.toString(16).padStart(2, '0')).join('')
        const kinds = Object.keys(viewKinds) as EntityView['kind'][]
        const kind = kinds.find(k => !views.some(view => view?.kind === k)) ?? 'markdown'
        let label = viewKinds[kind]
        let i = 1
        while (views.some(view => view?.label === label)) label = viewKinds[kind] + ' ' + (++i)
        edit({ entityViews: [...views, { id, kind, label }] })
    }
    function changeEntityView(index: number, patch: Partial<Omit<EntityView, 'id'>>) {
        const views = active?.entry.entityViews
        if (!Array.isArray(views) || !views[index]) return
        const next = { ...views[index], ...patch, id: views[index].id }
        if (typeof next.label === 'string') next.label = next.label.trim()
        if (!next.role) delete next.role
        if (next.kind !== 'code' || !next.language) delete next.language
        edit({ entityViews: views.map((view, i) => i === index ? next : view) })
    }
    function defaultEntityView(index: number) {
        const views = active?.entry.entityViews
        if (!Array.isArray(views) || index <= 0 || !views[index]) return
        edit({ entityViews: [views[index], ...views.filter((_, i) => i !== index)] })
    }
    function removeEntityView(index: number) {
        const views = active?.entry.entityViews
        if (!Array.isArray(views) || !(index in views)) return
        edit({ entityViews: views.filter((_, i) => i !== index) })
    }
    function addSlot() {
        if (!active || active.recovery) return
        const slots = active.entry.slots
        let index = slots.length + 1
        while (slots.some(slot => slot.role === 'field_' + index)) index++
        edit({ slots: [...slots, { role: 'field_' + index, label: '字段 ' + index, targetType: '*', multiplicity: '1' }] })
    }
    function multiplicity(slot: EditorSlot) {
        return slot.multiplicity === 'one' ? '1' : ['1', '?', '+'].includes(slot.multiplicity ?? '') ? slot.multiplicity! : '*'
    }
    function examples() {
        return instances.filter(instance => instance.suggestions?.length)
    }
    function proposedSlots(exampleId?: string) {
        const slots = [...active?.entry.slots ?? []]
        const source = examples().find(item => item.id === exampleId)
        for (const field of source?.suggestions ?? []) {
            if (!slots.some(slot => slot.role === field.role)) slots.push({ ...field, label: field.role })
        }
        return slots
    }
    function previewTemplate(exampleId?: string) {
        const fields = proposedSlots(exampleId).map(slot => ({
            role: slot.role, targetType: slot.targetType ?? '*', multiplicity: multiplicity(slot),
            ...(slot.valueType && { valueType: slot.valueType }),
            ...(slot.input && { input: slot.input }),
        }))
        return { version: 1, fields }
    }
    function applyTemplate(exampleId?: string) {
        const { name, slots, component, views } = errors()
        if (name || component || views || slots.some(Boolean)) return
        edit({ slots: proposedSlots(exampleId), template: previewTemplate(exampleId) })
    }
    function canRecompile(invalid = errors().invalid) {
        return !!active && !active.recovery && active.saving === undefined && active.pending === undefined && !active.conflict && !invalid
    }
    function canSave(invalid = errors().invalid) {
        return !!active?.dirty && canRecompile(invalid)
    }
    function save(compile?: EditorCompile) {
        if (!active || !(compile ? canRecompile() : canSave())) return
        // Even an unchanged definition needs a fresh generation for each attempt.
        if (compile) {
            active.version++
            generations.set(active.typeId, active.version)
            active.dirty = true
        }
        active.compiling = !!compile
        active.compileMessage = undefined
        active.saving = active.version
        active.error = undefined
        send('save', active, compile)
    }
    function retry() {
        if (!active || active.recovery || active.conflict || active.retrying || active.pending === undefined) return
        active.retrying = true
        post({ type: 'retry', typeId: active.typeId })
    }
    function recover() {
        if (!active?.recovery) return
        active.entry = active.recovery
        active.dirty = true
        active.recovery = undefined
        checkPendingBase(active)
        post({ type: 'recover', typeId: active.typeId })
    }
    function discard() {
        if (!active || !(active.recovery || active.conflict)) return
        const { typeId, version, pending } = active
        const entry = catalog.get(typeId)
        post({ type: 'discard', typeId })
        if (entry) {
            active = { typeId, entry, version, revision: heads.get(typeId), pending: pending === undefined ? undefined : 0, dirty: false }
            documents.set(typeId, active)
        } else {
            documents.delete(typeId)
            select(documents.keys().next().value)
        }
    }
    function select(typeId?: string, notify = true) {
        active = typeId ? documents.get(typeId) : undefined
        notice = typeId && !active ? '目录中没有类型「' + typeId + '」。' : ''
        if (active && notify) post({ type: 'select', typeId: active.typeId })
    }
    function create() {
        let id = 'custom-type'
        for (let suffix = 2; documents.has(id); suffix++) id = 'custom-type-' + suffix
        documents.set(id, { typeId: id, entry: { id, name: '新类型', slots: [] },
            version: generations.get(id) ?? 0, revision: 'new', dirty: false })
        select(id)
        edit({})
    }
    function checkPendingBase(doc: DocumentState) {
        const head = heads.get(doc.typeId)
        if (doc.dirty && doc.pending !== undefined && doc.revision && head && doc.revision !== head) {
            doc.conflict = { message: '工作区有另一版本的文件待修复，请先核对修改。', remote: catalog.get(doc.typeId) }
        }
    }
    function refresh(data: Catalog) {
        if (data.components) components = data.components
        if (data.instances) instances = data.instances
        for (const [id, version] of Object.entries(data.versions ?? {})) {
            generations.set(id, Math.max(generations.get(id) ?? 0, version))
        }
        if (data.revisions) {
            heads.clear()
            for (const [id, revision] of Object.entries(data.revisions)) heads.set(id, revision)
        }
        catalog.clear()
        for (const entry of data.entries) {
            const typeId = entry.id
            catalog.set(typeId, entry)
            const doc = documents.get(typeId)
            const revision = heads.get(typeId)
            if (!doc) documents.set(typeId, { typeId, entry, revision, version: generations.get(typeId) ?? 0, dirty: false })
            else if (!doc.dirty && !doc.recovery) {
                doc.entry = entry
                if (doc.revision !== revision) doc.compileMessage = undefined
                doc.revision = revision
            }
        }
        for (const [id, doc] of documents) {
            doc.version = Math.max(doc.version, generations.get(id) ?? 0)
            if (doc.conflict) doc.conflict.remote = catalog.get(id)
            if (data.pending?.includes(id)) doc.pending ??= doc.saving ?? 0
            else if (data.pending && doc.pending !== undefined && !doc.retrying) {
                doc.pending = undefined
                doc.error = undefined
            }
            checkPendingBase(doc)
            if (!catalog.has(id) && !doc.dirty && !doc.recovery && doc.pending === undefined) documents.delete(id)
        }
        if (active && !documents.has(active.typeId)) select(documents.keys().next().value)
    }

    function receive(message: HostMessage) {
        if (message.type === 'save-active') return save()
        if (message.type === 'catalog') return refresh(message)
        if (message.type === 'init') {
            refresh(message)
            for (const draft of message.drafts ?? []) {
                const { typeId, entry, saving, retrying } = draft
                const doc = documents.get(typeId) ?? { typeId, entry: { id: typeId, name: '本地新类型', slots: [] }, dirty: false, version: 0 }
                if (doc.dirty) continue
                const version = Math.max(doc.version, draft.version, generations.get(typeId) ?? 0)
                generations.set(typeId, version)
                const revision = draft.revision ?? heads.get(typeId)
                // A renderer reload can happen while the live host is still waiting for an RPC.
                const live = saving !== undefined || retrying
                documents.set(typeId, live
                    ? { ...doc, entry, revision, version, dirty: true, recovery: undefined,
                        saving: retrying ? undefined : saving, retrying, pending: retrying ? saving ?? 0 : doc.pending }
                    : { ...doc, revision, version, recovery: entry })
            }
        }
        if (message.type === 'select' || message.type === 'init') {
            if (message.create) create()
            else select(message.typeId ?? active?.typeId ?? documents.keys().next().value, false)
            if (message.addSlot) addSlot()
            return
        }

        // The single host also emits draft acknowledgements. They never settle a save.
        if (message.type !== 'status' && message.type !== 'saved') return
        const doc = documents.get(message.typeId)
        if (!doc) return
        const version = message.version ?? doc.version
        const submitted = doc.saving === message.version && message.version !== undefined
        const retried = doc.retrying && (doc.pending === version || doc.pending === 0)
        if (message.type === 'saved' && message.entry && message.entry.id !== doc.typeId) return
        const receipt = message.type === 'saved' || message.state === 'repaired' || message.state === 'pending'
        if (receipt && !submitted && !retried) return
        if (!submitted && !retried && doc.version !== version) return
        if (submitted) {
            doc.saving = undefined
            doc.compiling = false
        }
        doc.retrying = false
        if (receipt && message.revision) {
            heads.set(doc.typeId, message.revision)
            doc.revision = message.revision
        }
        if (message.type === 'saved' || message.state === 'repaired') {
            if (message.type === 'saved' && message.entry) catalog.set(doc.typeId, message.entry)
            doc.pending = message.type === 'saved' && message.pending ? version : undefined
            if (retried) doc.error = undefined
            if (doc.version === version && doc.pending === undefined) {
                if (message.type === 'saved' && message.entry) doc.entry = message.entry
                doc.compileMessage = message.type === 'saved' ? message.compileMessage : undefined
                doc.dirty = false
                doc.recovery = undefined
                doc.error = undefined
            }
        } else if (message.state === 'pending') {
            doc.pending = version
            doc.error = message.message
        } else if (message.state === 'conflict') {
            if (message.revision) heads.set(doc.typeId, message.revision)
            if (message.remote) catalog.set(doc.typeId, message.remote)
            else if (message.revision === 'new') catalog.delete(doc.typeId)
            if (message.pending !== undefined) doc.pending = message.pending ? 0 : undefined
            doc.conflict = { message: message.message, remote: message.remote }
        } else {
            doc.error = message.message
        }
    }
    return {
        documents, catalog, builtins, kinds, get active() { return active }, get notice() { return notice },
        viewKinds, addEntityView, changeEntityView, defaultEntityView, removeEntityView,
        receive, select, create, edit, changeSlot, addSlot, multiplicity, errors, canSave, canRecompile, save, retry, recover, discard,
        get instances() { return instances },
        matchingComponents, matchingInstances, targets, typeOptions, typeKey, candidates, supports, examples, previewTemplate, applyTemplate,
    }
}
