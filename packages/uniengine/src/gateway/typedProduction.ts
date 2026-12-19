import { createHash } from 'node:crypto';
import { compileBlock } from '@uni/presentation';
import {
  createMindMapDocument, createMindMapNode, isMindMapDocument, isMindMapNode, parseUmFile, serializeUmFile,
} from '@uni/unimap-engine';
import { readSnapshot, type Snapshot } from '@uni/unidataset/medium';
import { freezeSelection, SelectionError, type Scope, type SelectionGrant } from './typedSelection.js';

const text = { workspace: 'unimap', id: 'text', revision: '1' };
const schema = { workspace: 'unimap', id: 'NodeText', revision: '1' };
type Input = { format: 'um'; raw: string; nodeId: string };

function requireValue(ok: unknown, code: string): asserts ok {
  if (!ok) throw Object.assign(new Error(code), { code });
}

/** The publisher gets a closed value only. It cannot resolve pointers or write into storage. */
export function ingestSelection(
  source: Snapshot['origin'], scope: Scope & { authorizeExport(origin: Snapshot['origin']): boolean },
): { raw: string; snapshot: Snapshot } {
  requireValue('target' in source && source.selection.kind === 'cells', 'UNSUPPORTED_RANGE');
  const generation = scope.generation;
  const snapshot = freezeSelection(source, scope);
  requireValue(scope.authorizeExport(snapshot.origin) === true, 'ACCESS_DENIED');
  const block = compileBlock({ kind: 'snapshot', snapshot });
  requireValue(block.kind === 'table' && block.rows.length === 1 && block.columns.length === 1, 'UNSUPPORTED_RANGE');
  const cell = block.rows[0].cells[0];
  requireValue(cell.kind === 'value' && cell.type === 'text' && block.columns[0].schema.id === 'text', 'INVALID_VALUE');
  const root = createMindMapNode({ text: cell.value, data: { typeId: 'text' } });
  const raw = serializeUmFile(createMindMapDocument({ root }), { format: 'json' });
  requireValue(scope.authorizeExport(snapshot.origin) === true && generation === scope.generation &&
    generation === scope.currentGeneration(), 'ACCESS_REVOKED');
  return { raw, snapshot };
}

// A host can grant one cell in the .um nodes table. No live source identity is inferred from the file.
export function nodeGrant(raw: string, nodeId: string): SelectionGrant {
  requireValue(typeof raw === 'string' && Buffer.byteLength(raw) <= 1024 * 1024 &&
    !/[\uD800-\uDFFF]/u.test(raw), 'INVALID_ARTIFACT');
  requireValue(typeof nodeId === 'string' && !!nodeId.trim(), 'INVALID_ARTIFACT');
  const artifactDigest = createHash('sha256').update(raw).digest('hex');
  const origin = { artifactDigest, selection: { kind: 'cells' as const, rows: [nodeId], columns: ['text'] } };
  return { operation: 'produce', origin, schema: { ...schema }, dependencies: [{ ...text }] };
}

function parseText(raw: string, nodeId: string) {
  try {
    const file = parseUmFile(raw);
    requireValue(file.app === 'Unimap' && file.version === '1.0.0' && file.document.type === 'mindmap' &&
      isMindMapDocument(file.document), 'INVALID_ARTIFACT');
    const pending = [file.document.root];
    const known = new Set<string>();
    let chosen;
    while (pending.length) {
      const node = pending.pop()!;
      requireValue(isMindMapNode(node) && !!node.id.trim() && !known.has(node.id) &&
        known.size + pending.length + node.children.length < 2048, 'INVALID_ARTIFACT');
      known.add(node.id);
      if (node.id === nodeId) chosen = node;
      pending.push(...node.children);
    }
    const data = chosen?.data;
    requireValue(chosen && (data === undefined || (data && typeof data === 'object' && !Array.isArray(data) &&
      (!Object.hasOwn(data, 'valueType') || Reflect.get(data, 'valueType') === 'text'))), 'INVALID_ARTIFACT');
    return chosen.text;
  } catch {
    throw new SelectionError('SOURCE_MISMATCH');
  }
}

/** Map parsing is opt-in. The host must have granted this exact digest and node before parsing. */
export function selectNode({ format, raw, nodeId }: Input, scope: Omit<Scope, 'read'>): Snapshot {
  requireValue(format === 'um', 'UNSUPPORTED_FORMAT');
  const { origin } = nodeGrant(raw, nodeId);
  return freezeSelection(origin, {
    generation: scope.generation, currentGeneration: () => scope.currentGeneration(),
    grants: scope.grants, read() {
      const value = parseText(raw, nodeId);
      const content = { v: 1, kind: 'block', block: {
        kind: 'table', columns: [{ id: 'text', label: '正文', schema: text }],
        rows: [{ id: nodeId, cells: [{ v: 1, kind: 'value', type: 'text', value }] }],
      } };
      return readSnapshot({ content, schema, dependencies: [text], origin });
    },
  });
}
