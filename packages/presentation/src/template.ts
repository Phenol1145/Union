import { findNodeAtLocation, getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser';
import {
  components, freeze, ViewError, type ComponentName, type DocNode, type Path,
  type Theme, type ViewErrorCode, type ViewSpec,
} from './contracts.js';

// Only frozen parsed templates have a corresponding text buffer. A visual edit
// creates a new object, so its paths cannot accidentally point into stale text.
const sources = new WeakMap<ViewSpec, Node>();

function located<T>(source: Node | undefined, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (source && error instanceof ViewError && !error.range) {
      const path = error.path.slice();
      let node = findNodeAtLocation(source, path);
      while (!node && path.length) {
        path.pop();
        node = findNodeAtLocation(source, path);
      }
      throw new ViewError(error.code, error.path, node);
    }
    throw error;
  }
}

function fail(path: Path, code: ViewErrorCode = 'INVALID_TEMPLATE'): never {
  throw new ViewError(code, path);
}

type Obj = Record<string, unknown>;
const keyPattern = /^[\w-][\w.-]{0,127}$/;

// Reject accessors, functions and foreign objects before any serialization or Vue calls.
function detached(raw: unknown) {
  let budget = 16_384;
  function clone(value: unknown, path: Path): unknown {
    if (--budget < 0 || path.length > 64) fail(path);
    if (typeof value === 'string' || typeof value === 'number') return value;
    if (!value || typeof value !== 'object') fail(path);
    function child(key: string | number) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc?.enumerable || !('value' in desc)) fail([...path, key]);
      return clone(desc.value, [...path, key]);
    }
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value)) {
      if (keys.length !== value.length + 1 || value.length > budget) fail(path);
      return Array.from({ length: value.length }, (_, i) => child(i));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail(path);
    return Object.fromEntries(keys.map(key => {
      if (typeof key !== 'string') fail(path);
      return [key, child(key)];
    }));
  }
  return clone(raw, []);
}

function object(raw: unknown, path: Path, keys: string[], code: ViewErrorCode = 'INVALID_TEMPLATE'): Obj {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(path, code);
  for (const key of Object.keys(raw)) if (!keys.includes(key)) fail([...path, key], code);
  return raw as Obj;
}

function id(value: unknown, path: Path) {
  if (typeof value !== 'string' || !value.trim()) fail(path);
}

function prop(value: unknown, kind: string, path: Path) {
  if (kind === 'resource') {
    if (typeof value !== 'string' || !keyPattern.test(value)) fail(path, 'INVALID_PROP');
    return;
  }
  if (kind === 'text' && typeof value === 'string') {
    if (/<[!/?a-z]|\{\{/i.test(value)) fail(path, 'INVALID_PROP');
    return;
  }
  const binding = object(value, path, ['path'], 'INVALID_PROP');
  if (!Array.isArray(binding.path)) fail(path, 'INVALID_PROP');
  binding.path.forEach((step, i) => {
    const at = [...path, 'path', i];
    const field = object(step, at, ['roleId', 'occurrenceId'], 'INVALID_PROP');
    id(field.roleId, [...at, 'roleId']);
    if (Object.hasOwn(field, 'occurrenceId')) id(field.occurrenceId, [...at, 'occurrenceId']);
  });
}

function checkNode(raw: unknown, path: Path, keys: Set<string>, allowed?: readonly string[]) {
  const node = object(raw, path, ['component', 'key', 'event', 'props', 'slots']);
  if (typeof node.component !== 'string' || !Object.hasOwn(components, node.component)) {
    fail([...path, 'component'], 'UNKNOWN_COMPONENT');
  }
  const spec = components[node.component as ComponentName];
  if (allowed && !allowed.includes(spec.output)) fail(path, 'INVALID_SLOT');
  if (typeof node.key !== 'string' || !keyPattern.test(node.key)) fail([...path, 'key']);
  if (keys.has(node.key)) fail([...path, 'key'], 'DUPLICATE_KEY');
  keys.add(node.key);
  if (node.event !== undefined && !spec.events.some(event => event === node.event)) {
    fail([...path, 'event'], 'INVALID_EVENT');
  }

  const props = object(node.props ?? {}, [...path, 'props'], Object.keys(spec.props), 'INVALID_PROP');
  for (const [key, kind] of Object.entries(spec.props)) {
    prop(props[key], kind, [...path, 'props', key]);
  }
  const slots = object(node.slots ?? {}, [...path, 'slots'], Object.keys(spec.slots), 'INVALID_SLOT');
  for (const [name, kinds] of Object.entries(spec.slots)) {
    const at = [...path, 'slots', name];
    const list = slots[name];
    if (!Array.isArray(list) || !list.length) {
      fail(at, spec.static === 'fallback' ? 'MISSING_FALLBACK' : 'INVALID_SLOT');
    }
    list.forEach((child, i) => checkNode(child, [...at, i], keys, kinds));
  }
}

function validated(raw: unknown): ViewSpec {
  const view = object(detached(raw), [], ['v', 'id', 'revision', 'input', 'root']);
  if (view.v !== 1) fail(['v']);
  id(view.id, ['id']);
  id(view.revision, ['revision']);
  const input = object(view.input, ['input'], ['workspace', 'id', 'revision']);
  for (const key of ['workspace', 'id', 'revision']) id(input[key], ['input', key]);
  checkNode(view.root, ['root'], new Set());
  return freeze(view) as unknown as ViewSpec;
}

export function withTemplate<T>(view: ViewSpec, read: (safe: ViewSpec) => T): T {
  const source = sources.get(view);
  return located(source, () => read(source ? view : validated(view)));
}

function rejectDuplicates(node: Node, path: Path) {
  if (path.length > 64) throw new ViewError('INVALID_TEMPLATE', path, node);
  if (node.type === 'object') {
    const seen = new Set<string>();
    for (const entry of node.children ?? []) {
      const [key, value] = entry.children!;
      if (seen.has(key.value)) throw new ViewError('DUPLICATE_KEY', [...path, key.value], key);
      seen.add(key.value);
      rejectDuplicates(value, [...path, key.value]);
    }
  } else if (node.type === 'array') {
    node.children?.forEach((child, i) => rejectDuplicates(child, [...path, i]));
  }
}

/** .uview v1 is strict JSON. Never send user text through the Vue compiler. */
export function parseTemplate(text: string): ViewSpec {
  if (typeof text !== 'string' || text.length > 1_000_000) fail([]);
  const errors: ParseError[] = [];
  let tree: Node | undefined;
  try {
    tree = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  } catch {
    fail([]);
  }
  if (!tree || errors.length) throw new ViewError('INVALID_TEMPLATE', [], errors[0]);
  rejectDuplicates(tree, []);
  const view = located(tree, () => validated(getNodeValue(tree)));
  sources.set(view, tree);
  return view;
}

export function printTemplate(view: ViewSpec): string {
  return withTemplate(view, safe => JSON.stringify(safe, null, 2));
}

export function applyTheme(doc: DocNode, input: Theme) {
  const theme = object(detached(input), [], ['id', 'revision', 'accent', 'gap'], 'INVALID_THEME');
  id(theme.id, ['id']);
  id(theme.revision, ['revision']);
  if (typeof theme.accent !== 'string' || !/^#[\da-f]{6}$/i.test(theme.accent)) fail(['accent'], 'INVALID_THEME');
  if (typeof theme.gap !== 'number' || !Number.isInteger(theme.gap) || theme.gap < 0 || theme.gap > 128) {
    fail(['gap'], 'INVALID_THEME');
  }
  return Object.freeze({ doc, theme: Object.freeze(theme) as unknown as Readonly<Theme> });
}
