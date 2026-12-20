import type { InputBoxOptions, QuickPickItem, QuickPickOptions } from 'vscode'
import {
    formatSlotDescription,
    normalizeSlotMultiplicity,
    SLOT_VALUE_TYPE_LABELS,
    updateSlotInList,
    type SlotValueType,
    type UnionTypeMultiplicity,
    type UnionTypeSchema,
    type UnionTypeSlot,
} from './typeHelpers'

interface SlotUI {
    showQuickPick<T extends QuickPickItem>(items: readonly T[], options: QuickPickOptions): PromiseLike<T | undefined>
    showInputBox(options: InputBoxOptions): PromiseLike<string | undefined>
}

const MULTIPLICITY_LABELS: Record<UnionTypeMultiplicity, string> = {
    '1': '恰好 1 项 (1)',
    '?': '0 或 1 项 (?)',
    '+': '至少 1 项 (+)',
    '*': '0 或多项 (*)',
}

const valueOptions = [
    { label: '不限', description: '移除基本值类型限制', value: undefined },
    ...(Object.keys(SLOT_VALUE_TYPE_LABELS) as SlotValueType[]).map(value => ({
        label: SLOT_VALUE_TYPE_LABELS[value],
        description: value,
        detail: value === 'null' ? '每一项都必须是空值。是否可以缺项由重数决定。' : undefined,
        value,
    })),
]

const countOptions = [
    { label: '不限', description: '默认允许 0 或多项', value: undefined },
    ...(Object.keys(MULTIPLICITY_LABELS) as UnionTypeMultiplicity[]).map(value => ({
        label: MULTIPLICITY_LABELS[value],
        value,
    })),
]

async function editSlot(
    ui: SlotUI,
    slot: UnionTypeSlot,
    types: readonly UnionTypeSchema[],
    batch: boolean,
): Promise<UnionTypeSlot | undefined> {
    const draft = { ...slot }
    while (true) {
        const target = types.find(t => t.id === draft.targetType)
        const count = normalizeSlotMultiplicity(draft.multiplicity)
        const title = `槽位「${draft.label}」`
        const action = await ui.showQuickPick([
            { label: batch ? '完成并返回列表' : '保存槽位', field: 'done' },
            { label: '槽位名称', description: draft.label, field: 'label' },
            { label: '目标领域类型', description: target?.name ?? draft.targetType ?? '不限', field: 'target' },
            { label: '基本值类型', description: draft.valueType ? SLOT_VALUE_TYPE_LABELS[draft.valueType] : '不限', field: 'value' },
            { label: '重数', description: count ? MULTIPLICITY_LABELS[count] : '不限（0 或多项）', field: 'count' },
        ], { title, placeHolder: '选择要修改的设置，按 Esc 放弃本次更改' })
        if (!action) return undefined

        const options = {
            title: `${title} · ${action.label}`,
            placeHolder: `当前为「${action.description}」`,
            matchOnDescription: true,
        }
        switch (action.field) {
            case 'done':
                return draft
            case 'label': {
                const label = await ui.showInputBox({
                    title: '槽位名称',
                    value: draft.label,
                    validateInput: value => value.trim() ? undefined : '槽位名称不能为空',
                })
                if (!label?.trim()) return undefined
                draft.label = label.trim()
                break
            }
            case 'target': {
                const picked = await ui.showQuickPick([
                    { label: '不限', description: '移除领域类型限制', value: undefined },
                    ...types.map(t => ({ label: t.name, description: t.id, value: t.id })),
                ], options)
                if (!picked) return undefined
                draft.targetType = picked.value
                break
            }
            case 'value': {
                const picked = await ui.showQuickPick(valueOptions, options)
                if (!picked) return undefined
                draft.valueType = picked.value
                break
            }
            case 'count': {
                const picked = await ui.showQuickPick(countOptions, options)
                if (!picked) return undefined
                draft.multiplicity = picked.value
                break
            }
        }
    }
}

/** 新建时可批量配置，编辑已有槽位时直接定位角色。取消或编辑后无变化时跳过写入。 */
export async function configureSlots(
    ui: SlotUI,
    slots: readonly UnionTypeSlot[],
    types: readonly UnionTypeSchema[],
    targetRole?: string,
): Promise<UnionTypeSlot[] | undefined> {
    if (!slots.length) return targetRole === undefined ? [] : undefined
    if (targetRole !== undefined || slots.length === 1) {
        const slot = targetRole === undefined ? slots[0] : slots.find(s => s.role === targetRole)
        if (!slot) return undefined
        const draft = await editSlot(ui, slot, types, false)
        if (!draft) return undefined
        if (targetRole !== undefined && draft.label === slot.label && draft.targetType === slot.targetType &&
            draft.valueType === slot.valueType && draft.multiplicity === slot.multiplicity) {
            return undefined
        }
        return updateSlotInList(slots, slot.role, draft)
    }

    let drafts = [...slots]
    while (true) {
        const selected = await ui.showQuickPick([
            { label: `保存全部 ${drafts.length} 个槽位`, slot: undefined },
            ...drafts.map(slot => ({ label: slot.label, description: formatSlotDescription(slot), slot })),
        ], { title: '批量设置槽位', placeHolder: '选择槽位修改设置，按 Esc 放弃本次更改' })
        if (!selected) return undefined
        if (!selected.slot) return drafts
        const draft = await editSlot(ui, selected.slot, types, true)
        if (!draft) return undefined
        drafts = updateSlotInList(drafts, selected.slot.role, draft)
    }
}
