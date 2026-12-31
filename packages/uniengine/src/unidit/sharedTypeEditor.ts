import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { computeSha256, type EngineKernels } from '../kernels/index.js';
import { UNIDIT_TYPES_DIR, UNIMAP_TYPES_FILE, serializeCanonicalUd } from './projection.js';
import { UNION_TYPE_ID_RE, type UniditTypeRegistry } from './typeRegistry.js';
import type { UnionTypeSchema } from './types.js';
import { overlay, project, readCatalog, readUd, udProjection, type Projection } from './sharedTypeProjection.js';
import {
  checkEditorType, count, instancesFor, present, validateShape, type EditorScope, type EditorType,
} from './sharedTypeValidation.js';

export interface EditorRequest {
  workspace: string;
  typeId: string;
  revision: string;
  requestId: string;
  generation: number;
}
export interface EditorSave extends EditorRequest { type: EditorType }

interface Job {
  revision: string;
  type_id: string;
  request_id: string;
  request_hash: string;
  registry_hash: string;
  tasks: { ud: Projection; umt: Projection };
}

type Row = Omit<Job, 'tasks'> & { tasks: string };
const hash = (value: unknown) => computeSha256(JSON.stringify(value));
const pending = (job: Job) => !job.tasks.ud.done || !job.tasks.umt.done;
const graphId = (typeId: string) => 'unidit.type:' + typeId;
const conflict = '类型或投影已变更，已保留当前版本。请核对冲突后再保存。';
const needsRepair = '语义已保存，文件待修复';
const invalidCatalog = '无法安全读取 .umt 目录，请先检查原文件。';
const invalidType = '无法安全读取 .ud 类型，请先检查原文件。';

/** The graph contains neutral definitions and initial inputs, never map styles or card markup. */
function definition(workspace: string, type: EditorType) {
  const { slots, ...metadata } = serializeCanonicalUd(type);
  const field = (occurrenceId: string, roleId: string, order: number, value: unknown) => ({
    occurrenceId, roleId, order,
    input: { v: 1, kind: 'value', type: 'text', value: JSON.stringify(value) } as const,
  });
  return {
    v: 1, kind: 'record', schema: { workspace, id: 'unidit.type', revision: '1' },
    fields: [
      field('metadata', 'definition', 0, metadata),
      // Graph revisions retain the projection's original one/many spelling.
      ...slots.map((slot, i) => field('slot:' + slot.role, slot.role, i + 1, {
        ...slot, multiplicity: type.slots[i].multiplicity, input: type.slots[i].input,
      })),
    ],
  } as const;
}

function fromRegistry(schema: UnionTypeSchema, mapped?: EditorType): EditorType {
  // Never copy the registry's card markup or private extensions into the map.
  const { id, name, description, slots } = serializeCanonicalUd(schema);
  return overlay(mapped ?? null, {
    id, name, description, builtin: schema.builtin,
    slots: slots.map((slot, i) => {
      const ankiField = schema.slots[i].ankiField;
      return ankiField ? { ...slot, ankiField } : slot;
    }),
  });
}

function semantics(type: EditorType) {
  const { name, description, slots } = serializeCanonicalUd(type);
  return { name, description, slots: slots.map(slot => ({
    ...slot, multiplicity: count(slot.multiplicity) ?? '*', targetType: slot.targetType ?? '*',
  })) };
}

function repairMessage(job: Job) {
  const unresolved = Object.values(job.tasks).filter(task => !task.done)
    .map(task => task.path + (task.error ? '（' + task.error + '）' : ''));
  return needsRepair + '。' + unresolved.join('、');
}

export class SharedTypeEditor {
  private readonly kernels: EngineKernels;
  private readonly registry: UniditTypeRegistry;
  private readonly scope?: EditorScope;
  private readonly workspace: string;
  private readonly onSave: (id: string) => void;

  readonly #writer?: symbol;
  constructor(kernels: EngineKernels, registry: UniditTypeRegistry, onSave: (id: string) => void,
      scope?: EditorScope, writer?: symbol) {
    this.#writer = writer;
    this.kernels = kernels;
    this.registry = registry;
    this.scope = scope;
    this.workspace = kernels.vault.vaultRoot;
    this.onSave = onSave;
    kernels.db.sqlExec(`CREATE TABLE IF NOT EXISTS unidit_editor_jobs (
      workspace TEXT NOT NULL, type_id TEXT NOT NULL, revision TEXT NOT NULL,
      request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
      registry_hash TEXT NOT NULL, tasks TEXT NOT NULL,
      PRIMARY KEY(workspace, type_id, revision), UNIQUE(workspace, type_id, request_id)
    )`);
  }

  hasManagedCatalog() {
    return this.kernels.db.sqlQuery('SELECT 1 FROM unidit_editor_jobs WHERE workspace=? LIMIT 1',
      [this.workspace]).length > 0;
  }

  private currentJobs(): Map<string, Job> {
    const rows = this.kernels.db.sqlQuery<Row>(`SELECT j.* FROM unidit_editor_jobs j
      JOIN typed_heads h ON h.workspace=j.workspace AND h.object_id='unidit.type:'||j.type_id
      AND h.revision=j.revision WHERE j.workspace=?`, [this.workspace]);
    return new Map(rows.map(row => [row.type_id, { ...row, tasks: JSON.parse(row.tasks) }]));
  }

  /** A queued file is usable only for the exact graph definition and the original two destinations. */
  private matchesDefinition(job: Job, schema: UnionTypeSchema | undefined | null) {
    const { type_id: id, revision, tasks } = job;
    // Presentation metadata is intentionally absent from the graph. Recheck it before
    // showing a queued entry or retrying either projection after a restart.
    if (tasks.ud.entry.entityViews !== undefined) return false;
    try { validateShape(tasks.umt.entry); }
    catch { return false; }
    if (!schema || hash(schema) !== job.registry_hash ||
        tasks.ud.path !== this.registry.getUdRelPath(id) || tasks.umt.path !== UNIMAP_TYPES_FILE ||
        tasks.ud.entry.id !== id || tasks.umt.entry.id !== id ||
        !equal(semantics(schema), semantics(tasks.ud.entry))) return false;
    const pin = { workspace: this.workspace, id: graphId(id), revision };
    return equal(this.kernels.pointer.typed.read(pin), definition(this.workspace, tasks.umt.entry));
  }

  private inspect() {
    const { vault } = this.kernels;
    const diagnostics: Record<string, string> = Object.create(null);
    const revisions: Record<string, string> = Object.create(null);
    let config = readCatalog(null);
    try { config = readCatalog(vault.readProjectionText(UNIMAP_TYPES_FILE)); }
    catch { diagnostics['*'] = invalidCatalog; }
    const maps = new Map(config.types.map(type => [type.id, type]));
    const schemas = new Map<string, UnionTypeSchema>();
    for (const { id, schema } of this.registry.editorRows()) {
      if (!schema) {
        diagnostics[id] = '注册表记录损坏，请先检查原始字段和卡片映射。';
        continue;
      }
      try { validateShape(schema); }
      catch { diagnostics[id] = '注册表类型无效，请先核对字段定义。'; continue; }
      schemas.set(id, schema);
    }
    const jobs = this.currentJobs();
    const docs = new Map<string, EditorType>();
    const ids = new Set([...maps.keys(), ...schemas.keys(), ...jobs.keys()]);
    try {
      for (const name of vault.listProjectionNames(UNIDIT_TYPES_DIR)) {
        const id = name.slice(0, -3);
        if (name.endsWith('.ud') && UNION_TYPE_ID_RE.test(id)) ids.add(id);
      }
    } catch { diagnostics['*'] = invalidType; }
    const types: EditorType[] = [];
    for (const id of ids) {
      const schema = schemas.get(id);
      const map = maps.get(id);
      const job = jobs.get(id);
      try {
        const doc = readUd(vault.readProjectionText(this.registry.getUdRelPath(id)), id);
        if (doc) docs.set(id, doc);
      } catch { diagnostics[id] = invalidType; }
      const doc = docs.get(id);
      let entry: EditorType | undefined = map;
      if (schema) entry = fromRegistry(schema, map);
      if (!entry && doc) {
        const { id, name, description, slots } = serializeCanonicalUd(doc);
        entry = { id, name, description, slots };
      }
      if (job) {
        // Always show the committed version while its projections are being repaired.
        const matches = this.matchesDefinition(job, schema);
        if (matches) entry = job.tasks.umt.entry;
        revisions[id] = job.revision;
        if (matches && pending(job)) diagnostics[id] = repairMessage(job);
        if (!matches ||
            (job.tasks.ud.done && !equal(job.tasks.ud.entry, doc)) ||
            (job.tasks.umt.done && !equal(job.tasks.umt.entry, map))) {
          diagnostics[id] = conflict;
        }
      } else {
        revisions[id] = hash([this.workspace, schema, doc, map]);
        const all = [schema, doc, map].filter((t): t is EditorType => t !== undefined);
        if (all.some(t => !equal(semantics(t), semantics(all[0])))) {
          diagnostics[id] = '注册表、.ud 或 .umt 中的同一类型定义不一致，请先核对名称和字段。';
        }
      }
      if (entry) types.push({ ...entry, slots: entry.slots.map(slot => ({
        ...slot, multiplicity: count(slot.multiplicity),
      })) });
    }
    return {
      jobs, maps, docs, schemas,
      state: {
        workspace: this.workspace, filePath: UNIMAP_TYPES_FILE, config: { ...config, types }, revisions,
        pending: [...jobs.values()].filter(pending).map(j => j.type_id), diagnostics,
        instances: instancesFor(this.workspace, this.scope),
      },
    };
  }

  get() {
    return this.inspect().state;
  }

  private guard(input: EditorRequest) {
    if (input?.workspace !== this.workspace) throw new Error('无效的工作区，已拒绝过期的编辑请求');
    this.registry.requireEditorWrite(input.typeId);
    if (!present(input.typeId) || !UNION_TYPE_ID_RE.test(input.typeId) || !present(input.revision) ||
        !present(input.requestId) || !Number.isSafeInteger(input.generation) || input.generation < 0) {
      throw new Error('无效的类型、修订、请求号或草稿版本');
    }
  }

  save(input: EditorSave) {
    this.guard(input);
    const { typeId, type, workspace, revision, requestId } = input;
    if (type?.id !== typeId) throw new Error('无效的类型标识，不能改变已打开的类型 ID');
    const { db, pointer } = this.kernels;
    const digest = hash([revision, input.generation, type]);
    const committed = db.transaction(() => {
      const { state, jobs, maps, docs, schemas } = this.inspect();
      const prior = jobs.get(typeId);
      if (prior?.request_id === requestId) {
        return prior.request_hash === digest ? { revision: prior.revision, replay: true } : null;
      }
      if (state.diagnostics['*'] || state.diagnostics[typeId] || (state.revisions[typeId] ?? 'new') !== revision ||
          db.sqlQuery('SELECT 1 FROM unidit_editor_jobs WHERE workspace=? AND type_id=? AND request_id=?',
            [workspace, typeId, requestId]).length) return null;
      // An absent ID may be hidden by a malformed directory or a failed directory listing.
      if (!docs.has(typeId)) {
        try {
          if (this.kernels.vault.readProjectionText(this.registry.getUdRelPath(typeId)) !== null) return null;
        } catch { return null; }
      }
      validateShape(type);
      const old = state.config.types.find(t => t.id === typeId);
      // Editing normalizes one/many to 1/*. Use the raw projection as the spelling source.
      const base = old ? overlay(maps.get(typeId) ?? null, old) : null;
      const next = overlay(base, { ...type });
      if (next.component === null) delete next.component;
      checkEditorType(next, old, state.config.types, state.instances);
      const current = schemas.get(typeId);
      const saved = this.registry.upsertSemantic({
        ...next, builtin: current?.builtin ?? false,
        ankiProjection: current?.ankiProjection,
      }, true, this.#writer);
      this.registry.requireEditorWrite(typeId);
      const pin = { workspace, id: graphId(typeId), revision: randomUUID() };
      const entry = fromRegistry(saved, next);
      for (const slot of entry.slots) if (!slot.ankiField) delete slot.ankiField;
      const tasks = {
        ud: { path: this.registry.getUdRelPath(typeId), before: docs.get(typeId) ?? null,
          entry: udProjection(docs.get(typeId) ?? null, saved) },
        umt: { path: UNIMAP_TYPES_FILE, before: maps.get(typeId) ?? null, entry },
      };
      pointer.typed.compose({ pin, expectedHead: prior?.revision ?? null, content: definition(workspace, entry) });
      db.sqlExec(`INSERT INTO unidit_editor_jobs
        (workspace, type_id, revision, request_id, request_hash, registry_hash, tasks)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [workspace, typeId, pin.revision, requestId, digest, hash(saved), JSON.stringify(tasks)]);
      return { revision: pin.revision, replay: false };
    });
    if (!committed) return this.reply(input, true);
    if (!committed.replay) this.onSave(typeId);
    return this.retry({ ...input, revision: committed.revision });
  }

  retry(input: EditorRequest) {
    this.guard(input);
    const { workspace, typeId, revision } = input;
    // Separate transactions serialize writers for the shared .umt. The commit above survives any file error.
    for (const target of ['ud', 'umt'] as const) {
      let current;
      try {
        current = this.kernels.db.transaction(() => {
          const job = this.currentJobs().get(typeId);
          if (!job || job.revision !== revision || !this.matchesDefinition(job, this.registry.getType(typeId))) return false;
          const task = job.tasks[target];
          if (task.done) return true;
          try { project(this.kernels.vault, task, revision); }
          catch (error) {
            // Expose an actionable reason without leaking absolute system paths or malformed file contents.
            const reason = error instanceof Error ? error.message : '';
            task.error = reason === '备份校验失败' || reason === '外部文件已变更' || reason === '投影读回不一致'
              ? reason : '请检查文件格式、权限或磁盘空间后重试';
          }
          this.kernels.db.sqlExec(`UPDATE unidit_editor_jobs SET tasks=?
            WHERE workspace=? AND type_id=? AND revision=?`, [JSON.stringify(job.tasks), workspace, typeId, revision]);
          return true;
        });
      } catch (error) {
        // Rename may already have succeeded. Leave the durable job pending for readback on retry.
        if (String((error as { code?: string }).code).startsWith('ERR_SQLITE_')) continue;
        throw error;
      }
      if (!current) return this.reply(input, true);
    }
    return this.reply(input, false);
  }

  private reply({ requestId, generation, typeId, revision }: EditorRequest, stale: boolean) {
    const { state, jobs } = this.inspect();
    const job = jobs.get(typeId);
    const rejected = stale || job?.revision !== revision || state.diagnostics[typeId] === conflict;
    const status: 'saved' | 'pending' | 'conflict' = rejected ? 'conflict' : job && pending(job) ? 'pending' : 'saved';
    const backups = job ? Object.values(job.tasks).flatMap(task => task.backup ?? []) : [];
    return {
      ...state, typeId, requestId, generation, revision: state.revisions[typeId] ?? 'new', status, backups,
      message: rejected ? state.diagnostics['*'] ?? state.diagnostics[typeId] ?? conflict :
        status === 'pending' ? state.diagnostics[typeId] ?? needsRepair : undefined,
    };
  }
}
