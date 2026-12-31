/**
 * Shared Type Editor pure domain model, validation, and roundtrip helpers.
 * Zero VS Code runtime dependencies so it can be shared cleanly between
 * `vscode-unidit`, `vscode-union/src/builtins/unidit.ts`, and
 * `vscode-union/src/builtins/unimap.ts`.
 */

import {
  normalizeSlotMultiplicity,
  type UnionTypeAnkiProjection,
  type UnionTypeMultiplicity,
} from './typeHelpers'

export type SharedTypeValueType =
  | 'text'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'date'
  | 'null'

export type SharedSlotInputKind =
  | 'hole'
  | 'value'
  | 'construct'
  | 'ref'
  | 'template'

export interface SharedTypeSlotInput {
  kind: SharedSlotInputKind
  value?: string
  instanceId?: string
  pointerId?: string
}

export interface SharedTypeSlot {
  role: string
  label: string
  targetType?: string
  valueType?: SharedTypeValueType
  multiplicity?: string
  input?: SharedTypeSlotInput
  color?: string
  ankiField?: string
  [key: string]: unknown
}

export interface SharedTypeComponentRef {
  id: string
  version: string
}

export interface SharedEntityView {
  id: string
  label: string
  kind: 'math' | 'markdown' | 'source' | 'table' | 'code'
  role?: string
  language?: string
}

export interface SharedTypeTemplateField {
  role: string
  targetType?: string
  valueType?: SharedTypeValueType
  multiplicity?: string
  input?: SharedTypeSlotInput
}

export interface SharedTypeTemplate {
  version: number
  fields: SharedTypeTemplateField[]
}

export interface SharedTypeSchema {
  id: string
  name: string
  description?: string
  slots: SharedTypeSlot[]
  component?: SharedTypeComponentRef | null
  entityViews?: SharedEntityView[]
  template?: SharedTypeTemplate
  badgeColor?: string
  edgeStyle?: string
  builtIn?: boolean
  builtin?: boolean
  filePath?: string
  ankiProjection?: UnionTypeAnkiProjection
  createdAt?: number
  updatedAt?: number
  [key: string]: unknown
}

export interface SharedTypeInstance {
  id: string
  typeId: string
  valueType?: SharedTypeValueType
  label: string
  reason: string
  preview: string
  shape?: { role: string; targetType?: string; valueType?: string }[]
  pointerId?: string
  suggestions?: Array<
    Pick<SharedTypeSlot, 'role' | 'targetType' | 'valueType' | 'multiplicity'>
  >
}

export interface SharedTypeComponentDescriptor {
  id: string
  version: string
  label: string
  targets: string[]
  reason: string
}

export interface SharedTypeLocalizedError {
  path: string
  slotIndex?: number
  role?: string
  code: string
  message: string
}

export interface SharedTypeValidationResult {
  valid: boolean
  invalid: boolean
  name: string
  component: string
  template: string
  slots: string[]
  errors: SharedTypeLocalizedError[]
}

export type ParsedTypedLiteral =
  | {
      ok: true
      valueType: SharedTypeValueType
      typedValue: string | number | boolean | null
      canonicalText: string
    }
  | {
      ok: false
      code: string
      message: string
    }

const BASIC_VALUE_TYPES = new Set<SharedTypeValueType>([
  'text',
  'integer',
  'number',
  'boolean',
  'date',
  'null',
])

const BUILTIN_TARGET_IDS = new Set<string>([
  '*',
  'none',
  'text',
  'integer',
  'number',
  'real',
  'boolean',
  'date',
  'null',
  'code',
  'table',
  'pointer',
])

export const DEFAULT_SHARED_COMPONENTS: readonly SharedTypeComponentDescriptor[] = [
  { id: 'builtin.record', label: '记录', targets: ['*'], reason: '按字段顺序显示所有内容', version: '1' },
  { id: 'builtin.report', label: '报告', targets: ['*'], reason: '适合组合文字、数值与内容块', version: '1' },
  { id: 'builtin.quiz', label: '问答卡', targets: ['*'], reason: '将提示和答案分开显示', version: '1' },
  { id: 'builtin.table', label: '表格', targets: ['table'], reason: '保留表格行列与顺序', version: '1' },
  { id: 'builtin.code', label: '代码', targets: ['code'], reason: '保留语言、缩进和换行', version: '1' },
].map(item => ({ ...item }))

const TYPE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const LONE_SURROGATE_RE = /[\ud800-\udfff]/u

export function isSharedBasicValueType(raw: unknown): raw is SharedTypeValueType {
  return typeof raw === 'string' && BASIC_VALUE_TYPES.has(raw as SharedTypeValueType)
}

export function normalizeLegacyTargetToValueType(target?: string): SharedTypeValueType | undefined {
  if (!target) return undefined
  if (target === 'real') return 'number'
  if (isSharedBasicValueType(target)) return target
  return undefined
}

/**
 * Strict, zero-coercion literal parser matching `@uni/unidataset/medium` `parseBasic`.
 * Never coerces string `"42"` to integer, `"true"` to boolean, or `""` to explicit-null.
 */
export function parseBasicTypedLiteral(
  valueType: SharedTypeValueType,
  rawText: unknown,
): ParsedTypedLiteral {
  if (typeof rawText !== 'string') {
    return {
      ok: false,
      code: 'COERCION_FORBIDDEN',
      message: `类型 ${valueType} 拒绝非字符串隐式转换，请提供显式文本字面量`,
    }
  }
  if (LONE_SURROGATE_RE.test(rawText) || rawText.includes('\0')) {
    return {
      ok: false,
      code: 'INVALID_TEXT',
      message: '请输入有效的文本（禁止孤立代理项或 NUL 字符）',
    }
  }

  switch (valueType) {
    case 'text':
      return {
        ok: true,
        valueType: 'text',
        typedValue: rawText,
        canonicalText: rawText,
      }
    case 'integer': {
      if (!/^-?(?:0|[1-9]\d*)$/.test(rawText)) {
        return {
          ok: false,
          code: 'INVALID_INTEGER',
          message: '整数格式无效（禁止前导零、小数或隐式转换）',
        }
      }
      const num = Number(rawText)
      if (!Number.isSafeInteger(num)) {
        return {
          ok: false,
          code: 'INTEGER_OUT_OF_RANGE',
          message: '请输入安全范围内的整数',
        }
      }
      const normalized = num === 0 ? 0 : num
      return {
        ok: true,
        valueType: 'integer',
        typedValue: normalized,
        canonicalText: String(normalized),
      }
    }
    case 'number': {
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(rawText)) {
        return {
          ok: false,
          code: 'INVALID_REAL',
          message: '实数格式无效（禁止前导零或隐式转换）',
        }
      }
      const num = Number(rawText)
      const mantissa = rawText.split(/[eE]/)[0] ?? ''
      if (!Number.isFinite(num) || (num === 0 && /[1-9]/.test(mantissa))) {
        return {
          ok: false,
          code: 'REAL_OUT_OF_RANGE',
          message: '请输入有限且不发生下溢清零的实数',
        }
      }
      const normalized = num === 0 ? 0 : num
      return {
        ok: true,
        valueType: 'number',
        typedValue: normalized,
        canonicalText: rawText,
      }
    }
    case 'boolean': {
      if (rawText !== 'true' && rawText !== 'false') {
        return {
          ok: false,
          code: 'INVALID_BOOLEAN',
          message: '布尔值只能是 true 或 false（禁止 1/0/yes 隐式转换）',
        }
      }
      return {
        ok: true,
        valueType: 'boolean',
        typedValue: rawText === 'true',
        canonicalText: rawText,
      }
    }
    case 'date': {
      if (!/^\d{4}-\d\d-\d\d$/.test(rawText) || rawText.startsWith('0000')) {
        return {
          ok: false,
          code: 'INVALID_DATE',
          message: '请输入有效日期（YYYY-MM-DD）',
        }
      }
      const dt = new Date(`${rawText}T00:00:00.000Z`)
      if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== rawText) {
        return {
          ok: false,
          code: 'INVALID_DATE',
          message: '日期不存在，请检查年月日（YYYY-MM-DD）',
        }
      }
      return {
        ok: true,
        valueType: 'date',
        typedValue: rawText,
        canonicalText: rawText,
      }
    }
    case 'null': {
      if (rawText !== 'null') {
        return {
          ok: false,
          code: 'INVALID_EXPLICIT_NULL',
          message: '显式空值只能是 null（禁止空串或 undefined 隐式转换）',
        }
      }
      return {
        ok: true,
        valueType: 'null',
        typedValue: null,
        canonicalText: 'null',
      }
    }
  }
}

/**
 * Validate a native runtime value against an explicit `SharedTypeValueType` without coercion.
 */
export function validateTypedNativeValue(
  valueType: SharedTypeValueType,
  value: unknown,
): { ok: true; value: string | number | boolean | null } | { ok: false; code: string; message: string } {
  switch (valueType) {
    case 'text':
      if (typeof value !== 'string' || LONE_SURROGATE_RE.test(value) || value.includes('\0')) {
        return { ok: false, code: 'TYPE_MISMATCH', message: '期望 text 字符串，禁止非字符串隐式转换' }
      }
      return { ok: true, value }
    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        return { ok: false, code: 'TYPE_MISMATCH', message: '期望安全整数，禁止字符串或浮点数隐式转换' }
      }
      return { ok: true, value: value === 0 ? 0 : value }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, code: 'TYPE_MISMATCH', message: '期望有限实数，禁止字符串或 NaN/Infinity' }
      }
      return { ok: true, value: value === 0 ? 0 : value }
    case 'boolean':
      if (typeof value !== 'boolean') {
        return { ok: false, code: 'TYPE_MISMATCH', message: '期望布尔值 true/false，禁止数值或字符串隐式转换' }
      }
      return { ok: true, value }
    case 'date': {
      const parsed = parseBasicTypedLiteral('date', value)
      if (!parsed.ok) return parsed
      return { ok: true, value: parsed.typedValue }
    }
    case 'null':
      if (value !== null) {
        return { ok: false, code: 'TYPE_MISMATCH', message: '期望显式空值 null，禁止空字符串或 undefined' }
      }
      return { ok: true, value: null }
  }
}

export function isValidPointerRef(rawRef: unknown): rawRef is string {
  if (typeof rawRef !== 'string') return false
  const trimmed = rawRef.trim()
  if (!trimmed || trimmed !== rawRef) return false
  if (trimmed.length > 4096 || /[\s\x00-\x1f\x7f]/.test(trimmed)) return false
  if (trimmed.includes('..')) return false
  if (/^ptr:[a-zA-Z0-9._:/-]+$/.test(trimmed)) return true
  if (/^(?:unimap|onelook|unidataset|unidoc|vault):\/\/[^\s]+$/.test(trimmed)) return true
  // Authorized instance id@revision format (e.g. "M1@1" or encoded pin)
  if (/^[a-zA-Z0-9%._-]+@[a-zA-Z0-9%._-]+$/.test(trimmed)) return true
  return false
}

export function validatePointerInput(
  input: SharedTypeSlotInput,
  slot: Pick<SharedTypeSlot, 'targetType' | 'valueType'>,
  instances?: readonly SharedTypeInstance[],
): { ok: true; refId: string } | { ok: false; code: string; message: string } {
  if (input.kind !== 'ref') {
    return { ok: false, code: 'INVALID_POINTER_KIND', message: '非指针引用输入' }
  }
  if (input.value !== undefined) {
    return { ok: false, code: 'INVALID_POINTER_SHAPE', message: '指针引用字段不可同时携带字面量 value' }
  }
  const refId = input.pointerId ?? input.instanceId
  if (!isValidPointerRef(refId)) {
    return {
      ok: false,
      code: 'INVALID_POINTER',
      message: '无效的指针引用标识（支持 ptr:、vault://、unimap://、unidataset:// 或 instance@rev）',
    }
  }
  if (instances && instances.length > 0) {
    const matched = instances.find(
      item => item.id === refId || item.pointerId === refId,
    )
    if (!matched) {
      return {
        ok: false,
        code: 'UNAUTHORIZED_POINTER',
        message: '请选择当前工作区已授权且兼容目标类型的实例或指针',
      }
    }
    const target = slot.targetType ?? '*'
    if (target !== '*' && target !== 'none' && target !== 'pointer' && matched.typeId !== target) {
      return {
        ok: false,
        code: 'POINTER_TARGET_MISMATCH',
        message: `指针目标类型「${matched.typeId}」与字段要求「${target}」不匹配`,
      }
    }
    if (slot.valueType !== undefined && matched.valueType !== slot.valueType) {
      return {
        ok: false,
        code: 'POINTER_VALUETYPE_MISMATCH',
        message: `指针值类型「${matched.valueType ?? '未约束'}」与字段基本值类型「${slot.valueType}」不匹配`,
      }
    }
  }
  return { ok: true, refId }
}

function deepJsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, idx) => deepJsonEqual(item, b[idx]))
  }
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  const keysA = Object.keys(recA).filter(k => recA[k] !== undefined)
  const keysB = Object.keys(recB).filter(k => recB[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  return keysA.every(k => Object.prototype.hasOwnProperty.call(recB, k) && deepJsonEqual(recA[k], recB[k]))
}

function buildExpectedTemplateFields(
  slots: readonly SharedTypeSlot[],
): SharedTypeTemplateField[] {
  return slots.map(slot => {
    const mult = normalizeSlotMultiplicity(slot.multiplicity) ?? '*'
    const out: SharedTypeTemplateField = {
      role: slot.role,
      targetType: slot.targetType ?? '*',
      multiplicity: mult,
    }
    if (slot.valueType !== undefined) out.valueType = slot.valueType
    if (slot.input !== undefined) out.input = cloneSlotInput(slot.input)
    return out
  })
}

// Recheck untrusted webview submissions before either host sends a save to the gateway.
function validateEntityViews(views: SharedEntityView[] | undefined, roles: Map<string, number>): SharedTypeLocalizedError[] {
  if (views === undefined) return []
  if (!Array.isArray(views) || views.length > 16) {
    return [{ path: 'entityViews', code: 'INVALID_VIEWS', message: '显示方式必须是至多 16 项的列表。' }]
  }
  const ids = new Set<string>()
  const labels = new Set<string>()
  const errors: SharedTypeLocalizedError[] = []
  for (const [index, view] of views.entries()) {
    const fail = (message: string) => errors.push({ path: 'entityViews[' + index + ']', code: 'INVALID_VIEW', message })
    if (!view || typeof view.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(view.id)
      || ids.has(view.id) || Object.keys(view).some(key => !['id', 'label', 'kind', 'role', 'language'].includes(key))) {
      fail('显示方式的配置无效或标识重复。')
      continue
    }
    ids.add(view.id)
    if (typeof view.label !== 'string' || !view.label || view.label !== view.label.trim()
      || /[\0\ud800-\udfff]/u.test(view.label) || [...view.label].length > 48 || labels.has(view.label)) {
      fail('请为每种显示方式填写不同的名称，长度为 1 至 48 个字符。')
    }
    labels.add(view.label)
    if (!['math', 'markdown', 'source', 'table', 'code'].includes(view.kind)) fail('无效的显示格式。')
    if (view.role !== undefined && (typeof view.role !== 'string' || !view.role ||
      view.role.toLowerCase() === 'sorry' || roles.get(view.role) !== 1)) fail('显示方式需要唯一、有效的来源字段。')
    if (view.language !== undefined && (view.kind !== 'code' || typeof view.language !== 'string'
      || !/^[a-zA-Z0-9_+#.-]{1,32}$/.test(view.language))) fail('显示方式的代码语言无效。')
  }
  return errors
}

export function validateSharedTypeEntry(
  entry: SharedTypeSchema,
  options: {
    readonly catalog?: readonly SharedTypeSchema[]
    readonly instances?: readonly SharedTypeInstance[]
    readonly components?: readonly SharedTypeComponentDescriptor[]
  } = {},
): SharedTypeValidationResult {
  const errors: SharedTypeLocalizedError[] = []
  const catalogList = options.catalog ?? []
  const instancesList = options.instances ?? []
  const componentsList = options.components ?? DEFAULT_SHARED_COMPONENTS
  const availableTypes = new Set<string>(BUILTIN_TARGET_IDS)
  for (const t of catalogList) availableTypes.add(t.id)
  if (entry?.id) availableTypes.add(entry.id)
  for (const inst of instancesList) availableTypes.add(inst.typeId)

  let nameError = ''
  if (!entry || typeof entry !== 'object') {
    return {
      valid: false,
      invalid: true,
      name: '无效的类型定义对象',
      component: '',
      template: '',
      slots: [],
      errors: [{ path: 'entry', code: 'INVALID_ENTRY', message: '无效的类型定义对象' }],
    }
  }
  if (!entry.id || typeof entry.id !== 'string' || !TYPE_ID_RE.test(entry.id)) {
    nameError = '类型 ID 无效（仅允许字母、数字、._-）'
    errors.push({ path: 'id', code: 'INVALID_ID', message: nameError })
  }
  if (!entry.name || typeof entry.name !== 'string' || !entry.name.trim()) {
    nameError = nameError || '请填写类型名称。'
    errors.push({ path: 'name', code: 'MISSING_NAME', message: '请填写类型名称。' })
  }

  const roleCounts = new Map<string, number>()
  const slotsArray = Array.isArray(entry.slots) ? entry.slots : []
  if (!Array.isArray(entry.slots)) {
    errors.push({ path: 'slots', code: 'INVALID_SLOTS', message: '字段列表必须为数组' })
  }

  for (const slot of slotsArray) {
    const role = typeof slot?.role === 'string' ? slot.role.trim() : ''
    if (role) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1)
  }

  const slotErrors: string[] = slotsArray.map((slot, index) => {
    const label = typeof slot?.label === 'string' ? slot.label : ''
    const role = typeof slot?.role === 'string' ? slot.role : ''
    const trimmedRole = role.trim()
    const pushErr = (code: string, message: string): string => {
      errors.push({
        path: `slots[${index}]`,
        slotIndex: index,
        role: trimmedRole || undefined,
        code,
        message,
      })
      return message
    }

    if (!label.trim()) return pushErr('MISSING_LABEL', '请填写字段名称。')
    if (!trimmedRole) return pushErr('MISSING_ROLE', '请填写角色标识。')
    if (trimmedRole !== role) return pushErr('WHITESPACE_ROLE', '角色标识首尾不能有空格。')
    if (trimmedRole.toLowerCase() === 'sorry') return pushErr('RESERVED_ROLE', 'sorry 是系统保留的角色标识。')
    if ((roleCounts.get(trimmedRole) ?? 0) > 1) return pushErr('DUPLICATE_ROLE', '角色标识重复，请为每个字段指定不同的标识。')
    if (slot.multiplicity !== undefined && !normalizeSlotMultiplicity(slot.multiplicity)) {
      return pushErr('INVALID_MULTIPLICITY', '字段重数无效，请选择 1、?、+ 或 *')
    }
    if (slot.valueType !== undefined && !isSharedBasicValueType(slot.valueType)) {
      return pushErr('INVALID_VALUE_TYPE', `无效的基本值类型「${String(slot.valueType)}」`)
    }

    const target = slot.targetType ?? '*'
    const priorMatch = catalogList
      .find(t => t.id === entry.id)
      ?.slots.some(s => s.role === trimmedRole && (s.targetType ?? '*') === target)
    if (target && !availableTypes.has(target) && !priorMatch) {
      return pushErr('UNKNOWN_TARGET_TYPE', `目录中没有目标类型「${target}」，请选择已有类型。`)
    }

    const input = slot.input
    if (input !== undefined) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return pushErr('INVALID_INPUT', '字段初始内容格式无效')
      }
      if (input.kind === 'ref') {
        const ptrRes = validatePointerInput(input, slot, instancesList)
        if (!ptrRes.ok) return pushErr(ptrRes.code, ptrRes.message)
      } else if (input.kind === 'template') {
        if (input.value !== undefined || input.instanceId !== undefined || input.pointerId !== undefined) {
          return pushErr('INVALID_TEMPLATE_INPUT', '模板构造不可携带 value 或引用标识')
        }
        const targetEntry = catalogList.find(t => t.id === target)
        if (targetEntry?.template?.version !== 1) {
          return pushErr('MISSING_TARGET_TEMPLATE', '目标类型尚无已保存的模板。')
        }
      } else if (input.kind === 'value') {
        if (input.instanceId !== undefined || input.pointerId !== undefined) {
          return pushErr('INVALID_VALUE_INPUT', '字面量输入不可携带指针引用')
        }
        const effectiveValueType = slot.valueType ?? normalizeLegacyTargetToValueType(target)
        if (!effectiveValueType) {
          return pushErr('UNSUPPORTED_VALUE_INPUT', '此类型不支持直接输入，请选择其他构造方式或指定基本值类型。')
        }
        const parsed = parseBasicTypedLiteral(effectiveValueType, input.value)
        if (!parsed.ok) return pushErr(parsed.code, parsed.message)
      } else if (input.kind === 'hole' || input.kind === 'construct') {
        if (input.value !== undefined || input.instanceId !== undefined || input.pointerId !== undefined) {
          return pushErr('INVALID_INPUT', `${input.kind} 构造方式不可携带字面量或引用`)
        }
      } else {
        return pushErr('UNKNOWN_INPUT_KIND', `未知构造方式：${String((input as { kind?: unknown }).kind)}`)
      }
    }

    return ''
  })

  let componentError = ''
  if (entry.component !== undefined && entry.component !== null) {
    const comp = entry.component
    const known = componentsList.find(c => c.id === comp.id && c.version === comp.version)
    if (!known) {
      componentError = '未知或版本不兼容的显示组件。'
      errors.push({ path: 'component', code: 'UNKNOWN_COMPONENT', message: componentError })
    } else {
      const targets = new Set<string>(['*', entry.id, ...slotsArray.map(s => s.targetType ?? '*')])
      if (!known.targets.some(t => targets.has(t))) {
        componentError = '组件与当前字段不匹配，请重新选择。'
        errors.push({ path: 'component', code: 'COMPONENT_MISMATCH', message: componentError })
      }
    }
  }

  let templateError = ''
  if (entry.template !== undefined) {
    const expectedFields = buildExpectedTemplateFields(slotsArray)
    const priorTemplate = catalogList.find(t => t.id === entry.id)?.template
    if (
      entry.template?.version !== 1 ||
      !Array.isArray(entry.template.fields) ||
      (!deepJsonEqual(entry.template, priorTemplate) &&
        !deepJsonEqual(entry.template, { version: 1, fields: expectedFields }))
    ) {
      templateError = '字段已变更，请重新提取模板。'
      errors.push({ path: 'template', code: 'TEMPLATE_MISMATCH', message: templateError })
    }
  }

  const viewErrors = validateEntityViews(entry.entityViews, roleCounts)
  errors.push(...viewErrors)
  const invalid = Boolean(nameError || componentError || templateError || viewErrors.length || slotErrors.some(Boolean))
  return {
    valid: !invalid,
    invalid,
    name: nameError,
    component: componentError,
    template: templateError,
    slots: slotErrors,
    errors,
  }
}

export function cloneSlotInput(input: SharedTypeSlotInput): SharedTypeSlotInput {
  const out: SharedTypeSlotInput = { kind: input.kind }
  if (input.value !== undefined) out.value = input.value
  if (input.instanceId !== undefined) out.instanceId = input.instanceId
  if (input.pointerId !== undefined) out.pointerId = input.pointerId
  return out
}

export function cloneTypeSchema(entry: SharedTypeSchema): SharedTypeSchema {
  return JSON.parse(JSON.stringify(entry)) as SharedTypeSchema
}

/**
 * Roundtrip normalization preserving all scalar `valueType`s (including explicit `null`),
 * pointer references, composite `component` / `template`, and domain names (e.g. `targetType: 'date'`
 * without inventing `valueType: 'date'`).
 */
export function roundtripTypeEntry(
  entry: SharedTypeSchema,
  options: { readonly normalizeMultiplicities?: boolean } = {},
): SharedTypeSchema {
  const cloned = cloneTypeSchema(entry)
  const slots: SharedTypeSlot[] = (cloned.slots ?? []).map(slot => {
    const next: SharedTypeSlot = { ...slot }
    if (options.normalizeMultiplicities && next.multiplicity !== undefined) {
      const normalized: UnionTypeMultiplicity | undefined = normalizeSlotMultiplicity(next.multiplicity)
      if (normalized) next.multiplicity = normalized
    }
    if (next.valueType === undefined) {
      delete next.valueType
    }
    if (next.input !== undefined) {
      next.input = cloneSlotInput(next.input)
    }
    return next
  })
  cloned.slots = slots
  return cloned
}

export function createSampleSeedCatalog(): SharedTypeSchema[] {
  return [
    {
      id: 'concept',
      name: '概念',
      description: '领域核心概念与定义',
      builtIn: true,
      slots: [
        { role: 'definition', label: '定义', targetType: '*', valueType: 'text', multiplicity: '1' },
        { role: 'example', label: '例子', targetType: 'concept', multiplicity: '*' },
      ],
    },
    {
      id: 'observation',
      name: '实验观测',
      description: '包含文本、整数、实数、布尔、日期、显式空值与指针引用',
      slots: [
        { role: 'title', label: '标题', targetType: '*', valueType: 'text', multiplicity: '1', input: { kind: 'value', value: 'baseline' } },
        { role: 'count', label: '样本数', targetType: '*', valueType: 'integer', multiplicity: '1', input: { kind: 'value', value: '42' } },
        { role: 'ratio', label: '置信度', targetType: '*', valueType: 'number', multiplicity: '1', input: { kind: 'value', value: '0.95' } },
        { role: 'verified', label: '已验证', targetType: '*', valueType: 'boolean', multiplicity: '1', input: { kind: 'value', value: 'true' } },
        { role: 'recorded_on', label: '记录日期', targetType: '*', valueType: 'date', multiplicity: '1', input: { kind: 'value', value: '2026-12-22' } },
        { role: 'nullable_note', label: '显式空备注', targetType: '*', valueType: 'null', multiplicity: '?', input: { kind: 'value', value: 'null' } },
        { role: 'source_ref', label: '来源指针', targetType: 'concept', multiplicity: '?', input: { kind: 'ref', instanceId: 'ptr:vault/concept-1', pointerId: 'ptr:vault/concept-1' } },
      ],
    },
  ]
}
