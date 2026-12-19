import type { Pin, Scalar } from '@uni/unidataset/medium';

export type Path = (string | number)[];
export type Range = { offset: number; length: number };
export type ViewErrorCode =
  | 'INVALID_TEMPLATE' | 'DUPLICATE_KEY' | 'UNKNOWN_COMPONENT' | 'INVALID_PROP'
  | 'INVALID_SLOT' | 'INVALID_EVENT' | 'MISSING_FALLBACK' | 'INVALID_THEME'
  | 'SCHEMA_MISMATCH' | 'MISSING_FIELD' | 'AMBIGUOUS_FIELD';

export class ViewError extends TypeError {
  readonly code: ViewErrorCode;
  readonly path: Path;
  readonly range?: Range;

  constructor(code: ViewErrorCode, path: Path, range?: Range) {
    super(code + ' at $' + path.map(x => typeof x === 'number' ? '[' + x + ']' : '.' + x).join(''));
    this.name = 'ViewError';
    this.code = code;
    this.path = path;
    if (range) this.range = { offset: range.offset, length: range.length };
  }
}

/** Only called on data owned by this package. Never freeze host input. */
export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

export type Proposal = Readonly<{ key: string; event: 'select' | 'proposeEdit' | 'requestAction' }>;
type Prop = 'text' | 'texts' | 'degreeUnit' | 'integer' | 'resource' | 'code' | 'table';
type Slot = 'question' | 'answer' | 'title' | 'body' | 'fallback';
type Output = 'quiz' | 'report' | 'text' | 'angle' | 'figure' | 'code' | 'table';

interface Contract {
  v: 1;
  props: Record<string, Prop>;
  slots: Partial<Record<Slot, readonly Output[]>>;
  output: Output;
  events: readonly Proposal['event'][];
  capabilities: readonly string[];
  static: 'self' | 'both-sides' | 'fallback';
}

const inline = ['text', 'angle'] as const;
const blocks = [...inline, 'table', 'code', 'figure'] as const;
const leaf = { v: 1, slots: {}, events: [], capabilities: [], static: 'self' } as const;

/** Closed v1 built-ins. A template can use a contract but cannot register a component. */
export const components = freeze({
  Text: { ...leaf, output: 'text', props: { value: 'text' } },
  Sequence: { ...leaf, output: 'text', props: { items: 'texts', separator: 'text' } },
  Angle: {
    ...leaf, output: 'angle', props: { hundredths: 'integer', unit: 'degreeUnit' },
    events: ['proposeEdit'], capabilities: ['edit.propose'],
  },
  Code: { ...leaf, output: 'code', props: { block: 'code' } },
  Table: { ...leaf, output: 'table', props: { block: 'table' } },
  Figure: {
    v: 1, output: 'figure', props: { resource: 'resource', alt: 'text' }, slots: { fallback: inline },
    events: ['requestAction'], capabilities: ['action.request'], static: 'fallback',
  },
  Quiz: {
    v: 1, output: 'quiz', props: {}, slots: { question: blocks, answer: blocks },
    events: ['select'], capabilities: ['selection.emit'], static: 'both-sides',
  },
  Report: {
    ...leaf, output: 'report', props: {}, slots: { title: inline, body: [...blocks, 'quiz'] },
  },
} as const satisfies Record<string, Contract>);

export type ComponentName = keyof typeof components;
export type Binding = { readonly path: readonly { roleId: string; occurrenceId?: string }[] };
type Input<P> = P extends 'resource' ? string : P extends 'text' ? string | Binding : Binding;

type Contracts = typeof components;
export type TemplateNode = {
  [C in ComponentName]: {
    key: string;
    component: C;
    event?: Contracts[C]['events'][number];
  } & (keyof Contracts[C]['props'] extends never ? { props?: never } : {
    props: { [P in keyof Contracts[C]['props']]: Input<Contracts[C]['props'][P]> };
  }) & (keyof Contracts[C]['slots'] extends never ? { slots?: never } : {
    slots: { [S in keyof Contracts[C]['slots']]: readonly TemplateNode[] };
  })
}[ComponentName];

export interface ViewSpec {
  v: 1;
  id: string;
  revision: string;
  input: Pin;
  root: TemplateNode;
}

export interface Theme {
  id: string;
  revision: string;
  accent: string;
  gap: number;
}

type Attributes = {
  text: { text: string };
  angle: { hundredths: number; unit: '0.01 degree' };
  code: { language: string; source: string; firstLine?: number };
  table: {
    columns: readonly Readonly<{ id: string; label: string }>[];
    rows: readonly Readonly<{ id: string; cells: readonly Readonly<Scalar>[] }>[];
  };
};
type Data = {
  [K in Output | Slot]: { readonly kind: K; readonly attrs: K extends keyof Attributes
    ? Readonly<Attributes[K]> : Readonly<Record<string, never>> }
}[Output | Slot];
export type Header = Data & { readonly key: string; readonly alt?: string; readonly resourceKey?: string };
export type DocNode = Header & { readonly children: readonly DocNode[] };
