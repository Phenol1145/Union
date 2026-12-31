import { isDeepStrictEqual as equal } from 'node:util';
import { computeSha256, type VaultKernel } from '../kernels/vault/index.js';
import { UNIMAP_TYPES_FILE, serializeCanonicalUd } from './projection.js';
import { count, validateShape, type EditorType } from './sharedTypeValidation.js';

type Config = { kind: 'unimap.types'; version: 1; types: EditorType[]; updatedAt?: number };
export type Backup = { target: string; path: string | null; sha256: string | null };
export type Projection = {
  path: string;
  before: EditorType | null;
  entry: EditorType;
  done?: boolean;
  backup?: Backup;
  error?: string;
};

const format = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

export function readCatalog(text: string | null): Config {
  if (text === null) return { kind: 'unimap.types', version: 1, types: [] };
  const config = JSON.parse(text) as Config;
  if (config?.kind !== 'unimap.types' || config.version !== 1 || !Array.isArray(config.types)) {
    throw new Error('无效的 .umt 目录');
  }
  const seen = new Set<string>();
  for (const type of config.types) {
    validateShape(type);
    if (seen.has(type.id)) throw new Error('重复的 .umt 类型');
    seen.add(type.id);
  }
  return config;
}

export function readUd(text: string | null, id: string): EditorType | null {
  if (text === null) return null;
  const type = JSON.parse(text);
  if (type?.kind !== 'unidit.type' || type.version !== 1 || type.id !== id ||
      type.entityViews !== undefined) throw new Error('无效的 .ud 类型');
  validateShape(type);
  return type;
}

/** Overlay an edited type on a single projection. Unknown fields belong to their original file. */
export function overlay(base: EditorType | null, next: EditorType): EditorType {
  if (!base) return next;
  const previous = new Map(base.slots.map(slot => [slot.role, slot]));
  return {
    ...base, ...next,
    slots: next.slots.map(slot => {
      const old = previous.get(slot.role);
      if (!old) return slot;
      const merged = { ...old, ...slot };
      // The shared editor submits a complete slot. Dropping a scalar constraint
      // must clear it in both the map and the neutral type definition.
      if (slot.valueType === undefined) delete merged.valueType;
      if (old.multiplicity && count(old.multiplicity) === count(slot.multiplicity)) merged.multiplicity = old.multiplicity;
      return merged;
    }),
  };
}

export function udProjection(base: EditorType | null, next: EditorType): EditorType {
  const canonical = serializeCanonicalUd(next);
  const result = overlay(base, canonical);
  // Absence can explicitly clear semantic fields, leaving unrelated file extensions intact.
  if (!canonical.description) delete result.description;
  result.slots.forEach((slot, index) => {
    if (!canonical.slots[index].targetType) delete slot.targetType;
    if (!canonical.slots[index].multiplicity) delete slot.multiplicity;
  });
  return result;
}

function verifiedCopy(vault: VaultKernel, path: string, content: string) {
  if (vault.readProjectionText(path) === null) vault.writeTextAtomic(path, content, null);
  if (vault.readProjectionText(path) !== content) throw new Error('备份校验失败');
}

function backup(vault: VaultKernel, target: string, raw: string | null, revision: string): Backup {
  const hash = raw === null ? null : computeSha256(raw);
  const extension = target === UNIMAP_TYPES_FILE ? 'umt' : 'ud';
  const prefix = '.unimap/type-editor-backups/' + revision + '/' + extension + '-' + (hash ?? 'absent');
  const path = hash ? prefix + '.bak' : null;
  const record = { target, path, sha256: hash };
  if (path && raw !== null) verifiedCopy(vault, path, raw);
  verifiedCopy(vault, prefix + '.json', format(record));
  return record;
}

/** Read the latest sibling entries, compare only the target, then compare the entire file again at publication. */
export function project(vault: VaultKernel, task: Projection, revision: string) {
  const { path, before, entry } = task;
  const raw = vault.readProjectionText(path);
  const map = path === UNIMAP_TYPES_FILE ? readCatalog(raw) : null;
  const current = map ? map.types.find(t => t.id === entry.id) ?? null : readUd(raw, entry.id);
  // A crash between rename and the completion marker must not replace the backup on retry.
  if (!equal(current, entry)) {
    if (!equal(current, before)) throw new Error('外部文件已变更');
    if (map) {
      const position = map.types.findIndex(t => t.id === entry.id);
      if (position < 0) map.types.push(entry);
      else map.types[position] = entry;
      map.updatedAt = Date.now();
    }
    const text = format(map ?? entry);
    task.backup = backup(vault, path, raw, revision);
    vault.writeTextAtomic(path, text, raw);
    if (vault.readProjectionText(path) !== text) throw new Error('投影读回不一致');
  }
  delete task.error;
  task.done = true;
}
