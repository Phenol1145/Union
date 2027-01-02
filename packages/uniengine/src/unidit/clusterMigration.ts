import type { MindMapDocument, MindMapNode } from '@uni/unimap-engine';
import { sharedPayload } from './sharedPayload.js';
import { computeUnimapNodePayloadSignature } from './unimapCluster.js';

type Input = { resourceId: string; document: MindMapDocument };
type Binding = { id: string; policy: string; status: string };
type Member<R> = { resourceId: R; docId: string; nodeId: string };

export interface ClusterMigrationGroup<R extends string | null = string | null> {
  key: string;
  members: Member<R>[];
  bindingIds: string[];
  reasons: string[];
}

export interface ClusterMigrationPlan {
  ready: ClusterMigrationGroup<string>[];
  review: ClusterMigrationGroup[];
}

interface Vertex {
  docId: string;
  nodeId: string;
  neighbours: Set<string>;
  bindings: Set<string>;
  reasons: Set<string>;
}

// Neither the legacy cluster key nor the umref id escapes ':' in its components.
function validId(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && !/[:\x00-\x1f\x7f]/.test(value);
}

function inspectPayload(node: MindMapNode, signatures: Set<string>, reasons: Set<string>): void {
  const data = node.data ?? {};
  if (data.shared !== undefined) reasons.add('already-shared');
  try {
    // Equal legacy text/style is insufficient for different logical types or formula nodes.
    signatures.add(JSON.stringify([
      computeUnimapNodePayloadSignature(node), data.valueType, data.typeId, data.math,
    ]));
    // Validate using the same encoder as apply. References, children and local presentation stay local.
    sharedPayload(node, 'cluster-migration', true);
  } catch {
    reasons.add('unsupported-payload');
  }
}

/**
 * Read-only preflight. A missing binding is unknown, even if indexing a document today
 * would create a two-way default. Never split a component across a protected reference.
 */
export function planClusterMigration(inputs: readonly Input[], policies: readonly Binding[]): ClusterMigrationPlan {
  const policyById = new Map<string, Binding | null>();
  for (const binding of policies) policyById.set(binding.id, policyById.has(binding.id) ? null : binding);

  const documents = new Set<string>();
  const resources = new Set<string>();
  const duplicateDocs = new Set<string>();
  const invalidDocs = new Set<string>();
  const duplicateResources = new Set<string>();
  const nodes = new Map<string, { resourceId: string; node: MindMapNode } | null>();
  const graph = new Map<string, Vertex>();

  function vertex(docId: string, nodeId: string): Vertex {
    const key = `${docId}:${nodeId}`;
    let v = graph.get(key);
    if (!v) {
      v = { docId, nodeId, neighbours: new Set(), bindings: new Set(), reasons: new Set() };
      graph.set(key, v);
    }
    if (!validId(docId) || !validId(nodeId)) v.reasons.add('invalid-identity');
    return v;
  }

  for (const { document, resourceId } of inputs) {
    if (documents.has(document.id)) duplicateDocs.add(document.id);
    if (resources.has(resourceId)) duplicateResources.add(resourceId);
    documents.add(document.id);
    resources.add(resourceId);
    const stack = [document.root];
    while (stack.length) {
      const node = stack.pop()!;
      for (const child of node.children ?? []) stack.push(child);
      const dst = `${document.id}:${node.id}`;
      // Apply indexes the entire document, including unrelated siblings.
      if (!node.id || typeof node.id !== 'string') invalidDocs.add(document.id);
      if (nodes.has(dst)) {
        duplicateDocs.add(document.id);
        nodes.set(dst, null);
      } else {
        nodes.set(dst, { resourceId, node });
      }

      const ref = node.data?.ref;
      if (ref === undefined) continue;
      const target = vertex(document.id, node.id);
      if (!ref || !validId(ref.docId) || !validId(ref.nodeId)) {
        target.reasons.add('invalid-reference');
        if (ref) target.reasons.add('invalid-identity');
        continue;
      }
      const src = `${ref.docId}:${ref.nodeId}`;
      if (src === dst) {
        target.reasons.add('invalid-reference');
        continue;
      }
      const source = vertex(ref.docId, ref.nodeId);
      target.neighbours.add(src);
      source.neighbours.add(dst);

      // Only the directed, exact source -> occurrence record is evidence of consent.
      const id = `umref:${src}::${dst}`;
      target.bindings.add(id);
      const binding = policyById.get(id);
      if (binding === undefined) target.reasons.add('missing-policy');
      else if (binding === null) target.reasons.add('ambiguous-policy');
      else {
        if (binding.policy !== 'two-way-lens') target.reasons.add(`policy:${binding.policy}`);
        if (binding.status !== 'clean') target.reasons.add(`status:${binding.status}`);
      }
    }
  }

  const plan: ClusterMigrationPlan = { ready: [], review: [] };
  const visited = new Set<string>();
  for (const key of [...graph.keys()].sort()) {
    if (visited.has(key)) continue;
    const stack = [key];
    const component: string[] = [];
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      component.push(id);
      for (const neighbour of graph.get(id)!.neighbours) stack.push(neighbour);
    }

    const reasons = new Set<string>();
    const bindings = new Set<string>();
    const signatures = new Set<string>();
    const members = component.sort().map((id) => {
      const { docId, nodeId, bindings: rows, reasons: issues } = graph.get(id)!;
      for (const row of rows) bindings.add(row);
      for (const issue of issues) reasons.add(issue);
      const match = nodes.get(id);
      if (match === undefined) reasons.add('missing-member');
      if (invalidDocs.has(docId)) reasons.add('invalid-identity');
      if (match === null || duplicateDocs.has(docId) || (match && duplicateResources.has(match.resourceId))) {
        reasons.add('ambiguous-member');
      }
      if (match) {
        if (!match.resourceId?.trim()) reasons.add('invalid-identity');
        inspectPayload(match.node, signatures, reasons);
      }
      return { resourceId: match?.resourceId ?? null, docId, nodeId };
    });
    if (signatures.size > 1) reasons.add('payload-conflict');
    const group = { key, bindingIds: [...bindings].sort(), reasons: [...reasons].sort() };
    if (!reasons.size && members.every((m): m is Member<string> => m.resourceId !== null)) {
      plan.ready.push({ ...group, members });
    } else {
      plan.review.push({ ...group, members });
    }
  }
  return plan;
}
