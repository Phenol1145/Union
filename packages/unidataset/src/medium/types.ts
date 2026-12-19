/** The v1 wire format is independent of graph storage, UI state and host permissions. */
export type Pin = { workspace: string; id: string; revision: string };

export type Scalar =
  | { type: 'text'; value: string }
  | { type: 'integer'; value: number }
  | { type: 'number'; value: number }
  | { type: 'boolean'; value: boolean }
  | { type: 'date'; value: string }
  | { type: 'null'; value: null };

export type MediumSelection =
  | { kind: 'object' }
  | { kind: 'cells'; rows: string[]; columns: string[] }
  | { kind: 'lines'; start: number; end: number };

export type Source = { target: Pin; selection: MediumSelection };
export type Origin = Source | { artifactDigest: string; selection: MediumSelection };

export type Field = { occurrenceId: string; roleId: string; order: number; input: Medium };
export type Block =
  | { kind: 'code'; language: string; source: string; firstLine?: number }
  | { kind: 'table'; columns: { id: string; label: string; schema: Pin }[];
      rows: { id: string; cells: Medium[] }[] };

export type Medium = { v: 1 } & (
  | ({ kind: 'value' } & Scalar)
  | ({ kind: 'ref' } & Source)
  | { kind: 'hole'; expected: Pin; path: string[] }
  | { kind: 'record'; schema: Pin; fields: Field[] }
  | { kind: 'block'; block: Block }
);

type Frozen<T> = { readonly [K in keyof T]: Frozen<T[K]> };

/** Host metadata stays with the immutable snapshot. Only selected content is passed to views. */
export type Snapshot = Frozen<{
  content: Medium;
  dependencies: Pin[];
  schema: Pin;
  origin: Origin;
}>;

export type MediumErrorCode =
  | 'UNSUPPORTED_VERSION' | 'UNKNOWN_KIND' | 'INVALID_SHAPE' | 'INVALID_VALUE'
  | 'DUPLICATE_ID' | 'INVALID_RANGE' | 'TOO_DEEP' | 'UNRESOLVED'
  | 'SCHEMA_MISMATCH' | 'SELECTION_MISMATCH';

export type MediumPath = (string | number)[];
