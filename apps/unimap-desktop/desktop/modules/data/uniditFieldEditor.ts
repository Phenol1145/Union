import type { MindMapDocument, MindMapNode } from '@/types'
import { parseBasic } from '@uni/unidataset/medium'
import {
  BUILTIN_TYPE_SCHEMAS,
  addBlockViaEdgeSlot,
  assignNodeType,
  getEdgeSlotChoices,
  untypeNode,
  type UnionTypeSchema,
} from '@/utils/typedNodes'
import {
  CrossWindowRevisionCoordinator,
  RevisionConflictError,
  type ConflictDraftRecord,
  type RevisionCoordinatorScope,
} from '@/services/offlineMigration'
import { parseRevisionPointerUri } from './revisionPointers'
import type {
  RevisionPointerRef,
  UniditFieldType,
  UniditTypedField,
  UniditTypedFieldRecord,
} from './types'

export class UniditFieldValidationError extends Error {
  readonly code = 'INVALID_FIELD_VALUE'
  readonly fieldType: UniditFieldType

  constructor(fieldType: UniditFieldType, message: string) {
    super(message)
    this.name = 'UniditFieldValidationError'
    this.fieldType = fieldType
  }
}

export class UniditSaveConflictError extends Error {
  readonly code = 'REVISION_CONFLICT'
  readonly baseRevision: number
  readonly currentRevision: number
  readonly preservedDraft: ConflictDraftRecord

  constructor(
    message: string,
    details: {
      readonly baseRevision: number
      readonly currentRevision: number
      readonly preservedDraft: ConflictDraftRecord
    },
  ) {
    super(message)
    this.name = 'UniditSaveConflictError'
    this.baseRevision = details.baseRevision
    this.currentRevision = details.currentRevision
    this.preservedDraft = details.preservedDraft
  }
}

export const UNIDIT_FIELD_TYPES: readonly UniditFieldType[] = [
  'string',
  'int',
  'real',
  'bool',
  'date',
  'null',
  'pointer',
] as const

export const UNIDIT_FIELD_TYPE_LABELS: Readonly<Record<UniditFieldType, string>> = {
  string: '文本 (string)',
  int: '整数 (int)',
  real: '实数 (real)',
  bool: '布尔 (bool)',
  date: '日期 (date)',
  null: '显式空值 (null)',
  pointer: '指针引用 (pointer)',
}

export function parseTypedFieldInput(
  fieldType: UniditFieldType,
  rawInput: string,
): {
  readonly value: string | number | boolean | null
  readonly pointerRef?: RevisionPointerRef
} {
  if (typeof rawInput !== 'string') {
    throw new UniditFieldValidationError(fieldType, '字段输入必须为字符串')
  }

  switch (fieldType) {
    case 'string': {
      if (/[\0\ud800-\udfff]/u.test(rawInput)) {
        throw new UniditFieldValidationError('string', '字符串包含非法控制字符或孤立代理项')
      }
      if (!rawInput.trim()) {
        throw new UniditFieldValidationError('string', '文本字段不能为空白；若需空值请使用 null 类型')
      }
      return { value: rawInput }
    }
    case 'int': {
      try {
        const res = parseBasic('integer', rawInput)
        return { value: res.value }
      } catch {
        throw new UniditFieldValidationError('int', `无效整数 "${rawInput}"（禁止小数点或非安全整数）`)
      }
    }
    case 'real': {
      try {
        const res = parseBasic('number', rawInput)
        return { value: res.value }
      } catch {
        throw new UniditFieldValidationError('real', `无效实数 "${rawInput}"（请输入有限十进制或科学计数法实数）`)
      }
    }
    case 'bool': {
      try {
        const res = parseBasic('boolean', rawInput)
        return { value: res.value }
      } catch {
        throw new UniditFieldValidationError('bool', `无效布尔值 "${rawInput}"（仅接受 true 或 false）`)
      }
    }
    case 'date': {
      try {
        const res = parseBasic('date', rawInput)
        return { value: res.value }
      } catch {
        throw new UniditFieldValidationError('date', `无效日期 "${rawInput}"（需合法 YYYY-MM-DD 公历日期）`)
      }
    }
    case 'null': {
      try {
        parseBasic('null', rawInput)
        return { value: null }
      } catch {
        throw new UniditFieldValidationError('null', '显式空值必须严格填写 null，不能留空')
      }
    }
    case 'pointer': {
      const pointerRef = parseRevisionPointerUri(rawInput)
      if (!pointerRef) {
        throw new UniditFieldValidationError(
          'pointer',
          `无效指针引用 "${rawInput}"（需 unidataset:// / unimap:// / unidoc:// URI，可选 @rev:live 或 @rev:<n>）`,
        )
      }
      return { value: pointerRef.raw, pointerRef }
    }
  }
}

export function createDefaultTypedFieldRecord(
  schema: UnionTypeSchema = BUILTIN_TYPE_SCHEMAS[0],
): UniditTypedFieldRecord {
  return {
    typeId: schema.id,
    typeName: schema.name,
    revision: 1,
    updatedAt: Date.now(),
    fields: [
      {
        role: 'title',
        label: '名称 (string)',
        fieldType: 'string',
        value: '正态分布样本',
        rawInput: '正态分布样本',
        required: true,
      },
      {
        role: 'sampleSize',
        label: '样本数 (int)',
        fieldType: 'int',
        value: 128,
        rawInput: '128',
      },
      {
        role: 'confidence',
        label: '置信度 (real)',
        fieldType: 'real',
        value: 0.95,
        rawInput: '0.95',
      },
      {
        role: 'verified',
        label: '已核对 (bool)',
        fieldType: 'bool',
        value: true,
        rawInput: 'true',
      },
      {
        role: 'observedOn',
        label: '观测日期 (date)',
        fieldType: 'date',
        value: '2026-12-22',
        rawInput: '2026-12-22',
      },
      {
        role: 'residual',
        label: '显式空值 (null)',
        fieldType: 'null',
        value: null,
        rawInput: 'null',
      },
      {
        role: 'sourceRef',
        label: '来源指针 (pointer)',
        fieldType: 'pointer',
        value: 'unidataset://tables/union-sample-table#cell=sample-row-1:sample-col-formula@rev:live',
        rawInput: 'unidataset://tables/union-sample-table#cell=sample-row-1:sample-col-formula@rev:live',
        pointerRef: parseRevisionPointerUri(
          'unidataset://tables/union-sample-table#cell=sample-row-1:sample-col-formula@rev:live',
        )!,
      },
    ],
  }
}

export class UniditSharedTypeSession {
  private schemas = new Map<string, UnionTypeSchema>()
  private records = new Map<string, UniditTypedFieldRecord>()
  private readonly coordinator: CrossWindowRevisionCoordinator
  private readonly scope?: RevisionCoordinatorScope

  constructor(options: {
    readonly coordinator?: CrossWindowRevisionCoordinator
    readonly scope?: RevisionCoordinatorScope
    readonly initialSchemas?: readonly UnionTypeSchema[]
    readonly initialRecord?: UniditTypedFieldRecord
  } = {}) {
    this.coordinator = options.coordinator ?? new CrossWindowRevisionCoordinator({ enableBroadcast: false })
    this.scope = options.scope
    for (const s of options.initialSchemas ?? BUILTIN_TYPE_SCHEMAS) {
      this.schemas.set(s.id, JSON.parse(JSON.stringify(s)) as UnionTypeSchema)
    }
    const first = this.listSchemas()[0]
    if (first) {
      const def = options.initialRecord ?? createDefaultTypedFieldRecord(first)
      this.records.set(def.typeId, def)
    }
  }

  listSchemas(): UnionTypeSchema[] {
    return Array.from(this.schemas.values()).map(s => JSON.parse(JSON.stringify(s)) as UnionTypeSchema)
  }

  getSchema(typeId: string): UnionTypeSchema | undefined {
    const hit = this.schemas.get(typeId)
    return hit ? (JSON.parse(JSON.stringify(hit)) as UnionTypeSchema) : undefined
  }

  getRecord(typeId: string): UniditTypedFieldRecord {
    const existing = this.records.get(typeId)
    if (existing) return JSON.parse(JSON.stringify(existing)) as UniditTypedFieldRecord
    const schema = this.schemas.get(typeId) ?? BUILTIN_TYPE_SCHEMAS[0]
    const created = createDefaultTypedFieldRecord(schema)
    const normalized: UniditTypedFieldRecord = {
      ...created,
      typeId: schema.id,
      typeName: schema.name,
    }
    this.records.set(schema.id, normalized)
    return JSON.parse(JSON.stringify(normalized)) as UniditTypedFieldRecord
  }

  updateField(
    typeId: string,
    role: string,
    fieldType: UniditFieldType,
    rawInput: string,
  ): UniditTypedFieldRecord {
    const parsed = parseTypedFieldInput(fieldType, rawInput)
    const current = this.getRecord(typeId)
    const nextFields: UniditTypedField[] = current.fields.map(f =>
      f.role === role
        ? {
            ...f,
            fieldType,
            value: parsed.value,
            rawInput,
            ...(parsed.pointerRef ? { pointerRef: parsed.pointerRef } : { pointerRef: undefined }),
          }
        : f,
    )
    if (!nextFields.some(f => f.role === role)) {
      nextFields.push({
        role,
        label: role,
        fieldType,
        value: parsed.value,
        rawInput,
        ...(parsed.pointerRef ? { pointerRef: parsed.pointerRef } : {}),
      })
    }
    const updated: UniditTypedFieldRecord = {
      ...current,
      fields: nextFields,
      updatedAt: Date.now(),
    }
    this.records.set(typeId, updated)
    return JSON.parse(JSON.stringify(updated)) as UniditTypedFieldRecord
  }

  private recordAsCoordinatorDoc(record: UniditTypedFieldRecord): MindMapDocument {
    return {
      id: `unidit:${record.typeId}`,
      name: record.typeName,
      type: 'mindmap',
      root: {
        id: `unidit-root-${record.typeId}`,
        text: record.typeName,
        isExpanded: true,
        children: record.fields.map(f => ({
          id: `field-${f.role}`,
          text: `${f.role}:${f.fieldType}=${f.rawInput}`,
          isExpanded: true,
          children: [],
        })),
      },
      layout: 'mind',
      theme: 'light',
      createdAt: record.updatedAt,
      updatedAt: record.updatedAt,
      version: String(record.revision),
    }
  }

  loadIntoCoordinator(typeId: string): UniditTypedFieldRecord {
    const rec = this.getRecord(typeId)
    this.coordinator.recordLoad(this.recordAsCoordinatorDoc(rec), this.scope)
    return rec
  }

  async saveRecord(
    draftRecord: UniditTypedFieldRecord,
    options: {
      readonly expectedRevision: number
      readonly overwriteRevision?: number
      readonly remoteWrite?: (record: UniditTypedFieldRecord) => Promise<void>
    },
  ): Promise<UniditTypedFieldRecord> {
    // Re-validate all typed fields strictly before saving
    for (const field of draftRecord.fields) {
      parseTypedFieldInput(field.fieldType, field.rawInput)
    }

    const current = this.records.get(draftRecord.typeId)
    const currentRev = current?.revision ?? 1
    const checkRev = options.overwriteRevision ?? options.expectedRevision

    if (currentRev !== checkRev) {
      const preserved = this.coordinator.preserveDraft(this.recordAsCoordinatorDoc(draftRecord), {
        baseRevision: checkRev,
        currentRevision: currentRev,
        status: 'conflict',
        reason: `UniDit 类型记录修订冲突（预期 @rev:${checkRev}，当前 @rev:${currentRev}），已保留草稿`,
        scope: this.scope,
      })
      throw new UniditSaveConflictError(
        `类型 ${draftRecord.typeName} 已被其他会话修改（当前 @rev:${currentRev}，预期 @rev:${checkRev}）`,
        {
          baseRevision: checkRev,
          currentRevision: currentRev,
          preservedDraft: preserved,
        },
      )
    }

    const committed: UniditTypedFieldRecord = {
      ...JSON.parse(JSON.stringify(draftRecord)) as UniditTypedFieldRecord,
      revision: currentRev + 1,
      updatedAt: Date.now(),
    }

    try {
      await this.coordinator.saveWithConflictCheck(
        this.recordAsCoordinatorDoc(committed),
        async () => {
          if (options.remoteWrite) {
            await options.remoteWrite(committed)
          }
          this.records.set(committed.typeId, committed)
        },
        {
          overwriteRevision: options.overwriteRevision !== undefined
            ? this.coordinator.getSharedRevision(`unidit:${committed.typeId}`, this.scope)?.revision
            : undefined,
          scope: this.scope,
        },
      )
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        throw new UniditSaveConflictError(err.message, {
          baseRevision: err.baseRevision,
          currentRevision: err.currentRevision,
          preservedDraft: err.preservedDraft,
        })
      }
      throw err
    }

    return JSON.parse(JSON.stringify(committed)) as UniditTypedFieldRecord
  }

  getPreservedDraft(typeId: string): ConflictDraftRecord | null {
    return this.coordinator.getPreservedDraft(`unidit:${typeId}`, this.scope)
  }

  bindMapNodeToType(node: MindMapNode, typeId: string): {
    readonly wrappedCount: number
    readonly createdEdgeCount: number
  } {
    const schema = this.schemas.get(typeId)
    if (!schema) {
      throw new Error(`未找到 UniDit 类型定义: ${typeId}`)
    }
    const res = assignNodeType(node, schema)
    return {
      wrappedCount: res.wrappedCount,
      createdEdgeCount: res.createdEdgeCount,
    }
  }

  untypeMapNode(node: MindMapNode) {
    return untypeNode(node)
  }

  addSlotChildToNode(
    node: MindMapNode,
    slotRole: string,
    blockText: string,
  ) {
    const choices = getEdgeSlotChoices(node, this.listSchemas())
    const choice = choices.find(c => c.role === slotRole)
    if (!choice) {
      throw new Error(`类型槽位不存在: ${slotRole}`)
    }
    return addBlockViaEdgeSlot(node, choice, this.listSchemas(), { blockText })
  }
}
