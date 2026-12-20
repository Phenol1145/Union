/**
 * UniAnki Workspace Artifact Store (`.uat` templates & `.uap` presets)
 *
 * 严格遵循副作用边界：
 * - 零裸 `node:fs` 导入；全部持久化经 `VaultKernel` 完成；
 * - `.uat`: `<workspaceRoot>/UniAnki/templates/<slug>.uat`
 * - `.uap`: `<workspaceRoot>/UniAnki/presets/<slug>.uap`
 * - 首次 `list()` 时自动补齐 `default-fsrs.uap`，并在模板目录为空且 `cardsSubengine` 可用时镜像已有 Anki NoteTypes 到 `.uat`。
 */
import type { VaultKernel } from '../kernels/index.js';
import {
  DEFAULT_UNIANKI_TEMPLATE_CSS,
  UNIANKI_PRESETS_DIR,
  UNIANKI_TEMPLATES_DIR,
  readUatSourceSlots,
  slugifyArtifactId,
} from '../unidit/projection.js';
import type {
  UniAnkiPresetArtifact,
  UniAnkiTemplateArtifact,
  UniAnkiTemplateCardSpec,
} from '../unidit/projection.js';

export type UniAnkiArtifactKind = 'uat' | 'uap';

export interface UniAnkiNoteTypeLike {
  id: string;
  name: string;
  type: 'standard' | 'cloze';
  fields: string[];
  templates: Array<{ name?: string; front: string; back: string }>;
  css?: string;
}

export interface UniAnkiUpsertModelLike {
  id?: string;
  name: string;
  type?: 'standard' | 'cloze';
  fields: string[];
  templates: Array<{ name?: string; front: string; back: string }>;
  css?: string;
}

export interface UniAnkiCardsModelBridge {
  listModels(): Promise<UniAnkiNoteTypeLike[]>;
  upsertModel(input: UniAnkiUpsertModelLike): Promise<UniAnkiNoteTypeLike>;
}

export interface UniAnkiArtifactsListResult {
  templates: UniAnkiTemplateArtifact[];
  presets: UniAnkiPresetArtifact[];
}

export interface UniAnkiArtifactGetInput {
  kind: UniAnkiArtifactKind;
  id: string;
}

export interface UniAnkiArtifactGetResult {
  artifact: UniAnkiTemplateArtifact | UniAnkiPresetArtifact | null;
  filePath: string;
}

export interface UniAnkiArtifactUpsertInput {
  kind: UniAnkiArtifactKind;
  artifact: Partial<UniAnkiTemplateArtifact> | Partial<UniAnkiPresetArtifact>;
}

export interface UniAnkiArtifactUpsertResult {
  artifact: UniAnkiTemplateArtifact | UniAnkiPresetArtifact;
  filePath: string;
  syncedToAnki?: boolean;
}

export interface UniAnkiArtifactDeleteInput {
  kind: UniAnkiArtifactKind;
  id: string;
}

export interface UniAnkiArtifactDeleteResult {
  ok: boolean;
  kind: UniAnkiArtifactKind;
  id: string;
  filePath: string;
}

const ARTIFACT_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function normalizeArtifactId(raw: unknown, fallbackLabel?: unknown): string {
  const primary = typeof raw === 'string' ? raw.trim() : '';
  if (primary) {
    if (!ARTIFACT_ID_RE.test(primary)) {
      throw new Error(
        `无效的制品 id "${primary}"（必须匹配 ^[a-z0-9][a-z0-9-]*$）`
      );
    }
    return primary;
  }
  const fallback = typeof fallbackLabel === 'string' ? fallbackLabel.trim() : '';
  if (fallback) {
    return slugifyArtifactId(fallback, 'artifact');
  }
  throw new Error('制品 id 不能为空');
}

function artifactRelPath(kind: UniAnkiArtifactKind, id: string): string {
  return kind === 'uat'
    ? `${UNIANKI_TEMPLATES_DIR}/${id}.uat`
    : `${UNIANKI_PRESETS_DIR}/${id}.uap`;
}

function buildDefaultFsrsPreset(now = Date.now()): UniAnkiPresetArtifact {
  return {
    kind: 'unianki.preset',
    version: 1,
    id: 'default-fsrs',
    name: 'Default FSRS',
    description: 'Default FSRS-5 spaced repetition deck preset',
    defaultTemplateId: 'basic',
    newCardsPerDay: 20,
    maxReviewsPerDay: 200,
    desiredRetention: 0.9,
    tags: ['default', 'fsrs'],
    updatedAt: now,
  };
}

function noteTypeToUat(model: UniAnkiNoteTypeLike, now = Date.now()): UniAnkiTemplateArtifact {
  return {
    kind: 'unianki.template',
    version: 1,
    id: slugifyArtifactId(model.id || model.name, 'basic'),
    name: model.name,
    modelType: model.type === 'cloze' ? 'cloze' : 'basic',
    fields: [...model.fields],
    templates: model.templates.map((t, idx) => ({
      name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : `Card ${idx + 1}`,
      qfmt: t.front,
      afmt: t.back,
    })),
    css: typeof model.css === 'string' && model.css.length > 0 ? model.css : DEFAULT_UNIANKI_TEMPLATE_CSS,
    updatedAt: now,
  };
}

function validateAndNormalizeUat(
  raw: Partial<UniAnkiTemplateArtifact>,
  now = Date.now()
): UniAnkiTemplateArtifact {
  if (!raw || typeof raw !== 'object') {
    throw new Error('upsert uat: artifact 必须为对象');
  }
  const id = normalizeArtifactId(raw.id, raw.name);
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const modelType: 'basic' | 'cloze' = raw.modelType === 'cloze' ? 'cloze' : 'basic';

  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    throw new Error('upsert uat: fields 必须为非空字符串数组');
  }
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const f of raw.fields) {
    if (typeof f !== 'string' || !f.trim()) {
      throw new Error('upsert uat: fields 元素必须为非空字符串');
    }
    const fn = f.trim();
    if (seen.has(fn)) {
      throw new Error(`upsert uat: fields 包含重复字段 "${fn}"`);
    }
    seen.add(fn);
    fields.push(fn);
  }

  if (!Array.isArray(raw.templates) || raw.templates.length === 0) {
    throw new Error('upsert uat: templates 必须为非空数组');
  }
  const templates: UniAnkiTemplateCardSpec[] = raw.templates.map((tpl, idx) => {
    if (!tpl || typeof tpl !== 'object') {
      throw new Error(`upsert uat: templates[${idx}] 必须为对象`);
    }
    const qfmt = typeof tpl.qfmt === 'string' ? tpl.qfmt : '';
    const afmt = typeof tpl.afmt === 'string' ? tpl.afmt : '';
    const tplName =
      typeof tpl.name === 'string' && tpl.name.trim() ? tpl.name.trim() : `Card ${idx + 1}`;
    return { name: tplName, qfmt, afmt };
  });

  const css = typeof raw.css === 'string' ? raw.css : DEFAULT_UNIANKI_TEMPLATE_CSS;
  const out: UniAnkiTemplateArtifact = {
    kind: 'unianki.template',
    version: 1,
    id,
    name,
    modelType,
    fields,
    templates,
    css,
    updatedAt: now,
  };
  if (typeof raw.sourceTypeId === 'string' && raw.sourceTypeId.trim()) {
    out.sourceTypeId = raw.sourceTypeId.trim();
  }
  if (raw.sourceSlots !== undefined) {
    out.sourceSlots = readUatSourceSlots({ fields, sourceSlots: raw.sourceSlots });
  }
  return out;
}

function validateAndNormalizeUap(
  raw: Partial<UniAnkiPresetArtifact>,
  now = Date.now()
): UniAnkiPresetArtifact {
  if (!raw || typeof raw !== 'object') {
    throw new Error('upsert uap: artifact 必须为对象');
  }
  const id = normalizeArtifactId(raw.id, raw.name);
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;

  const newCardsPerDay =
    typeof raw.newCardsPerDay === 'number' && Number.isFinite(raw.newCardsPerDay) && raw.newCardsPerDay >= 0
      ? Math.round(raw.newCardsPerDay)
      : 20;
  const maxReviewsPerDay =
    typeof raw.maxReviewsPerDay === 'number' &&
    Number.isFinite(raw.maxReviewsPerDay) &&
    raw.maxReviewsPerDay >= 0
      ? Math.round(raw.maxReviewsPerDay)
      : 200;
  const desiredRetention =
    typeof raw.desiredRetention === 'number' &&
    Number.isFinite(raw.desiredRetention) &&
    raw.desiredRetention > 0 &&
    raw.desiredRetention < 1
      ? Number(raw.desiredRetention.toFixed(4))
      : 0.9;

  const out: UniAnkiPresetArtifact = {
    kind: 'unianki.preset',
    version: 1,
    id,
    name,
    newCardsPerDay,
    maxReviewsPerDay,
    desiredRetention,
    updatedAt: now,
  };
  if (typeof raw.description === 'string' && raw.description.trim()) {
    out.description = raw.description.trim();
  }
  if (typeof raw.defaultTemplateId === 'string' && raw.defaultTemplateId.trim()) {
    out.defaultTemplateId = raw.defaultTemplateId.trim();
  }
  if (Array.isArray(raw.tags)) {
    const cleanTags = raw.tags
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => t.trim());
    if (cleanTags.length > 0) {
      out.tags = Array.from(new Set(cleanTags));
    }
  }
  return out;
}

export class UniAnkiArtifactStore {
  constructor(
    private readonly vault: VaultKernel,
    private readonly cardsSubengine?: UniAnkiCardsModelBridge | null
  ) {}

  private readJsonArtifact<T>(relPath: string): T | null {
    const raw = this.vault.readTextIfExists(relPath);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  public async list(): Promise<UniAnkiArtifactsListResult> {
    // 1) Scan presets; auto-seed default-fsrs.uap if empty
    let presetEntries = this.vault
      .listDir(UNIANKI_PRESETS_DIR)
      .filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.uap'));

    if (presetEntries.length === 0) {
      const def = buildDefaultFsrsPreset();
      this.vault.writeTextAtomic(
        artifactRelPath('uap', def.id),
        `${JSON.stringify(def, null, 2)}\n`
      );
      presetEntries = this.vault
        .listDir(UNIANKI_PRESETS_DIR)
        .filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.uap'));
    }

    const presets: UniAnkiPresetArtifact[] = [];
    for (const entry of presetEntries) {
      const parsed = this.readJsonArtifact<UniAnkiPresetArtifact>(entry.relPath);
      if (parsed && parsed.kind === 'unianki.preset') {
        presets.push(parsed);
      }
    }

    // 2) Scan templates; mirror existing Anki NoteTypes if empty & cardsSubengine is available
    let templateEntries = this.vault
      .listDir(UNIANKI_TEMPLATES_DIR)
      .filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.uat'));

    if (templateEntries.length === 0 && this.cardsSubengine) {
      try {
        const models = await this.cardsSubengine.listModels();
        const now = Date.now();
        for (const model of models) {
          const uat = noteTypeToUat(model, now);
          this.vault.writeTextAtomic(
            artifactRelPath('uat', uat.id),
            `${JSON.stringify(uat, null, 2)}\n`
          );
        }
        templateEntries = this.vault
          .listDir(UNIANKI_TEMPLATES_DIR)
          .filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.uat'));
      } catch {
        // Mirror failure should not break artifact listing
      }
    }

    const templates: UniAnkiTemplateArtifact[] = [];
    for (const entry of templateEntries) {
      const parsed = this.readJsonArtifact<UniAnkiTemplateArtifact>(entry.relPath);
      if (parsed && parsed.kind === 'unianki.template') {
        templates.push(parsed);
      }
    }

    templates.sort((a, b) => a.id.localeCompare(b.id));
    presets.sort((a, b) => a.id.localeCompare(b.id));
    return { templates, presets };
  }

  public async get(input: UniAnkiArtifactGetInput): Promise<UniAnkiArtifactGetResult> {
    const kind = input.kind;
    if (kind !== 'uat' && kind !== 'uap') {
      throw new Error(`无效的制品类型 "${String(kind)}"（仅支持 uat / uap）`);
    }
    const id = normalizeArtifactId(input.id);
    const filePath = artifactRelPath(kind, id);
    const parsed = this.readJsonArtifact<UniAnkiTemplateArtifact | UniAnkiPresetArtifact>(filePath);
    return {
      artifact: parsed,
      filePath,
    };
  }

  public async upsert(input: UniAnkiArtifactUpsertInput): Promise<UniAnkiArtifactUpsertResult> {
    const kind = input.kind;
    if (kind !== 'uat' && kind !== 'uap') {
      throw new Error(`无效的制品类型 "${String(kind)}"（仅支持 uat / uap）`);
    }

    if (kind === 'uat') {
      const artifact = validateAndNormalizeUat(input.artifact as Partial<UniAnkiTemplateArtifact>);
      const filePath = artifactRelPath('uat', artifact.id);
      this.vault.writeTextAtomic(filePath, `${JSON.stringify(artifact, null, 2)}\n`);

      let syncedToAnki = false;
      if (this.cardsSubengine) {
        try {
          await this.cardsSubengine.upsertModel({
            id: artifact.id,
            name: artifact.name,
            type: artifact.modelType === 'cloze' ? 'cloze' : 'standard',
            fields: artifact.fields,
            templates: artifact.templates.map((t) => ({
              name: t.name,
              front: t.qfmt,
              back: t.afmt,
            })),
            css: artifact.css,
          });
          syncedToAnki = true;
        } catch {
          // Builtin model immutability or optional Anki bridge error should not fail .uat persistence
          syncedToAnki = false;
        }
      }

      return { artifact, filePath, syncedToAnki };
    }

    const artifact = validateAndNormalizeUap(input.artifact as Partial<UniAnkiPresetArtifact>);
    const filePath = artifactRelPath('uap', artifact.id);
    this.vault.writeTextAtomic(filePath, `${JSON.stringify(artifact, null, 2)}\n`);
    return { artifact, filePath };
  }

  public async delete(input: UniAnkiArtifactDeleteInput): Promise<UniAnkiArtifactDeleteResult> {
    const kind = input.kind;
    if (kind !== 'uat' && kind !== 'uap') {
      throw new Error(`无效的制品类型 "${String(kind)}"（仅支持 uat / uap）`);
    }
    const id = normalizeArtifactId(input.id);
    const filePath = artifactRelPath(kind, id);
    const ok = this.vault.deleteIfExists(filePath);
    return { ok, kind, id, filePath };
  }
}
