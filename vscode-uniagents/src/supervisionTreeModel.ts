/**
 * Pure `.um`-style Supervision Tree Outliner model (zero `vscode` imports).
 *
 * Designed for both Node `--test` unit verification and Webview outliner behavior:
 * - Tab: spawn subordinate child agent under the selected node
 * - Enter: on a root-level node (`depth === 0`), spawn a NEW ROOT session (`parentSlotId = null`);
 *   on a non-root node (`depth > 0`), spawn a sibling peer agent under the same parent
 * - Shift+Tab: outdent selected agent to its grandparent (or root)
 * - Arrow keys: linear traversal (`up`/`down`) and tree folding/jumping (`left`/`right`)
 * - `.um` formatting: 2-space indented hierarchical outline text
 */

export interface SupervisionTreeNode {
  slotId: string;
  name: string;
  parentSlotId?: string | null;
  status: string;
  epochNumber: number;
  modelLabel: string;
  epochCount?: number;
  mailboxCount?: number;
}

export interface FlattenedTreeRow {
  node: SupervisionTreeNode;
  depth: number;
  parentSlotId: string | null;
  prevSiblingSlotId: string | null;
  nextSiblingSlotId: string | null;
  hasChildren: boolean;
  collapsed: boolean;
  index: number;
}

/**
 * Flatten a supervision tree in depth-first pre-order with cycle protection.
 * Skips descending into children when `collapsedIds.has(node.slotId)`.
 */
export function flattenSupervisionTree(
  nodes: SupervisionTreeNode[],
  collapsedIds: ReadonlySet<string> = new Set()
): FlattenedTreeRow[] {
  if (!Array.isArray(nodes) || nodes.length === 0) return [];

  const byId = new Map<string, SupervisionTreeNode>();
  for (const node of nodes) {
    if (node && node.slotId && !byId.has(node.slotId)) {
      byId.set(node.slotId, node);
    }
  }

  const childrenMap = new Map<string, SupervisionTreeNode[]>();
  const roots: SupervisionTreeNode[] = [];
  for (const node of byId.values()) {
    const pid = node.parentSlotId ?? null;
    if (pid && pid !== node.slotId && byId.has(pid)) {
      const list = childrenMap.get(pid) ?? [];
      list.push(node);
      childrenMap.set(pid, list);
    } else {
      roots.push(node);
    }
  }

  const out: FlattenedTreeRow[] = [];
  const visited = new Set<string>();

  const walkGroup = (
    group: SupervisionTreeNode[],
    depth: number,
    effectiveParentId: string | null,
    emit: boolean
  ): void => {
    const activeSiblings = group.filter((n) => !visited.has(n.slotId));
    for (let i = 0; i < activeSiblings.length; i += 1) {
      const node = activeSiblings[i];
      if (visited.has(node.slotId)) continue;
      visited.add(node.slotId);

      const rawKids = childrenMap.get(node.slotId) ?? [];
      const kids = rawKids.filter((k) => !visited.has(k.slotId));
      const hasChildren = kids.length > 0;
      const collapsed = hasChildren && collapsedIds.has(node.slotId);

      if (emit) {
        out.push({
          node,
          depth,
          parentSlotId: effectiveParentId,
          prevSiblingSlotId: i > 0 ? activeSiblings[i - 1].slotId : null,
          nextSiblingSlotId: i + 1 < activeSiblings.length ? activeSiblings[i + 1].slotId : null,
          hasChildren,
          collapsed,
          index: out.length,
        });
      }

      if (hasChildren) {
        walkGroup(kids, depth + 1, node.slotId, emit && !collapsed);
      }
    }
  };

  walkGroup(roots, 0, null, true);

  // Cycle fallback: any nodes still unvisited form disconnected cycles; surface them at root depth.
  const leftover = Array.from(byId.values()).filter((n) => !visited.has(n.slotId));
  if (leftover.length > 0) {
    walkGroup(leftover, 0, null, true);
  }

  return out;
}

/**
 * Resolve `parentSlotId` when pressing `Tab` (spawn a subordinate child agent).
 * Returns `selectedSlotId` when selected in `rows`, or `undefined` for root.
 */
export function resolveTabSpawnParent(
  rows: FlattenedTreeRow[],
  selectedSlotId?: string | null
): string | undefined {
  if (!selectedSlotId) return undefined;
  const found = rows.find((r) => r.node.slotId === selectedSlotId);
  return found ? found.node.slotId : undefined;
}

/**
 * Resolve `parentSlotId` when pressing `Enter`:
 * - On a root-level node (`depth === 0` or `parentSlotId == null`), returns `null`
 *   so the dashboard spawns a NEW ROOT session (`parentSlotId = null`).
 * - On a non-root node (`depth > 0`), returns `found.parentSlotId`
 *   so the dashboard spawns a sibling peer under the same parent.
 * - When nothing is selected or `selectedSlotId` is not found, returns `null` (new root).
 */
export function resolveEnterSpawnParent(
  rows: FlattenedTreeRow[],
  selectedSlotId?: string | null
): string | null {
  if (!selectedSlotId) return null;
  const found = rows.find((r) => r.node.slotId === selectedSlotId);
  if (!found || found.depth === 0 || !found.parentSlotId) return null;
  return found.parentSlotId;
}

/**
 * Resolve `Shift+Tab` outdent target parent for the selected node.
 */
export function resolveShiftTabOutdentParent(
  rows: FlattenedTreeRow[],
  selectedSlotId: string
): { canOutdent: boolean; newParentSlotId: string | null } {
  const row = rows.find((r) => r.node.slotId === selectedSlotId);
  if (!row || row.depth === 0 || row.parentSlotId == null) {
    return { canOutdent: false, newParentSlotId: null };
  }
  const parentRow = rows.find((r) => r.node.slotId === row.parentSlotId);
  return {
    canOutdent: true,
    newParentSlotId: parentRow?.parentSlotId ?? null,
  };
}

/**
 * Resolve `.um`-style arrow navigation (`up` / `down` / `left` / `right`) and fold toggling.
 */
export function resolveArrowNav(
  rows: FlattenedTreeRow[],
  selectedSlotId: string | null | undefined,
  direction: 'up' | 'down' | 'left' | 'right',
  collapsedIds: ReadonlySet<string> = new Set()
): { nextSlotId: string | null; toggleCollapseSlotId?: string; collapse?: boolean } {
  if (rows.length === 0) return { nextSlotId: null };
  const idx = selectedSlotId ? rows.findIndex((r) => r.node.slotId === selectedSlotId) : -1;
  if (idx < 0) {
    return { nextSlotId: rows[0].node.slotId };
  }

  const cur = rows[idx];
  if (direction === 'up') {
    return { nextSlotId: rows[Math.max(0, idx - 1)].node.slotId };
  }
  if (direction === 'down') {
    return { nextSlotId: rows[Math.min(rows.length - 1, idx + 1)].node.slotId };
  }

  const isCollapsed = cur.collapsed || collapsedIds.has(cur.node.slotId);
  if (direction === 'left') {
    if (cur.hasChildren && !isCollapsed) {
      return {
        nextSlotId: cur.node.slotId,
        toggleCollapseSlotId: cur.node.slotId,
        collapse: true,
      };
    }
    return { nextSlotId: cur.parentSlotId ?? cur.node.slotId };
  }

  // direction === 'right'
  if (cur.hasChildren && isCollapsed) {
    return {
      nextSlotId: cur.node.slotId,
      toggleCollapseSlotId: cur.node.slotId,
      collapse: false,
    };
  }
  const firstChild = rows[idx + 1];
  if (firstChild && firstChild.parentSlotId === cur.node.slotId) {
    return { nextSlotId: firstChild.node.slotId };
  }
  return { nextSlotId: cur.node.slotId };
}

/**
 * Format supervision tree nodes into 2-space indented `.um`-style hierarchical outline text.
 */
export function formatSupervisionUm(nodes: SupervisionTreeNode[]): string {
  const rows = flattenSupervisionTree(nodes);
  return rows
    .map((row) => {
      const indent = '  '.repeat(row.depth);
      return `${indent}${row.node.name} [${row.node.status} · Epoch #${row.node.epochNumber} · ${row.node.modelLabel}]`;
    })
    .join('\n');
}
