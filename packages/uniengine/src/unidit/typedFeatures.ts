/**
 * Rollout switches for the typed-views branch.
 *
 * Pure data and validation only. Browser bundles may import this module, so it must
 * not reach SQLite, Lean, the file system or a host API. Hosts decide which
 * capabilities passed acceptance; anything not listed as passing stays off.
 */
export const TYPED_FEATURES = Object.freeze([
  'graph.revisions',
  'gateway.selection',
  'check.lean',
  'unidit.abstract',
  'views.template',
  'views.blocks',
  'export.html',
  'export.svg',
  'export.pdf',
  'export.docx',
  'editor.shared',
  'workflow.pilot',
  'workflow.roundtrip',
] as const);

export type TypedFeature = (typeof TYPED_FEATURES)[number];
export type TypedFeatureFlags = Readonly<Record<TypedFeature, boolean>>;
export type TypedFeatureErrorCode = 'FEATURE_DISABLED' | 'READ_ONLY' | 'INVALID_FEATURE';

/** Only `id` and `status` are read. Rows for old entries or unknown capabilities are ignored. */
export interface TypedCapabilityStatus {
  id: string;
  status: 'pass' | 'closed';
}

const messages: Record<TypedFeatureErrorCode, string> = {
  FEATURE_DISABLED: '新入口已关闭，请使用旧入口或在验收通过后再启用。',
  READ_ONLY: '新入口已降级为只读，未写入任何内容，草稿仍保留。',
  INVALID_FEATURE: '无效的功能开关。',
};

export class TypedFeatureError extends Error {
  readonly code: TypedFeatureErrorCode;
  constructor(code: TypedFeatureErrorCode) {
    super(messages[code]);
    this.name = 'TypedFeatureError';
    this.code = code;
  }
}

const known = new Set<string>(TYPED_FEATURES);

function plainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Reject unknown names and non-boolean values. Missing names are read as false. */
export function readTypedFeatures(input: unknown): TypedFeatureFlags {
  if (!plainObject(input)) throw new TypedFeatureError('INVALID_FEATURE');
  for (const key of Reflect.ownKeys(input)) {
    const entry = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== 'string' || !known.has(key) || !entry || !('value' in entry) ||
        typeof entry.value !== 'boolean') throw new TypedFeatureError('INVALID_FEATURE');
  }
  return Object.freeze(Object.fromEntries(TYPED_FEATURES.map(id => [id, input[id] === true]))) as TypedFeatureFlags;
}

/** A feature is on only if it was requested and its capability passed. The default is all off. */
export function resolveTypedFeatures(
  requested: unknown = {},
  capabilities: readonly TypedCapabilityStatus[] = [],
): TypedFeatureFlags {
  const flags = readTypedFeatures(requested);
  const passed = new Set(capabilities.filter(row => row?.status === 'pass').map(row => row.id));
  return Object.freeze(Object.fromEntries(
    TYPED_FEATURES.map(id => [id, flags[id] && passed.has(id)]),
  )) as TypedFeatureFlags;
}
