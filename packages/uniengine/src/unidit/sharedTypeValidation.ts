import { isDeepStrictEqual as equal } from 'node:util';
import { isBasicType, parseBasic, readMedium } from '@uni/unidataset/medium';
import { freezeSelection, type Scope, type SelectionGrant } from '../gateway/typedSelection.js';
import { proposeType } from './abstract.js';
import { checkEntityViews, type UniMapNodeTypeConfig } from './projection.js';
import { UNION_TYPE_ID_RE } from './typeRegistry.js';
import type { UnionTypeSlot, UnionTypeUpsertInput } from './types.js';

type Input = { kind: 'hole' | 'construct' | 'template' | 'ref' | 'value'; value?: string; instanceId?: string };
type Slot = UnionTypeSlot & { input?: Input; color?: string };
type TemplateField = Pick<Slot, 'role' | 'targetType' | 'valueType' | 'multiplicity' | 'input'>;
export type EditorType = Omit<UnionTypeUpsertInput, 'slots'> & {
  slots: Slot[];
  entityViews?: UniMapNodeTypeConfig['entityViews'];
  component?: { id: string; version: string } | null;
  template?: { version: 1; fields: TemplateField[] };
};
export type EditorScope = Omit<Scope, 'grants'> & { grants: readonly (SelectionGrant & { label?: string })[] };

const scalars = new Set(['text', 'number', 'real', 'integer', 'date', 'boolean', 'null']);
const targets = new Set([...scalars, 'table', 'code', '*', 'none']);
export const present = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && !/[\0\uD800-\uDFFF]/u.test(value);

export function count(raw: unknown) {
  if (raw === 'one') return '1';
  if (raw === 'many') return '*';
  if (raw === undefined || raw === '1' || raw === '?' || raw === '+' || raw === '*') return raw;
  throw new Error('无效的字段数量');
}

/** Preserve raw legacy spellings for the files. Normalize them only in the editing model. */
export function validateShape(type: EditorType) {
  if (!present(type?.id) || !UNION_TYPE_ID_RE.test(type.id) || !present(type.name) ||
      (type.description !== undefined && typeof type.description !== 'string') || !Array.isArray(type.slots)) {
    throw new Error('无效的类型、名称或字段列表');
  }
  const roles = new Set<string>();
  for (const slot of type.slots) {
    if (!present(slot?.role) || slot.role !== slot.role.trim() || slot.role.toLowerCase() === 'sorry' ||
        roles.has(slot.role) || !present(slot.label) ||
        (slot.targetType !== undefined && !present(slot.targetType))) throw new Error('无效或重复的字段角色');
    roles.add(slot.role);
    if (slot.valueType !== undefined && !isBasicType(slot.valueType)) throw new Error('无效的字段 valueType');
    count(slot.multiplicity);
  }
  checkEntityViews(type.entityViews, type.slots);
}

type Instance = {
  id: string; label: string; typeId: string; preview: string; reason: string;
  valueType?: Slot['valueType'];
  suggestions?: TemplateField[];
  shape?: { role: string; targetType?: string; valueType?: string }[];
};

/** Only the trusted host issues grants. Do not query a graph or accept a scope from the RPC client. */
export function instancesFor(workspace: string, scope?: EditorScope): Instance[] {
  const visible: Instance[] = [];
  const seen = new Set<string>();
  if (!scope) return visible;
  for (const grant of scope.grants) {
    const { origin, schema } = grant;
    if (grant.operation !== 'read' || !('target' in origin) || origin.selection.kind !== 'object' ||
        origin.target.workspace !== workspace || schema.workspace !== workspace) continue;
    try {
      const pin = origin.target;
      const id = encodeURIComponent(pin.id) + '@' + encodeURIComponent(pin.revision);
      if (seen.has(id)) continue;
      const snapshot = freezeSelection(origin, scope);
      if (snapshot.dependencies.some(p => p.workspace !== workspace)) continue;
      const item: Instance = {
        id,
        label: grant.label || pin.id, typeId: schema.id,
        ...(snapshot.content.kind === 'value' && { valueType: snapshot.content.type }),
        preview: JSON.stringify(snapshot.content, (key, value) => key === 'workspace' ? undefined : value).slice(0, 1024),
        reason: '已授权的 ' + schema.id + ' @' + schema.revision + '，实例修订 ' + pin.revision,
      };
      // Only summarize complete authorized records. Never infer a shape from a truncated preview.
      if (snapshot.content.kind === 'record' && snapshot.content.fields.length <= 4096) {
        item.shape = snapshot.content.fields.map(({ roleId, input }) => ({
          role: roleId,
          ...(input.kind === 'value' && { valueType: input.type }),
          ...(input.kind === 'record' && { targetType: input.schema.id }),
          ...(input.kind === 'block' && { targetType: input.block.kind }),
        }));
      }
      if (schema.id === 'Torsion' && schema.revision === '1') {
        item.suggestions = proposeType([snapshot]).roles.map(({ roleId, samples, optional }) => {
          const value = samples[0][0];
          return {
            role: roleId, targetType: '*',
            ...(value && 'kind' in value && value.kind === 'value' && { valueType: value.type }),
            multiplicity: samples.some(s => s.length > 1) ? optional ? '*' : '+' : optional ? '?' : '1',
          };
        });
      }
      seen.add(id);
      visible.push(item);
    } catch { /* A missing, changed or denied selection contributes no candidate or label. */ }
  }
  try { return scope.currentGeneration() === scope.generation ? visible : []; }
  catch { return []; }
}

function checkInput(input: Input, target: string, valueType: Slot['valueType'], types: EditorType[], instances: Instance[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的字段输入');
  if (input.kind === 'ref' && input.value === undefined && instances.some(i =>
    i.id === input.instanceId && (target === '*' || target === 'none' || i.typeId === target) &&
    (valueType === undefined || i.valueType === valueType))) return;
  if (input.instanceId === undefined && input.value === undefined) {
    if (input.kind === 'construct' || input.kind === 'hole') return;
    if (input.kind === 'template' && types.some(t => t.id === target && t.template?.version === 1)) return;
  }
  if (input.kind === 'value' && input.instanceId === undefined && typeof input.value === 'string' && valueType) {
    parseBasic(valueType, input.value);
    return;
  }
  // Earlier editor versions encoded the scalar constraint in targetType.
  if (input.kind === 'value' && input.instanceId === undefined && typeof input.value === 'string' && scalars.has(target)) {
    const type = target === 'real' ? 'number' : target;
    const raw = input.value;
    let value: string | number | boolean | null = raw;
    if (type === 'integer' && /^[+-]?\d+$/.test(raw)) value = Number(raw);
    if (type === 'number' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) value = Number(raw);
    if (type === 'boolean' && (raw === 'true' || raw === 'false')) value = raw === 'true';
    if (type === 'null' && raw === 'null') value = null;
    readMedium({ v: 1, kind: 'value', type, value });
    return;
  }
  throw new Error('无效或未获授权的字段输入');
}

export function checkEditorType(type: EditorType, old: EditorType | undefined, types: EditorType[], instances: Instance[]) {
  validateShape(type);
  const component = type.component;
  const known = ['builtin.table', 'builtin.code'];
  if (component != null && (known.includes(component.id) || !equal(component, old?.component))) {
    const allowed = ['builtin.record', 'builtin.quiz', 'builtin.report'];
    for (const block of ['table', 'code']) {
      if (type.id === block || type.slots.some(s => s.targetType === block)) allowed.push('builtin.' + block);
    }
    if (component?.version !== '1' || !allowed.includes(component.id)) throw new Error('无效或不兼容的组件版本');
  }
  for (const slot of type.slots) {
    const target = slot.targetType ?? '*';
    const original = old?.slots.find(s => s.role === slot.role);
    if (!targets.has(target) && target !== type.id && target !== original?.targetType &&
        !types.some(t => t.id === target) && !instances.some(i => i.typeId === target)) {
      throw new Error('无效的目标类型');
    }
    if (slot.input !== undefined) checkInput(slot.input, target, slot.valueType, types, instances);
  }
  const template = type.template;
  if (template !== undefined && !equal(template, old?.template)) {
    if (template?.version !== 1 || !Array.isArray(template.fields) || template.fields.length !== type.slots.length) {
      throw new Error('无效的模板版本或字段列表');
    }
    for (const [index, field] of template.fields.entries()) {
      const slot = type.slots[index];
      if (field?.role !== slot.role || field.targetType !== (slot.targetType ?? '*') || field.valueType !== slot.valueType ||
          count(field.multiplicity) !== (count(slot.multiplicity) ?? '*')) throw new Error('模板与当前字段不一致');
      if (!equal(field.input, slot.input)) throw new Error('模板初始输入与当前字段不一致');
    }
  }
}
