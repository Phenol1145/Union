import { listData, plainData } from './blocks.js';

/** A closed family of display payloads. Keys match Union.Render.RenderKind. */
export interface RenderPayload {
  math: { latex: string };
  code: { source: string; language: string };
  table: { header: string[]; rows: string[][] };
  markdown: { source: string };
  source: { source: string };
}
export type RenderKind = keyof RenderPayload;
export type RenderTerm<K extends RenderKind = RenderKind> = {
  [P in K]: { kind: P; payload: RenderPayload[P] }
}[K];

export interface EntityView {
  id: string;
  label: string;
  kind: RenderKind;
  /** Omit for the entity body, or the entire record in table mode. */
  role?: string;
  language?: string;
}

const languageId = /^[a-zA-Z0-9_+#.-]{1,32}$/;
function strings(values: unknown): values is string[] {
  return Array.isArray(values) && listData(values).every(v => typeof v === 'string');
}

/** Validate even after crossing a JSON boundary. No callbacks, executable templates or HTML. */
export function constructRender<K extends RenderKind>(kind: K, payload: RenderPayload[K]): RenderTerm<K> {
  const input = plainData(payload) as Record<string, unknown>;
  const count = Object.keys(input).length;
  switch (kind) {
    case 'table': {
      const { header, rows } = input;
      if (count === 2 && strings(header) && header.length && Array.isArray(rows) &&
          listData(rows).every(row => strings(row) && row.length === header.length)) {
        return { kind, payload } as RenderTerm<K>;
      }
      break;
    }
    case 'math':
      if (count === 1 && typeof input.latex === 'string') return { kind, payload } as RenderTerm<K>;
      break;
    case 'code':
      if (count === 2 && typeof input.source === 'string' && typeof input.language === 'string' &&
          languageId.test(input.language)) return { kind, payload } as RenderTerm<K>;
      break;
    case 'source':
    case 'markdown':
      if (count === 1 && typeof input.source === 'string') return { kind, payload } as RenderTerm<K>;
  }
  throw new TypeError('显示内容与渲染类型不匹配');
}

/** A missing role selects the entity itself. An explicit role must resolve unambiguously. */
export function checkEntityViews(views: readonly EntityView[] | undefined, slots: readonly {role: string}[]): void {
  if (views === undefined) return;
  if (!Array.isArray(views) || views.length > 16) throw new TypeError('显示构造列表无效，最多允许 16 项');
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const view of views) {
    if (!view || typeof view !== 'object' || Array.isArray(view) ||
        !['math', 'markdown', 'source', 'code', 'table'].includes(view.kind) ||
        Object.keys(view).some(key => !['id', 'label', 'kind', 'role', 'language'].includes(key))) {
      throw new TypeError('显示构造含有未知的模式或属性');
    }
    const { id, label, role, language } = view;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || ids.has(id)) {
      throw new TypeError('显示构造标识无效或重复');
    }
    if (typeof label !== 'string' || !label || label !== label.trim() || [...label].length > 48 ||
        /[\0\uD800-\uDFFF]/u.test(label) || labels.has(label)) throw new TypeError('显示构造名称无效或重复');
    if (role !== undefined && (typeof role !== 'string' || !role || role !== role.trim() ||
        role.toLowerCase() === 'sorry' || slots.filter(slot => slot?.role === role).length !== 1)) {
      throw new TypeError('显示构造必须引用当前类型的有效字段');
    }
    if (language !== undefined && (view.kind !== 'code' || typeof language !== 'string' ||
        !languageId.test(language))) throw new TypeError('显示构造的代码语言无效');
    ids.add(id);
    labels.add(label);
  }
}
