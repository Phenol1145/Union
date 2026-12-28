export interface RecompileOptions {
    strict: boolean
    scope: 'current' | 'dependents' | 'all'
    instances?: 'references' | 'visible'
    keep: boolean
}
export interface PlanType {
    id: string
    name: string
    template?: unknown
    slots: readonly {
        role: string
        label?: string
        multiplicity?: string
        targetType?: string
        valueType?: string
        input?: { kind: string; value?: string; instanceId?: string; pointerId?: string }
    }[]
}
interface FieldShape { role: string; targetType?: string; valueType?: string }
interface Instance {
    id: string; typeId: string; valueType?: string; pointerId?: string
    shape?: readonly FieldShape[]
}

// The webview embeds this function verbatim. The trusted host repeats the plan on its own catalog.
export function createTypeRecompilePlan(
    entries: readonly PlanType[], current: PlanType, instances: readonly Instance[], options: RecompileOptions,
) {
    const errors: string[] = [], warnings: string[] = [], changes: string[] = []
    const ids = [current.id]
    if (!options || typeof options.strict !== 'boolean' || typeof options.keep !== 'boolean' ||
        !['current', 'dependents', 'all'].includes(options.scope) ||
        (options.instances !== undefined && !['references', 'visible'].includes(options.instances))) {
        return { ids, warnings, changes, errors: ['无效的重编译选项。'], instanceCount: 0 }
    }
    const risk = (message: string) => (options.strict ? errors : warnings).push(message)
    const catalog = new Map(entries.map(t => [t.id, t]))
    if (catalog.size !== entries.length) errors.push('目录中存在重复的类型标识。')
    const old = catalog.get(current.id)
    catalog.set(current.id, current)
    const included = new Set(ids)
    if (options.scope === 'all') {
        for (const id of catalog.keys()) included.add(id)
    } else if (options.scope === 'dependents') {
        const parents = new Map<string, Set<string>>()
        for (const type of catalog.values()) for (const slot of type.slots) {
            if (!slot.targetType || slot.targetType === '*') continue
            const incoming = parents.get(slot.targetType) ?? new Set<string>()
            incoming.add(type.id)
            parents.set(slot.targetType, incoming)
        }
        // Set iteration visits newly added entries and terminates on self-references and cycles.
        for (const id of included) for (const user of parents.get(id) ?? []) included.add(user)
    }
    for (const id of included) if (id !== current.id) ids.push(id)

    type Slot = PlanType['slots'][number]
    const count = (s: Slot) => {
        const n = s.multiplicity
        return n === 'one' ? '1' : n === 'optional' ? '?' : n === 'one-or-more' ? '+' : n === undefined || n === 'many' ? '*' : n
    }
    const signature = (s: Slot) => [s.targetType ?? '*', s.valueType, count(s)].filter(Boolean).join(' ')
    const fields = new Map(current.slots.map(s => [s.role, s]))
    if (!old) changes.push('新增类型「' + current.name + '」')
    else {
        if (old.name !== current.name) changes.push(old.name + ' → ' + current.name)
        for (const before of old.slots) {
            const after = fields.get(before.role)
            if (!after) {
                changes.push('移除字段 ' + before.role)
                risk('移除字段 ' + before.role + ' 后，旧值可能无法匹配。')
                continue
            }
            fields.delete(before.role)
            if (before.label !== after.label) changes.push(before.role + ' 显示名改为 ' + after.label)
            const from = count(before), to = count(after)
            const wider = from === to || to === '*' || (from === '1' && (to === '+' || to === '?'))
            const target = after.targetType ?? '*', prior = before.targetType ?? '*'
            if (target !== prior || after.valueType !== before.valueType || from !== to) {
                changes.push(before.role + ' · ' + signature(before) + ' → ' + signature(after))
                if (!wider || (target !== '*' && prior !== target) ||
                    (after.valueType !== undefined && before.valueType !== after.valueType)) {
                    risk(before.role + ' 的类型或数量约束可能不兼容旧值。')
                }
            }
        }
    }
    for (const s of fields.values()) {
        changes.push('新增字段 ' + s.role + ' · ' + signature(s))
        if (old && ['1', '+'].includes(count(s))) risk('已有实例可能缺少必填字段 ' + s.role + '。')
    }

    const checked = new Set<string>()
    const builtins = new Set(['*','none','text','integer','number','real','date','boolean','null','table','code','pointer'])
    const lookup = new Map<string, Instance | undefined>()
    for (const item of instances) {
        for (const key of new Set([item.id, item.pointerId])) {
            // Ambiguous aliases must not let the preview and the host select different records.
            if (key) lookup.set(key, lookup.has(key) ? undefined : item)
        }
    }
    const instanceTypes = new Set(instances.map(i => i.typeId))
    for (const id of ids) {
        const type = catalog.get(id)!
        const roles = new Set<string>()
        // Templates are explicitly published snapshots. Never silently rewrite one when editing its type.
        if (type.template !== undefined) {
            const template = type.template as { version?: number; fields?: Slot[] } | null
            const matches = (a: Slot, b: Slot) => a && a.role === b.role &&
                (a.targetType ?? '*') === (b.targetType ?? '*') && a.valueType === b.valueType &&
                count(a) === count(b) && a.input?.kind === b.input?.kind && a.input?.value === b.input?.value &&
                a.input?.instanceId === b.input?.instanceId && a.input?.pointerId === b.input?.pointerId
            if (template?.version !== 1 || !Array.isArray(template.fields) ||
                template.fields.length !== type.slots.length || !template.fields.every((f, i) => matches(f, type.slots[i]))) {
                errors.push('「' + type.name + '」的模板与字段不一致，请在该类型中点击“更新模板”后重试。')
            }
        }
        for (const slot of type.slots) {
            const name = id + '.' + slot.role
            if (!slot.role?.trim() || !slot.label?.trim() || roles.has(slot.role)) {
                errors.push(name + ' 字段为空或重复。')
            }
            roles.add(slot.role)
            const target = slot.targetType ?? '*'
            if (!catalog.has(target) && !builtins.has(target) && !instanceTypes.has(target)) {
                errors.push(name + ' 找不到目标类型 ' + target + '。')
            }
            if (slot.input?.kind === 'hole') risk(name + ' 尚有待补全的输入。')
            if (slot.input?.kind !== 'ref') continue
            const ref = slot.input
            const it = lookup.get(ref.instanceId ?? ref.pointerId ?? '')
            if (!it || (ref.pointerId !== undefined && lookup.get(ref.pointerId) !== it) ||
                (target !== '*' && target !== 'none' && target !== it.typeId) ||
                (slot.valueType !== undefined && slot.valueType !== it.valueType)) {
                errors.push(name + ' 的实例引用不可访问或类型不匹配。')
            } else checked.add(it.id)
        }
    }
    if (checked.size || options.instances === 'visible') {
        let incomplete = 0, outside = 0
        for (const item of instances) {
            // An explicit reference is checked even when its type is outside the compilation scope.
            // Only inspect fields for selected types. Never expand the range through a reference.
            const referenced = checked.has(item.id)
            if (!included.has(item.typeId)) {
                if (referenced) outside++
                continue
            }
            if (!referenced && options.instances !== 'visible') continue
            checked.add(item.id)
            // A human-readable preview can be truncated. It is never a payload or an authorization grant.
            if (!Array.isArray(item.shape)) { incomplete++; continue }
            const type = catalog.get(item.typeId)!
            const byRole = new Map<string, FieldShape[]>()
            for (const field of item.shape) {
                const values = byRole.get(field.role) ?? []
                values.push(field)
                byRole.set(field.role, values)
            }
            for (const slot of type.slots) {
                const values = byRole.get(slot.role) ?? []
                byRole.delete(slot.role)
                const n = values.length, quantity = count(slot)
                const label = item.id + ' · ' + slot.role
                if ((quantity === '1' && n !== 1) || (quantity === '+' && n === 0) || (quantity === '?' && n > 1)) {
                    risk(label + ' 数量不符，实际 ' + n + '，要求 ' + quantity + '。')
                }
                const target = slot.targetType ?? '*'
                const legacy = !catalog.has(target) && ['integer','text','number','real','date','boolean','null'].includes(target)
                const expected = slot.valueType ?? (legacy ? (target === 'real' ? 'number' : target) : undefined)
                if (values.some(v => (expected !== undefined && v.valueType !== expected) ||
                    (!legacy && target !== '*' && target !== 'none' && target !== v.targetType))) {
                    risk(label + ' 的值与字段约束不匹配。')
                }
            }
            if (byRole.size) risk(item.id + ' 有 ' + byRole.size + ' 个未定义的字段。')
        }
        if (outside) warnings.push('有 ' + outside + ' 个引用指向类型范围外的实例，仅核验引用权限和目标类型，未检查字段。')
        if (incomplete) risk('有 ' + incomplete + ' 个匹配实例仅提供摘要，无法核验完整字段。')
    }
    return { ids, warnings, errors, changes, instanceCount: checked.size }
}
