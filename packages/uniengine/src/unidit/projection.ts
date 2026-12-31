/**
 * UniDit Canonical IR & Bidirectional Projection Engine
 *
 * 严格遵循副作用边界：
 * - 零裸 `node:fs` 导入，纯函数 + 类型契约；
 * - `.ud`（UniDit Canonical Standard Type）保持完全中立，不含任何插件视觉/渲染字段；
 * - 提供 `.ud` <-> `.uat`（UniAnki Template）与 `.ud` <-> `.umt`（UniMap Types Config）双向纯投影与提取函数。
 */
import { checkEntityViews, type EntityView } from '@uni/presentation';
export { checkEntityViews };
import { isBasicType } from '@uni/unidataset/medium';
import type {
  UniditClusterGroup,
  UnionTypeMultiplicity,
  UnionTypeSchema,
  UnionTypeSlot,
  UnionTypeUpsertInput,
} from './types.js';

export const UNIDIT_TYPES_DIR = 'UniDit/types';
export const UNIDIT_CLUSTERS_DIR = 'UniDit/clusters';
export const UNIANKI_TEMPLATES_DIR = 'UniAnki/templates';
export const UNIANKI_PRESETS_DIR = 'UniAnki/presets';
export const UNIMAP_TYPES_FILE = 'UniMap/node-types.umt';

export const RESERVED_SORRY_ROLE = 'sorry';

const DEFAULT_BADGE_PALETTE: readonly string[] = [
  '#3b82f6',
  '#8b5cf6',
  '#10b981',
  '#f59e0b',
  '#06b6d4',
  '#ec4899',
  '#6366f1',
  '#14b8a6',
];

const BUILTIN_BADGE_COLORS: Readonly<Record<string, string>> = {
  concept: '#3b82f6',
  argument: '#8b5cf6',
  'paper-note': '#10b981',
  task: '#f59e0b',
};

const PRIMARY_FRONT_FIELDS = new Set(['title', 'front', 'text', '标题', '正面']);

export const DEFAULT_UNIANKI_TEMPLATE_CSS = [
  '.card {',
  '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
  '  font-size: 16px;',
  '  line-height: 1.6;',
  '  color: var(--vscode-editor-foreground, #1f2937);',
  '  background: var(--vscode-editor-background, transparent);',
  '  padding: 16px;',
  '}',
  '.unianki-type-badge {',
  '  display: inline-block;',
  '  font-size: 11px;',
  '  font-weight: 600;',
  '  letter-spacing: 0.04em;',
  '  text-transform: uppercase;',
  '  opacity: 0.72;',
  '  margin-bottom: 8px;',
  '}',
  '.unianki-title {',
  '  font-size: 20px;',
  '  font-weight: 600;',
  '  margin: 0 0 12px 0;',
  '}',
  '.unianki-slot {',
  '  margin: 10px 0;',
  '  padding: 8px 12px;',
  '  border-left: 3px solid var(--vscode-textLink-foreground, #3b82f6);',
  '  background: var(--vscode-editorWidget-background, rgba(127, 127, 127, 0.08));',
  '}',
  '.unianki-slot-label {',
  '  font-size: 12px;',
  '  font-weight: 600;',
  '  opacity: 0.75;',
  '  margin-bottom: 4px;',
  '}',
].join('\n');

// ---------- Canonical Workspace Artifact Contracts ----------

export type UniditCanonicalTypeSlot = Pick<UnionTypeSlot,
  'role' | 'label' | 'targetType' | 'valueType' | 'multiplicity'>;

export interface UniditCanonicalTypeFile {
  kind: 'unidit.type';
  version: 1;
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UniditCanonicalTypeSlot[];
}

export interface UniditClusterArtifact {
  kind: 'unidit.cluster';
  version: 1;
  id: string;
  exportedAt: number;
  rootKey?: string;
  size?: number;
  members?: UniditClusterGroup['members'];
  clusters?: UniditClusterGroup[];
}

export interface UniAnkiTemplateCardSpec {
  name: string;
  qfmt: string;
  afmt: string;
}

export interface UniAnkiTemplateArtifact {
  kind: 'unianki.template';
  version: 1;
  id: string;
  name: string;
  modelType: 'basic' | 'cloze';
  fields: string[];
  templates: UniAnkiTemplateCardSpec[];
  css: string;
  sourceTypeId?: string;
  /** 用投影后唯一的字段名匹配槽位。仅有基本值约束的模板需要此映射。 */
  sourceSlots?: Array<UniditCanonicalTypeSlot & { field: string }>;
  updatedAt: number;
}

export interface UniAnkiPresetArtifact {
  kind: 'unianki.preset';
  version: 1;
  id: string;
  name: string;
  description?: string;
  defaultTemplateId?: string;
  newCardsPerDay: number;
  maxReviewsPerDay: number;
  desiredRetention: number;
  tags?: string[];
  updatedAt: number;
}

export interface UniMapNodeTypeSlotConfig extends UniditCanonicalTypeSlot {
  color?: string;
}

export interface UniMapNodeTypeConfig {
  id: string;
  name: string;
  description?: string;
  badgeColor?: string;
  edgeStyle?: 'solid' | 'dashed' | 'dotted';
  slots: UniMapNodeTypeSlotConfig[];
  /** Ordered presentation choices. No rendered value, executable template or instance data. */
  entityViews?: EntityView[];
}

export interface UniMapTypesArtifact {
  kind: 'unimap.types';
  version: 1;
  types: UniMapNodeTypeConfig[];
  updatedAt: number;
}

// ---------- RPC Contracts ----------

export interface UniditProjectTypeInput {
  typeId: string;
  target: 'uat' | 'umt';
  writeToWorkspace?: boolean;
}

export interface UniditProjectTypeResult {
  target: 'uat' | 'umt';
  artifact: UniAnkiTemplateArtifact | UniMapNodeTypeConfig;
  filePath?: string;
  synced?: boolean;
}

export interface UniditExtractTypeInput {
  source: 'uat' | 'umt';
  filePath?: string;
  payload?: unknown;
  typeId?: string;
  save?: boolean;
}

export interface UniditExtractTypeResult {
  type: UnionTypeUpsertInput | UnionTypeSchema;
  filePath?: string;
}

export interface UniditExportUdcInput {
  clusterId?: string;
}

export interface UniditExportUdcResult {
  filePath: string;
  cluster: UniditClusterArtifact;
}

export interface UniditUmtResult {
  filePath: string;
  config: UniMapTypesArtifact;
}

export interface UniditUmtSaveInput {
  config: UniMapTypesArtifact;
}

// ---------- Helpers ----------

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickPaletteColor(seed: string): string {
  const builtin = BUILTIN_BADGE_COLORS[seed];
  if (builtin) return builtin;
  return DEFAULT_BADGE_PALETTE[hashString(seed) % DEFAULT_BADGE_PALETTE.length]!;
}

export function slugifyArtifactId(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned && /^[a-z0-9][a-z0-9-]*$/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function deriveRoleFromFieldName(fieldName: string, index: number, seen: Set<string>): string {
  const base = slugifyArtifactId(fieldName, `slot-${index + 1}`);
  let candidate = base === RESERVED_SORRY_ROLE ? `${base}-slot` : base;
  let suffix = 2;
  while (seen.has(candidate) || candidate === RESERVED_SORRY_ROLE) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  seen.add(candidate);
  return candidate;
}

// ---------- Pure Canonical Serialization ----------

function normalizeMultiplicity(raw: unknown): UnionTypeMultiplicity {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'one') return '1';
  if (value === 'many') return '*';
  if (value === '1' || value === '?' || value === '*' || value === '+') return value;
  throw new TypeError(`无效的 multiplicity "${String(raw)}"（仅支持 1 / ? / * / +）`);
}

export function canonicalTypeSlot(slot: UnionTypeSlot): UniditCanonicalTypeSlot {
  const clean: UniditCanonicalTypeSlot = { role: slot.role, label: slot.label };
  if (slot.targetType) clean.targetType = slot.targetType;
  if (slot.valueType !== undefined) {
    if (!isBasicType(slot.valueType)) throw new TypeError(`${slot.role}: 无效的 valueType`);
    clean.valueType = slot.valueType;
  }
  if (slot.multiplicity !== undefined) clean.multiplicity = normalizeMultiplicity(slot.multiplicity);
  return clean;
}

/**
 * 将 UnionTypeSchema / UnionTypeUpsertInput 序列化为严格中立的 `.ud` IR 对象：
 * 剔除所有插件特定字段（如 `ankiProjection`、`slot.ankiField`、画布颜色等）。
 */
export function serializeCanonicalUd(
  schema: Pick<UnionTypeSchema, 'id' | 'name' | 'description' | 'builtin' | 'slots'>
): UniditCanonicalTypeFile {
  const out: UniditCanonicalTypeFile = {
    kind: 'unidit.type',
    version: 1,
    id: schema.id,
    name: schema.name,
    slots: schema.slots.map(canonicalTypeSlot),
  };
  if (schema.description && schema.description.trim()) {
    out.description = schema.description.trim();
  }
  if (schema.builtin) {
    out.builtin = true;
  }
  return out;
}

// ---------- Bidirectional Projections ----------

/**
 * 正向投影：标准 `.ud` 类型 -> UniAnki `.uat` 卡片模板制品
 * - `fields` = `['Title', ...slots.map(s => s.label)]`（去重）
 * - 生成语义清晰、主题中立的 `qfmt` / `afmt` / `css`
 * - 写入 `sourceTypeId: schema.id` 以支持溯源与双向回流
 */
export function projectTypeToUat(
  schema: Pick<UnionTypeSchema, 'id' | 'name' | 'description' | 'slots'>,
  now = Date.now()
): UniAnkiTemplateArtifact {
  const fields: string[] = ['Title'];
  const seenFields = new Set<string>(['Title']);
  const slotFields: Array<{ label: string; fieldName: string; slot: UnionTypeSlot }> = [];

  for (const slot of schema.slots) {
    const rawLabel = (slot.label || slot.role).trim();
    if (!rawLabel) continue;
    let fieldName = rawLabel;
    let suffix = 2;
    while (seenFields.has(fieldName)) {
      fieldName = `${rawLabel} (${suffix})`;
      suffix += 1;
    }
    seenFields.add(fieldName);
    fields.push(fieldName);
    slotFields.push({ label: rawLabel, fieldName, slot });
  }

  const qfmt = [
    `<div class="unianki-type-badge">${escapeHtml(schema.name)}</div>`,
    '<div class="unianki-title">{{Title}}</div>',
  ].join('\n');

  const backBlocks = slotFields.map(({ label, fieldName }) =>
    [
      `{{#${fieldName}}}`,
      '<div class="unianki-slot">',
      `  <div class="unianki-slot-label">${escapeHtml(label)}</div>`,
      `  <div class="unianki-slot-body">{{${fieldName}}}</div>`,
      '</div>',
      `{{/${fieldName}}}`,
    ].join('\n')
  );

  const afmt = ['{{FrontSide}}', '<hr id="answer">', ...backBlocks].join('\n');

  return {
    kind: 'unianki.template',
    version: 1,
    id: slugifyArtifactId(schema.id, 'template'),
    name: schema.name.trim() || schema.id,
    modelType: 'basic',
    fields,
    templates: [
      {
        name: 'Card 1',
        qfmt,
        afmt,
      },
    ],
    css: DEFAULT_UNIANKI_TEMPLATE_CSS,
    sourceTypeId: schema.id,
    ...(schema.slots.some(slot => slot.valueType !== undefined) && {
      sourceSlots: slotFields.map(({ fieldName, slot }) => ({ field: fieldName, ...canonicalTypeSlot(slot) })),
    }),
    updatedAt: now,
  };
}

/**
 * 正向投影：标准 `.ud` 类型 -> UniMap `.umt` 单条节点类型配置
 * - 保留纯语义槽位并附加默认视觉属性（`badgeColor`、`edgeStyle`、槽位 `color`）
 */
export function projectTypeToUmtEntry(
  schema: Pick<UnionTypeSchema, 'id' | 'name' | 'description' | 'slots'>
): UniMapNodeTypeConfig {
  const entry: UniMapNodeTypeConfig = {
    id: schema.id,
    name: schema.name.trim() || schema.id,
    badgeColor: pickPaletteColor(schema.id),
    edgeStyle: 'solid',
    slots: schema.slots.map((slot) => ({
      ...canonicalTypeSlot(slot),
      color: pickPaletteColor(`${schema.id}:${slot.role}`),
    })),
  };
  if (schema.description && schema.description.trim()) {
    entry.description = schema.description.trim();
  }
  return entry;
}

/** 拒绝悬空或重复的映射，避免字段改名或重排后将约束移到另一栏。 */
export function readUatSourceSlots(
  artifact: Pick<UniAnkiTemplateArtifact, 'fields' | 'sourceSlots'>
): NonNullable<UniAnkiTemplateArtifact['sourceSlots']> {
  const { fields, sourceSlots } = artifact;
  if (sourceSlots === undefined) return [];
  if (!Array.isArray(sourceSlots)) throw new TypeError('uat: sourceSlots 必须为数组');
  if (new Set(fields).size !== fields.length) throw new TypeError('uat: sourceSlots 对应的字段名重复');
  const available = new Set(fields.slice(1));
  const seen = new Set<string>();
  return sourceSlots.map(slot => {
    const role = typeof slot?.role === 'string' ? slot.role.trim() : '';
    if (!role || role.toLowerCase() === RESERVED_SORRY_ROLE || seen.has(role) ||
        typeof slot.label !== 'string' || !slot.label.trim()) {
      throw new TypeError('uat: sourceSlots 包含无效的槽位');
    }
    if (!available.delete(slot.field)) throw new TypeError('uat: sourceSlots 包含缺失或重复的字段');
    seen.add(role);
    return { field: slot.field, ...canonicalTypeSlot(slot), role };
  });
}

/**
 * 反向提取：UniAnki `.uat` 卡片模板 -> 中立标准 `.ud` 类型输入
 * - 剔除 `css`、`qfmt`、`afmt`、`modelType` 等 Anki 渲染属性
 * - 从 `fields` 派生中立 `slots`（排除首部标题/正面主字段）
 */
export function extractStandardTypeFromUat(
  uat: UniAnkiTemplateArtifact,
  options?: { typeId?: string }
): UnionTypeUpsertInput {
  if (!uat || typeof uat !== 'object') {
    throw new Error('extractStandardTypeFromUat: uat 必须为对象');
  }
  const rawId =
    (options?.typeId && options.typeId.trim()) ||
    (uat.sourceTypeId && uat.sourceTypeId.trim()) ||
    (uat.id && uat.id.trim()) ||
    (uat.name && uat.name.trim()) ||
    '';
  const id = slugifyArtifactId(rawId, 'anki-type');
  const name = (typeof uat.name === 'string' && uat.name.trim()) || id;

  const rawFields = Array.isArray(uat.fields)
    ? uat.fields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map((f) => f.trim())
    : [];

  let slotFields = rawFields;
  if (rawFields.length > 0) {
    const firstLower = rawFields[0]!.toLowerCase();
    if (PRIMARY_FRONT_FIELDS.has(firstLower)) {
      slotFields = rawFields.slice(1);
    } else if (rawFields.length > 1) {
      slotFields = rawFields.slice(1);
    }
  }

  const sourceSlots = readUatSourceSlots({ fields: rawFields, sourceSlots: uat.sourceSlots });
  const byField = new Map(sourceSlots.map(slot => [slot.field, slot]));
  const seenRoles = new Set(sourceSlots.map(slot => slot.role));
  const slots: UnionTypeSlot[] = slotFields.map((label, idx) => {
    const source = byField.get(label);
    return source ? canonicalTypeSlot(source) : { role: deriveRoleFromFieldName(label, idx, seenRoles), label };
  });

  return {
    id,
    name,
    slots,
  };
}

// Legacy free-form templates may derive roles from labels. Once a schema
// declares primitive types, keep the role mapping stable in both directions.
export function checkTypedUmtSlots(slots: UnionTypeSlot[]): void {
  if (!slots.some(slot => slot?.valueType !== undefined)) return;
  const roles = new Set<string>();
  for (const slot of slots) {
    const role = typeof slot?.role === 'string' ? slot.role.trim() : '';
    if (!role || role.toLowerCase() === RESERVED_SORRY_ROLE || roles.has(role) ||
        typeof slot.label !== 'string' || !slot.label.trim()) {
      throw new TypeError('umt: 类型化槽位必须有标签和唯一的有效角色');
    }
    roles.add(role);
  }
}

/**
 * 反向提取：UniMap `.umt` 节点类型配置 -> 中立标准 `.ud` 类型输入
 * - 剔除 `badgeColor`、`edgeStyle`、槽位 `color` 等画布视觉字段
 * - 完整保留纯语义 `slots`（`role`、`label`、`targetType`、`valueType`、`multiplicity`）
 */
export function extractStandardTypeFromUmt(
  umtEntry: UniMapNodeTypeConfig,
  options?: { typeId?: string }
): UnionTypeUpsertInput {
  if (!umtEntry || typeof umtEntry !== 'object') {
    throw new Error('extractStandardTypeFromUmt: umtEntry 必须为对象');
  }
  const rawId =
    (options?.typeId && options.typeId.trim()) ||
    (umtEntry.id && umtEntry.id.trim()) ||
    (umtEntry.name && umtEntry.name.trim()) ||
    '';
  const id = slugifyArtifactId(rawId, 'unimap-type');
  const name = (typeof umtEntry.name === 'string' && umtEntry.name.trim()) || id;

  const seenRoles = new Set<string>();
  const rawSlots = Array.isArray(umtEntry.slots) ? umtEntry.slots : [];
  checkTypedUmtSlots(rawSlots);
  checkEntityViews(umtEntry.entityViews, rawSlots);
  const slots: UnionTypeSlot[] = [];

  for (let i = 0; i < rawSlots.length; i += 1) {
    const s = rawSlots[i];
    if (!s || typeof s !== 'object') continue;
    const rawRole = typeof s.role === 'string' ? s.role.trim() : '';
    const label = typeof s.label === 'string' ? s.label.trim() : rawRole;
    if (!label) continue;
    const role =
      rawRole && rawRole.toLowerCase() !== RESERVED_SORRY_ROLE && !seenRoles.has(rawRole)
        ? (seenRoles.add(rawRole), rawRole)
        : deriveRoleFromFieldName(label, i, seenRoles);

    const cleanSlot: UnionTypeSlot = { role, label };
    if (s.valueType !== undefined) cleanSlot.valueType = s.valueType;
    if (typeof s.targetType === 'string' && s.targetType.trim()) {
      cleanSlot.targetType = s.targetType.trim();
    }
    if (
      s.valueType !== undefined ||
      s.multiplicity === '1' ||
      s.multiplicity === '?' ||
      s.multiplicity === '*' ||
      s.multiplicity === '+'
    ) {
      cleanSlot.multiplicity = s.multiplicity;
    }
    slots.push(canonicalTypeSlot(cleanSlot));
  }

  const out: UnionTypeUpsertInput = {
    id,
    name,
    slots,
  };
  if (typeof umtEntry.description === 'string' && umtEntry.description.trim()) {
    out.description = umtEntry.description.trim();
  }
  return out;
}
