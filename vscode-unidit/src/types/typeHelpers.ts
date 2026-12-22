/**
 * Union Type & Template Hub — 纯函数辅助模块（无 VSCode 运行时依赖，便于单测）
 */

import type { UnionTypeSlot as GatewaySlot } from '@uni/gateway-client'

export type UnionTypeMultiplicity = '1' | '?' | '*' | '+'

export interface UnionTypeSlot {
    role: string
    label: string
    targetType?: string
    valueType?: GatewaySlot['valueType']
    multiplicity?: string
    ankiField?: string
}

export type SlotValueType = NonNullable<UnionTypeSlot['valueType']>

export const SLOT_VALUE_TYPE_LABELS: Record<SlotValueType, string> = {
    text: '文本',
    integer: '整数',
    number: '实数',
    boolean: '布尔值',
    date: '日期',
    null: '显式空值',
}

function formatSlotValueType(valueType: SlotValueType): string {
    return `${SLOT_VALUE_TYPE_LABELS[valueType]} (${valueType})`
}

const CANONICAL_MULTIPLICITIES = new Set<UnionTypeMultiplicity>(['1', '?', '*', '+'])

/**
 * 将槽位重数规范化为 UniDataEngine 支持的 4 种标准重数（`'1' | '?' | '*' | '+'`）。
 * 兼容旧版别名：`'one' -> '1'`，`'many' -> '*'`；其他非法值返回 `undefined`。
 */
export function normalizeSlotMultiplicity(raw?: string): UnionTypeMultiplicity | undefined {
    const trimmed = raw?.trim()
    if (!trimmed) {
        return undefined
    }
    if (CANONICAL_MULTIPLICITIES.has(trimmed as UnionTypeMultiplicity)) {
        return trimmed as UnionTypeMultiplicity
    }
    const lower = trimmed.toLowerCase()
    if (lower === 'one') {
        return '1'
    }
    if (lower === 'many') {
        return '*'
    }
    return undefined
}

export interface UnionTypeAnkiProjection {
    modelName?: string
    deckName?: string
    frontField?: string
    backField?: string
    [key: string]: unknown
}

export interface UnionTypeSchema {
    id: string
    name: string
    description?: string
    slots: UnionTypeSlot[]
    builtIn?: boolean
    builtin?: boolean
    filePath?: string
    ankiProjection?: UnionTypeAnkiProjection
    createdAt?: number
    updatedAt?: number
}

export interface UnionTypeUpsertInput {
    id: string
    name: string
    description?: string
    slots: UnionTypeSlot[]
    ankiProjection?: UnionTypeAnkiProjection
}

export const IMPLICIT_SORRY_LABEL = 'Sorry'
export const IMPLICIT_SORRY_DESCRIPTION = '任意'
export const IMPLICIT_SORRY_TOOLTIP =
    '每个类型内置的逃生边，不校验目标类型，与平凡无类型连接等价'

export type SlotIconColorId = 'charts.blue' | 'disabledForeground'

/** 判断槽位的目标类型是否为已定义的具体类型（非空、非 `*`、非 `none` 且存在于 definedTypeIds） */
export function isSlotTargetTypeDefined(
    slot: Pick<UnionTypeSlot, 'targetType'>,
    definedTypeIds?: ReadonlySet<string>,
): boolean {
    const target = slot.targetType?.trim()
    if (!target || target === '*' || target === 'none') {
        return false
    }
    return Boolean(definedTypeIds && definedTypeIds.has(target))
}

/** 解析槽位图标的主题色 ID：已定义具体目标类型用蓝色，否则用灰色 */
export function resolveSlotIconColorId(
    slot: Pick<UnionTypeSlot, 'targetType'>,
    definedTypeIds?: ReadonlySet<string>,
): SlotIconColorId {
    return isSlotTargetTypeDefined(slot, definedTypeIds)
        ? 'charts.blue'
        : 'disabledForeground'
}

/** 判断类型是否为内置类型（兼容 builtIn / builtin 字段命名） */
export function isBuiltInType(type: Pick<UnionTypeSchema, 'builtIn' | 'builtin'>): boolean {
    return Boolean(type.builtIn ?? type.builtin)
}

function fnv1aBase36Hash6(input: string): string {
    let hash = 0x811c9dc5
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(36).padStart(6, '0').slice(-6)
}

function normalizeSlugCore(raw: string, fallback: string): string {
    const trimmed = raw.trim()
    if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) {
        return fallback
    }
    const asciiTokens = trimmed.toLowerCase().match(/[a-z0-9]+/g)
    if (asciiTokens && asciiTokens.length > 0) {
        return asciiTokens.join('-')
    }
    return `${fallback}-${fnv1aBase36Hash6(trimmed)}`
}

function deduplicateSlug(base: string, existing?: Iterable<string>): string {
    if (!existing) return base
    const taken = new Set<string>()
    for (const item of existing) {
        const key = item.trim().toLowerCase()
        if (key) taken.add(key)
    }
    if (!taken.has(base.toLowerCase())) {
        return base
    }
    let idx = 2
    while (taken.has(`${base}-${idx}`.toLowerCase())) {
        idx += 1
    }
    return `${base}-${idx}`
}

/**
 * 从类型显示名推导稳定的 ASCII slug ID（始终满足 `^[a-z0-9][a-z0-9-]*$`）。
 * - 含 ASCII 字母/数字的名称转为 kebab-case（如 "Research Paper" -> "research-paper"，"Linear 方程组" -> "linear"）
 * - 纯中文/非 ASCII 名称基于 FNV-1a 确定性哈希生成 `type-<6位base36>`（不同名称映射到不同稳定 ID）
 * - 空输入或纯符号回退为 `type`；若与 existingIds 冲突，自动追加 `-2` / `-3` ...
 */
export function deriveTypeSlug(name: string, existingIds?: Iterable<string>): string {
    const base = normalizeSlugCore(name, 'type')
    return deduplicateSlug(base, existingIds)
}

/** 从槽位标签推导唯一的 role 标识符 */
export function deriveSlotRole(label: string, existingRoles?: Iterable<string>): string {
    const base = normalizeSlugCore(label, 'slot')
    return deduplicateSlug(base, existingRoles)
}

/**
 * 解析逗号分隔的槽位表达式列表。
 * 支持格式：
 * - `定义` -> `{ role, label: '定义' }`
 * - `例子:concept` -> `{ role, label: '例子', targetType: 'concept' }`
 * - `例子:concept:0..*` -> `{ role, label: '例子', targetType: 'concept', multiplicity: '0..*' }`
 * 同时兼容中英文逗号（`,` / `，`）与中英文冒号（`:` / `：`）。
 */
export function parseSlotSpecs(
    input: string,
    existingRoles?: Iterable<string>,
): UnionTypeSlot[] {
    if (!input || !input.trim()) return []

    const usedRoles = new Set<string>()
    if (existingRoles) {
        for (const role of existingRoles) {
            const key = role.trim().toLowerCase()
            if (key) usedRoles.add(key)
        }
    }

    const parts = input
        .split(/[,，;\n]+/)
        .map(s => s.trim())
        .filter(Boolean)

    const slots: UnionTypeSlot[] = []
    for (const part of parts) {
        const segments = part.split(/[:：]/).map(s => s.trim())
        const label = segments[0]
        if (!label) continue

        const targetType = segments[1] ? segments[1] : undefined
        const multiplicity = segments[2] ? segments[2] : undefined
        const role = deriveSlotRole(label, usedRoles)
        usedRoles.add(role.toLowerCase())

        const slot: UnionTypeSlot = { role, label }
        if (targetType) {
            slot.targetType = targetType
        }
        if (multiplicity) {
            slot.multiplicity = multiplicity
        }
        slots.push(slot)
    }

    return slots
}

/** 输入阶段指出不支持的重数，避免保存时被归一化成无约束。 */
export function validateSlotInput(input: string, allowEmpty = false): string | undefined {
    if (!input.trim() && allowEmpty) return undefined
    const slots = parseSlotSpecs(input)
    if (!slots.length) return '槽位名称不能为空'
    const invalid = slots.find(slot => slot.multiplicity && !normalizeSlotMultiplicity(slot.multiplicity))
    if (invalid) return `「${invalid.label}」的重数「${invalid.multiplicity}」无效，请用 1、?、+、* 或留空`
    return undefined
}

/** 格式化类型顶层节点的副文本（0 槽位时不显示冗余文案） */
export function formatTypeDescription(type: Pick<UnionTypeSchema, 'slots'>): string | undefined {
    const count = type.slots.length
    return count > 0 ? `${count} 槽位` : undefined
}

/** 格式化槽位子节点的目标类型、基本值类型和重数。 */
export function formatSlotDescription(slot: Pick<UnionTypeSlot, 'targetType' | 'valueType' | 'multiplicity'>): string | undefined {
    const value = slot.valueType && formatSlotValueType(slot.valueType)
    const text = [slot.targetType, value, slot.multiplicity].filter(Boolean).join(' · ')
    return text || undefined
}

/** 返回中立标准型对应的 `.ud` 源文件路径（优先使用服务端返回的 filePath，否则回落到工作区相对路径） */
export function formatTypeSourceRelPath(type: Pick<UnionTypeSchema, 'id' | 'filePath'>): string {
    const explicit = type.filePath?.trim()
    return explicit || `UniDit/types/${type.id}.ud`
}

/** 从制品文件路径后缀推断提取来源类型（`.uat` -> `'uat'`，`.umt` -> `'umt'`） */
export function inferArtifactSourceFromPath(filePath: string): 'uat' | 'umt' | null {
    const lower = (filePath ?? '').trim().toLowerCase()
    if (lower.endsWith('.uat')) return 'uat'
    if (lower.endsWith('.umt')) return 'umt'
    return null
}

/** 构造类型顶层节点的 hover tooltip（纯中立标准型视图：描述、槽位、Sorry 逃生边与 `.ud` 路径） */
export function buildTypeTooltip(type: UnionTypeSchema): string {
    const lines: string[] = []
    const kindLabel = isBuiltInType(type) ? '内置类型' : '自定义类型'
    lines.push(`${type.name}（${kindLabel}）`)

    if (type.description?.trim()) {
        lines.push(type.description.trim())
    }

    if (type.slots.length > 0) {
        lines.push('')
        lines.push(`槽位（${type.slots.length}）：`)
        for (const slot of type.slots) {
            const meta = formatSlotDescription(slot)
            lines.push(meta ? `- ${slot.label}（${meta}）` : `- ${slot.label}`)
        }
    } else {
        lines.push('')
        lines.push('暂无自定义槽位')
    }

    lines.push('')
    lines.push(`${IMPLICIT_SORRY_LABEL}：${IMPLICIT_SORRY_TOOLTIP}`)
    lines.push(`源文件：${formatTypeSourceRelPath(type)}`)
    return lines.join('\n')
}

/** 构造槽位子节点的 hover tooltip（仅展示中立标准型元数据，不含插件专属字段） */
export function buildSlotTooltip(
    slot: UnionTypeSlot,
    definedTypeIds?: ReadonlySet<string>,
): string {
    const target = slot.targetType?.trim()
    let targetLine: string
    if (!target || target === '*') {
        targetLine = '目标类型：任意类型（未定义目标类型）'
    } else if (target === 'none') {
        targetLine = '目标类型：未定义目标类型'
    } else if (definedTypeIds?.has(target)) {
        targetLine = `目标类型：${target}（已定义）`
    } else {
        targetLine = `目标类型：${target}（未定义目标类型）`
    }

    const lines: string[] = [
        slot.label,
        `角色：${slot.role}`,
        targetLine,
    ]
    if (slot.valueType) {
        lines.push(`基本值类型：${formatSlotValueType(slot.valueType)}`)
    }
    if (slot.multiplicity) {
        lines.push(`重数：${slot.multiplicity}`)
    }
    return lines.join('\n')
}

/**
 * 将类型元数据编辑（名称、描述）合并为 UnionTypeUpsertInput，保留 id、slots 与 ankiProjection。
 */
export function applyTypeMetadataEdit(
    type: UnionTypeSchema,
    patch: { name: string; description?: string },
): UnionTypeUpsertInput {
    const trimmedName = patch.name.trim()
    const next: UnionTypeUpsertInput = {
        id: type.id,
        name: trimmedName || type.name,
        slots: [...type.slots],
    }
    const trimmedDesc = patch.description?.trim()
    if (trimmedDesc) {
        next.description = trimmedDesc
    }
    if (type.ankiProjection !== undefined) {
        next.ankiProjection = type.ankiProjection
    }
    return next
}

/**
 * 原地更新指定 role 的槽位属性（保持槽位顺序与 role / ankiField 不变），返回新数组。
 * 当 targetType 为空或 undefined 时清除目标类型限制（即「任意」）。
 * 省略 valueType 保留原约束，显式传 undefined 清除约束，字符串 'null' 限定为显式空值。
 */
export function updateSlotInList(
    slots: readonly UnionTypeSlot[],
    targetRole: string,
    patch: Pick<UnionTypeSlot, 'label' | 'targetType' | 'valueType' | 'multiplicity'>,
): UnionTypeSlot[] {
    return slots.map(slot => {
        if (slot.role !== targetRole) {
            return slot
        }
        const nextLabel = patch.label.trim() || slot.label
        const next: UnionTypeSlot = {
            role: slot.role,
            label: nextLabel,
        }
        const trimmedTarget = patch.targetType?.trim()
        if (trimmedTarget) {
            next.targetType = trimmedTarget
        }
        const normalizedMult = normalizeSlotMultiplicity(patch.multiplicity)
        if (normalizedMult) {
            next.multiplicity = normalizedMult
        }
        const valueType = 'valueType' in patch ? patch.valueType : slot.valueType
        if (valueType !== undefined) {
            next.valueType = valueType
        }
        if (slot.ankiField !== undefined) {
            next.ankiField = slot.ankiField
        }
        return next
    })
}

/**
 * 从槽位列表中移除指定 role 的槽位，返回新数组（不修改原数组）。
 */
export function removeSlotFromList(
    slots: readonly UnionTypeSlot[],
    targetRole: string,
): UnionTypeSlot[] {
    return slots.filter(slot => slot.role !== targetRole)
}

/**
 * 将 UnionTypeSchema 渲染为结构化 Markdown 大纲片段，供插入到当前活动编辑器。
 */
export function renderTypeMarkdownTemplate(type: UnionTypeSchema, headingTitle?: string): string {
    const title = headingTitle?.trim() || type.name
    const lines: string[] = [`## ${title}`, '']

    if (type.slots.length === 0) {
        lines.push('- ')
        return lines.join('\n')
    }

    for (const slot of type.slots) {
        const meta = formatSlotDescription(slot)
        if (meta) {
            lines.push(`- **${slot.label}** (${meta})：`)
        } else {
            lines.push(`- **${slot.label}**：`)
        }
    }

    return lines.join('\n')
}
