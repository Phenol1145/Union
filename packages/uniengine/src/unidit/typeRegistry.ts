/**
 * UniDit Union Type & Template Registry (`unidit_types`)
 *
 * 集中式模板与类型中枢：
 * - 零裸 `node:fs` 导入；全部持久化经 `DbKernel`（`unidit_types` / `unidit_type_meta`）完成；
 * - 首次初始化自动幂等注入 4 套通用内置模板（`concept` / `argument` / `paper-note` / `task`），
 *   并记录 `builtins_seeded = '1'`，避免用户主动删除内置模板后在重启时被重新注入；
 * - 保留 `'sorry'` 作为全局隐式逃生边角色，禁止在任何模板中显式声明；
 * - 支持全量类型（含内置与自定义模板）的检索、结构化 CRUD、删除以及按需恢复缺失内置模板。
 */
import { isDeepStrictEqual as equal } from 'node:util';
import type { TypedRollout } from './typedRollout.js';
import type { Evidence } from '@uni/type-kernel';
import { readBasic, type Medium, type Pin, type Snapshot } from '@uni/unidataset/medium';
import type { EngineKernels, TypedGraph } from '../kernels/index.js';
import type { IDbKernel } from '../kernels/db/index.js';
import { proposeType, replayCases, type Choices, type Proposal } from './abstract.js';
import { expectedEvidence, fail } from './construction.js';
import { UNIDIT_TYPES_DIR, canonicalTypeSlot, serializeCanonicalUd } from './projection.js';
import type {
  UniditDeleteTypeResult,
  UniditResetBuiltinTypesResult,
  UnionTypeAnkiProjection,
  UnionTypeInstance,
  UnionTypeSchema,
  UnionTypeSlot,
  UnionTypeSlotValue,
  UnionTypeUpsertInput,
} from './types.js';

export const SORRY_SLOT_ROLE = 'sorry';
export const UNION_TYPE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

const CREATE_UNIDIT_TYPES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS unidit_types (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  builtin INTEGER NOT NULL DEFAULT 0,
  slots_json TEXT NOT NULL,
  anki_projection_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)
`;

const CREATE_UNIDIT_TYPES_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_unidit_types_updated ON unidit_types(updated_at DESC)
`;

const CREATE_UNIDIT_TYPE_META_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS unidit_type_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)
`;

const META_KEY_BUILTINS_SEEDED = 'builtins_seeded';

interface RawTypeRow {
  id: string;
  name: string;
  description: string | null;
  builtin: number;
  slots_json: string;
  anki_projection_json: string | null;
  created_at: number;
  updated_at: number;
}

export const BUILTIN_UNION_TYPES: readonly UnionTypeUpsertInput[] = [
  {
    id: 'concept',
    name: '概念',
    description: '通用知识概念模板，包含定义、例子、反例与前置概念',
    builtin: true,
    slots: [
      { role: 'definition', label: '定义', ankiField: 'Back' },
      { role: 'example', label: '例子', ankiField: 'Example' },
      { role: 'counterexample', label: '反例' },
      { role: 'prerequisite', label: '前置概念', targetType: 'concept' },
    ],
  },
  {
    id: 'argument',
    name: '论证',
    description: '结构化论证模板，包含论点、前提、证据与反驳',
    builtin: true,
    slots: [
      { role: 'claim', label: '论点', multiplicity: '1' },
      { role: 'premise', label: '前提', multiplicity: '*' },
      { role: 'evidence', label: '证据', multiplicity: '*' },
      { role: 'rebuttal', label: '反驳', multiplicity: '*' },
    ],
  },
  {
    id: 'paper-note',
    name: '文献笔记',
    description: '学术文献精读模板，涵盖问题、方法、结论与局限',
    builtin: true,
    slots: [
      { role: 'problem', label: '问题', multiplicity: '1' },
      { role: 'method', label: '方法', multiplicity: '1' },
      { role: 'finding', label: '结论', multiplicity: '*' },
      { role: 'limitation', label: '局限', multiplicity: '*' },
    ],
  },
  {
    id: 'task',
    name: '任务分解',
    description: '可执行任务拆解模板，涵盖目标、子任务、阻塞与产出',
    builtin: true,
    slots: [
      { role: 'goal', label: '目标', multiplicity: '1' },
      { role: 'subtask', label: '子任务', targetType: 'task', multiplicity: '*' },
      { role: 'blocker', label: '阻塞', multiplicity: '*' },
      { role: 'deliverable', label: '产出', multiplicity: '*' },
    ],
  },
];

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateAndNormalizeSlots(rawSlots: unknown): UnionTypeSlot[] {
  if (!Array.isArray(rawSlots)) {
    throw new Error('upsertType: slots 必须为数组');
  }
  const seenRoles = new Set<string>();
  const normalized: UnionTypeSlot[] = [];

  for (let i = 0; i < rawSlots.length; i += 1) {
    const item = rawSlots[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`upsertType: slots[${i}] 必须为对象`);
    }
    const raw = item as Partial<UnionTypeSlot>;
    const role = typeof raw.role === 'string' ? raw.role.trim() : '';
    if (!role) {
      throw new Error(`upsertType: slots[${i}].role 不能为空`);
    }
    if (role.toLowerCase() === SORRY_SLOT_ROLE) {
      throw new Error(
        `upsertType: 槽位角色 "${SORRY_SLOT_ROLE}" 为系统保留隐式逃生边，不能显式声明`
      );
    }
    if (seenRoles.has(role)) {
      throw new Error(`upsertType: 槽位角色 "${role}" 重复`);
    }
    seenRoles.add(role);

    const label = typeof raw.label === 'string' ? raw.label.trim() : '';
    if (!label) {
      throw new Error(`upsertType: slots[${i}].label 不能为空`);
    }

    const slot: UnionTypeSlot = canonicalTypeSlot({
      role,
      label,
      targetType: normalizeOptionalString(raw.targetType),
      valueType: raw.valueType,
      multiplicity: raw.multiplicity,
    });

    const ankiField = normalizeOptionalString(raw.ankiField);
    if (ankiField !== undefined) {
      slot.ankiField = ankiField;
    }

    normalized.push(slot);
  }

  return normalized;
}

function normalizeAnkiProjection(raw: unknown): UnionTypeAnkiProjection | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('upsertType: ankiProjection 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const out: UnionTypeAnkiProjection = {};
  const modelName = normalizeOptionalString(obj.modelName);
  const frontTemplate = normalizeOptionalString(obj.frontTemplate);
  const backTemplate = normalizeOptionalString(obj.backTemplate);
  if (modelName !== undefined) out.modelName = modelName;
  if (frontTemplate !== undefined) out.frontTemplate = frontTemplate;
  if (backTemplate !== undefined) out.backTemplate = backTemplate;
  return Object.keys(out).length > 0 ? out : undefined;
}

export class UniditTypeRegistry {
  readonly #writer?: symbol;
  constructor(private readonly kernels: EngineKernels, private readonly rollout?: TypedRollout, writer?: symbol) {
    this.#writer = writer;
    this.ensureSchema();
    if (!rollout) this.seedBuiltins();
  }

  private ensureSchema(): void {
    this.kernels.db.sqlExec(CREATE_UNIDIT_TYPES_TABLE_SQL);
    this.kernels.db.sqlExec(CREATE_UNIDIT_TYPES_INDEX_SQL);
    this.kernels.db.sqlExec(CREATE_UNIDIT_TYPE_META_TABLE_SQL);
  }

  private getMetaValue(key: string): string | null {
    const rows = this.kernels.db.sqlQuery<{ value: string }>(
      'SELECT value FROM unidit_type_meta WHERE key = ?',
      [key]
    );
    return rows.length > 0 ? rows[0].value : null;
  }

  private setMetaValue(key: string, value: string): void {
    this.kernels.db.sqlExec(
      'INSERT OR REPLACE INTO unidit_type_meta (key, value) VALUES (?, ?)',
      [key, value]
    );
  }

  private seedBuiltins(): void {
    if (this.getMetaValue(META_KEY_BUILTINS_SEEDED) === '1') {
      return;
    }
    const now = Date.now();
    this.kernels.db.transaction(() => {
      for (const spec of BUILTIN_UNION_TYPES) {
        const existing = this.kernels.db.sqlQuery<{ id: string }>(
          'SELECT id FROM unidit_types WHERE id = ?',
          [spec.id]
        );
        if (existing.length > 0) continue;
        this.kernels.db.sqlExec(
          `INSERT INTO unidit_types (
            id, name, description, builtin, slots_json, anki_projection_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            spec.id,
            spec.name,
            spec.description ?? null,
            1,
            JSON.stringify(spec.slots),
            spec.ankiProjection ? JSON.stringify(spec.ankiProjection) : null,
            now,
            now,
          ]
        );
      }
      this.setMetaValue(META_KEY_BUILTINS_SEEDED, '1');
    });
  }

  public resetBuiltinTypes(): UniditResetBuiltinTypesResult {
    this.rollout?.rejectLegacyWrite();
    const now = Date.now();
    const restoredIds = this.kernels.db.transaction(() => {
      const inserted: string[] = [];
      for (const spec of BUILTIN_UNION_TYPES) {
        const existing = this.kernels.db.sqlQuery<{ id: string }>(
          'SELECT id FROM unidit_types WHERE id = ?',
          [spec.id]
        );
        if (existing.length > 0) continue;
        this.kernels.db.sqlExec(
          `INSERT INTO unidit_types (
            id, name, description, builtin, slots_json, anki_projection_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            spec.id,
            spec.name,
            spec.description ?? null,
            1,
            JSON.stringify(spec.slots),
            spec.ankiProjection ? JSON.stringify(spec.ankiProjection) : null,
            now,
            now,
          ]
        );
        inserted.push(spec.id);
      }
      this.setMetaValue(META_KEY_BUILTINS_SEEDED, '1');
      return inserted;
    });

    const restored: UnionTypeSchema[] = [];
    for (const id of restoredIds) {
      const schema = this.getType(id);
      if (schema) {
        this.writeUdFile(schema);
        restored.push(schema);
      }
    }
    return {
      restored,
      total: this.listTypes().length,
    };
  }

  public getUdRelPath(id: string): string {
    return `${UNIDIT_TYPES_DIR}/${id}.ud`;
  }

  /** 将单个类型以严格中立的 `.ud` 纯 JSON IR 写入 `<workspaceRoot>/UniDit/types/<id>.ud` */
  public writeUdFile(schema: UnionTypeSchema): string {
    this.rollout?.rejectLegacyWrite();
    const relPath = this.getUdRelPath(schema.id);
    const canonical = serializeCanonicalUd(schema);
    this.kernels.vault.writeTextAtomic(relPath, `${JSON.stringify(canonical, null, 2)}\n`);
    return relPath;
  }

  /** 将当前注册表内所有类型同步写入 `<workspaceRoot>/UniDit/types/<id>.ud` */
  public syncAllUdFiles(): string[] {
    this.rollout?.rejectLegacyWrite();
    const written: string[] = [];
    for (const schema of this.listTypes()) {
      written.push(this.writeUdFile(schema));
    }
    return written;
  }

  private mapRow(row: RawTypeRow, strict = false): UnionTypeSchema {
    let slots: UnionTypeSlot[];
    try {
      const raw = JSON.parse(row.slots_json);
      // Validate persisted constraints without dropping private fields or reordering
      // keys included in existing editor revision hashes.
      slots = validateAndNormalizeSlots(raw).map((slot, index) => ({ ...raw[index], ...slot }));
    } catch (cause) {
      throw new Error(`类型 ${row.id} 的槽位定义损坏`, { cause });
    }
    const schema: UnionTypeSchema = {
      id: row.id,
      name: row.name,
      builtin: row.builtin === 1,
      slots,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (row.description !== null && row.description !== undefined && row.description !== '') {
      schema.description = row.description;
    }
    if (row.anki_projection_json !== null) {
      const parsed = strict ? JSON.parse(row.anki_projection_json) :
        parseJsonSafe<UnionTypeAnkiProjection | undefined>(row.anki_projection_json, undefined);
      if (strict && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
        throw new Error('无效的卡片投影');
      }
      if (parsed && Object.keys(parsed).length > 0) {
        schema.ankiProjection = parsed;
      }
    }
    return schema;
  }

  /** Keep invalid rows distinguishable from valid empty definitions for editor conflict detection. */
  public editorRows() {
    const rows = this.kernels.db.sqlQuery<RawTypeRow>('SELECT * FROM unidit_types ORDER BY builtin DESC, id ASC');
    return rows.map(row => {
      try { return { id: row.id, schema: this.mapRow(row, true) }; }
      catch { return { id: row.id, schema: null }; }
    });
  }

  public listTypes(query?: string): UnionTypeSchema[] {
    const rows = this.kernels.db.sqlQuery<RawTypeRow>(
      'SELECT * FROM unidit_types ORDER BY builtin DESC, id ASC'
    );
    const all = rows.map((row) => this.mapRow(row));
    const q = normalizeOptionalString(query)?.toLowerCase();
    if (!q) return all;

    return all.filter((item) => {
      if (item.id.toLowerCase().includes(q)) return true;
      if (item.name.toLowerCase().includes(q)) return true;
      if (item.description && item.description.toLowerCase().includes(q)) return true;
      return item.slots.some(
        (s) => s.role.toLowerCase().includes(q) || s.label.toLowerCase().includes(q)
      );
    });
  }

  public getType(id: string): UnionTypeSchema | null {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) return null;
    const rows = this.kernels.db.sqlQuery<RawTypeRow>(
      'SELECT * FROM unidit_types WHERE id = ?',
      [normalizedId]
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  /**
   * 校验一组已选的基本值。一个条目对应一次出现，缺省重数按 * 处理。
   * typeId 只标明值所属的子块类型。这里不读取子块或验证整个子树。
   */
  public validateInstance(typeId: string, slots: readonly UnionTypeSlotValue[]): UnionTypeInstance {
    const schema = this.getType(typeId);
    if (!schema) throw new Error(`validateInstance: 类型不存在 (${typeId})`);
    if (!Array.isArray(slots)) throw new TypeError('validateInstance: slots 必须为数组');
    const byRole = new Map(schema.slots.map(slot => [slot.role, slot]));
    const counts = new Map<string, number>();
    const values: UnionTypeSlotValue[] = [];

    for (const item of slots) {
      const role = normalizeOptionalString(item?.role);
      if (!role) throw new TypeError('validateInstance: 缺少 role');
      const slot = byRole.get(role);
      if (!slot && role !== SORRY_SLOT_ROLE) {
        throw new TypeError(`validateInstance: 未声明槽位 ${role}`);
      }
      const childType = normalizeOptionalString(item.typeId);
      if (item.typeId !== undefined && !childType) {
        throw new TypeError(`validateInstance: ${role} 的 typeId 无效`);
      }
      const target = slot?.targetType;
      if (target && target !== '*' && target !== 'none' && childType !== target) {
        throw new TypeError(`validateInstance: ${role} 需要目标类型 ${target}`);
      }
      let value;
      try {
        value = readBasic(item.value);
      } catch (cause) {
        throw new TypeError(`validateInstance: ${role} 的基本值无效`, { cause });
      }
      if (slot?.valueType !== undefined && value.type !== slot.valueType) {
        throw new TypeError(`validateInstance: ${role} 需要 ${slot.valueType}，收到 ${value.type}`);
      }
      values.push({ role, ...(childType && { typeId: childType }), value });
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }

    for (const { role, multiplicity } of schema.slots) {
      const count = counts.get(role) ?? 0;
      if ((count === 0 && (multiplicity === '1' || multiplicity === '+')) ||
          (count > 1 && (multiplicity === '1' || multiplicity === '?'))) {
        throw new TypeError(`validateInstance: ${role} 需要重数 ${multiplicity}，收到 ${count} 项`);
      }
    }
    return { typeId: schema.id, slots: values };
  }

  public upsertType(input: UnionTypeUpsertInput): UnionTypeSchema {
    this.rollout?.rejectLegacyWrite();
    const saved = this.upsertSemantic(input);
    this.writeUdFile(saved);
    return saved;
  }

  public requireEditorWrite(typeId: string): void {
    this.rollout?.require(this.kernels.vault.vaultRoot, typeId, 'editor.shared');
    this.rollout?.require(this.kernels.vault.vaultRoot, typeId, 'graph.revisions');
  }

  /** Store only the registry row. A versioned editor queues both projections in its outer transaction. */
  public upsertSemantic(input: UnionTypeUpsertInput, preserveExtensions = false, writer?: symbol): UnionTypeSchema {
    if (this.rollout && (!writer || writer !== this.#writer)) this.rollout.rejectLegacyWrite();
    this.requireEditorWrite(input?.id);
    if (!input || typeof input !== 'object') {
      throw new Error('upsertType: type 必须为对象');
    }
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!id || !UNION_TYPE_ID_RE.test(id)) {
      throw new Error(
        `upsertType: 无效的类型 id "${id}"（必须匹配 ^[a-z0-9][a-z0-9-]*$）`
      );
    }
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new Error('upsertType: name 不能为空');
    }
    const description = normalizeOptionalString(input.description);
    const slots = validateAndNormalizeSlots(input.slots);
    const ankiProjection = normalizeAnkiProjection(input.ankiProjection);

    const now = Date.now();
    return this.kernels.db.transaction(() => {
      const existing = this.getType(id);
      if (preserveExtensions && existing) {
        for (const [index, slot] of slots.entries()) {
          const old = existing.slots.find(s => s.role === slot.role);
          if (!old) continue;
          const { role, label, targetType, valueType, multiplicity, ankiField, ...extensions } = old;
          slots[index] = { ...extensions, ...slot };
        }
      }
      const projection = preserveExtensions ? existing?.ankiProjection : ankiProjection;
      const createdAt = existing?.createdAt ?? now;
      const builtin = existing?.builtin ? 1 : input.builtin ? 1 : 0;

      if (existing) {
        this.kernels.db.sqlExec(
          `UPDATE unidit_types
           SET name = ?, description = ?, builtin = ?, slots_json = ?, anki_projection_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            name,
            description ?? null,
            builtin,
            JSON.stringify(slots),
            projection ? JSON.stringify(projection) : null,
            now,
            id,
          ]
        );
      } else {
        this.kernels.db.sqlExec(
          `INSERT INTO unidit_types (
            id, name, description, builtin, slots_json, anki_projection_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            name,
            description ?? null,
            builtin,
            JSON.stringify(slots),
            projection ? JSON.stringify(projection) : null,
            createdAt,
            now,
          ]
        );
      }

      return this.getType(id)!;
    });
  }

  public upsertTypeAndSync(input: UnionTypeUpsertInput): { type: UnionTypeSchema; filePath: string } {
    const saved = this.upsertType(input);
    const filePath = this.writeUdFile(saved);
    return { type: saved, filePath };
  }

  public deleteType(id: string): UniditDeleteTypeResult {
    this.rollout?.rejectLegacyWrite();
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) {
      throw new Error('deleteType: id 不能为空');
    }
    const existing = this.getType(normalizedId);
    if (!existing) {
      return { ok: false, id: normalizedId };
    }
    const res = this.kernels.db.sqlExec('DELETE FROM unidit_types WHERE id = ?', [normalizedId]);
    const ok = Number(res.changes) > 0;
    if (ok) {
      this.kernels.vault.deleteIfExists(this.getUdRelPath(normalizedId));
    }
    return {
      ok,
      id: normalizedId,
    };
  }
}

export type TypeDestination = { definition: Pin; method: Pin };

function typeRecords({ definition, method }: TypeDestination, proposal: Proposal) {
  const text = (value: string) => ({ v: 1, kind: 'value', type: 'text', value } as const);
  const record = (id: string, fields: Extract<Medium, { kind: 'record' }>['fields']): Medium => ({
    v: 1, kind: 'record', schema: { workspace: definition.workspace, id, revision: '1' }, fields,
  });
  const roles = proposal.roles.map(({ roleId, choice, samples }, order) => {
    const input: Medium = choice === 'reference'
      ? { v: 1, kind: 'ref', target: proposal.examples[0], selection: { kind: 'object' } }
      : text(choice === 'keep' ? JSON.stringify(samples[0]) : roleId);
    return { occurrenceId: roleId, roleId: choice, order, input };
  });
  const args = proposal.parameters.map((name, order) => ({
    occurrenceId: name, roleId: 'parameter', order, input: text(name),
  }));
  return [
    { pin: definition, expectedHead: null, content: record('TypeDefinition', roles), dependencies: proposal.examples },
    { pin: method, expectedHead: null, content: record('Constructor', [
      ...args, { occurrenceId: 'result', roleId: 'measurement', order: args.length, input: text('Torsion@1 crystal') },
    ]), dependencies: [definition] },
  ];
}

/** Separate from the legacy registry. No builtin seeding or automatic .ud projection. */
export class CheckedTypeRegistry {
  constructor(private readonly db: IDbKernel, private readonly graph: TypedGraph) {
    db.sqlExec(`CREATE TABLE IF NOT EXISTS typed_constructors (
      workspace TEXT NOT NULL, object_id TEXT NOT NULL, revision TEXT NOT NULL, proof_json TEXT NOT NULL,
      PRIMARY KEY(workspace, object_id, revision),
      FOREIGN KEY(workspace, object_id, revision) REFERENCES typed_revisions
    )`);
  }

  register(target: TypeDestination, proposal: Proposal, evidence: readonly Evidence[]) {
    const { method } = target;
    const [definition, constructor] = typeRecords(target, proposal);
    this.graph.compose([definition, constructor]);
    this.db.sqlExec('INSERT INTO typed_constructors VALUES (?, ?, ?, ?)', [
      method.workspace, method.id, method.revision,
      JSON.stringify({ ...target, bindings: definition.content, evidence, counterexamples: proposal.counterexamples }),
    ]);
  }

  /** Authorize each pin before reading it, including examples behind reference bindings. */
  resolve(method: Pin, read: (pin: Pin) => Snapshot, sample: (pin: Pin) => Snapshot): {
    definition: Pin; proposal: Proposal; examples: Snapshot[]; template: Snapshot;
  } {
    const constructor = read(method);
    const [row] = this.db.sqlQuery<{ proof_json: string }>(
      'SELECT proof_json FROM typed_constructors WHERE workspace=? AND object_id=? AND revision=?',
      [method.workspace, method.id, method.revision],
    );
    if (!row || constructor.dependencies.length !== 1) fail('UNCHECKED');
    const definition = constructor.dependencies[0];
    const type = read(definition);
    if (type.content.kind !== 'record') fail('EVIDENCE_MISMATCH');
    const choices = Object.fromEntries(type.content.fields.map(f => [f.occurrenceId, f.roleId])) as Choices;
    // G3 also includes transitive reference dependencies. Only direct, ordered examples form the input set.
    const examples = this.graph.dependenciesOf(definition).map(sample);
    const proposal = proposeType(examples, choices);
    const [a, b] = typeRecords({ definition, method }, proposal);
    const { positive } = replayCases(proposal, examples);
    const binding = {
      definition, method, bindings: a.content, evidence: positive.map(expectedEvidence), counterexamples: proposal.counterexamples,
    };
    let stored: unknown;
    try { stored = JSON.parse(row.proof_json); } catch { fail('EVIDENCE_MISMATCH'); }
    if (!equal(this.graph.read(definition), a.content) || !equal(constructor.content, b.content) ||
        !equal(stored, binding)) fail('EVIDENCE_MISMATCH');
    return { definition, proposal, examples, template: positive[0] };
  }
}
