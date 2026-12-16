/**
 * UniManager Graph Queries - openCypher + cycle-safe BFS traversal for blocking chains & cross-module lineage
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { CypherEdgeValue, CypherNodeValue, PointerNode } from '../kernels/index.js';
import type { ManagerStore } from './store.js';
import {
  MANAGER_BLOCKS_REL,
  type ManagerBlockingChainResult,
  type ManagerBlockingPath,
  type ManagerDependencyGraphResult,
  type ManagerLinksGraphEdge,
  type ManagerLinksGraphResult,
} from './types.js';

function cypherNodeToPointerNode(node: CypherNodeValue): PointerNode {
  return {
    id: node.id,
    kind: node.kind,
    label: node.label,
    props: node.props,
    contentHash: node.contentHash,
    canonicalHash: node.canonicalHash,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}

function cypherEdgeToGraphEdge(edge: CypherEdgeValue): ManagerLinksGraphEdge {
  return {
    id: edge.id,
    srcId: edge.srcId,
    dstId: edge.dstId,
    relType: edge.relType,
    props: edge.props,
    createdAt: edge.createdAt,
  };
}

export class ManagerGraphQueries {
  constructor(private readonly store: ManagerStore) {}

  private identifierForNode(node: PointerNode): string {
    const p = node.props;
    if (typeof p.identifier === 'string' && p.identifier) return p.identifier;
    if (typeof p.key === 'string' && p.key) return p.key;
    return node.label || node.id;
  }

  /**
   * Queries direct incoming and outgoing semantic links around a PointerNode via DbKernel.cypher.
   */
  public getIssueLinksGraph(idOrPtr: string): ManagerLinksGraphResult {
    const root = this.store.resolvePointer(idOrPtr);
    if (!root) {
      throw new Error(`Pointer or entity not found: ${idOrPtr}`);
    }

    const outRows = this.store.kernels.db.cypher<{ r: CypherEdgeValue; dst: CypherNodeValue }>(
      'MATCH (src {id: $id})-[r]->(dst) RETURN r, dst ORDER BY r.createdAt ASC',
      { id: root.id }
    );
    const inRows = this.store.kernels.db.cypher<{ src: CypherNodeValue; r: CypherEdgeValue }>(
      'MATCH (src)-[r]->(dst {id: $id}) RETURN src, r ORDER BY r.createdAt ASC',
      { id: root.id }
    );

    const nodeMap = new Map<string, PointerNode>([[root.id, root]]);
    const edgeMap = new Map<string, ManagerLinksGraphEdge>();
    const outgoing: ManagerLinksGraphEdge[] = [];
    const incoming: ManagerLinksGraphEdge[] = [];

    for (const row of outRows) {
      const dst = cypherNodeToPointerNode(row.dst);
      const edge = cypherEdgeToGraphEdge(row.r);
      nodeMap.set(dst.id, dst);
      if (!edgeMap.has(edge.id)) {
        edgeMap.set(edge.id, edge);
        outgoing.push(edge);
      }
    }

    for (const row of inRows) {
      const src = cypherNodeToPointerNode(row.src);
      const edge = cypherEdgeToGraphEdge(row.r);
      nodeMap.set(src.id, src);
      if (!edgeMap.has(edge.id)) {
        edgeMap.set(edge.id, edge);
      }
      if (!incoming.some((e) => e.id === edge.id)) {
        incoming.push(edge);
      }
    }

    return {
      root,
      nodes: Array.from(nodeMap.values()),
      edges: Array.from(edgeMap.values()),
      outgoing,
      incoming,
    };
  }

  /**
   * Computes transitive BLOCKS critical-path chains (upstream blockers & downstream blocked)
   * using DbKernel.cypher variable-length path matching plus cycle-safe BFS path reconstruction.
   */
  public getBlockingChain(
    issueIdOrPtr: string,
    options: { maxDepth?: number } = {}
  ): ManagerBlockingChainResult {
    const target = this.store.resolvePointer(issueIdOrPtr);
    if (!target) {
      throw new Error(`Target issue or pointer not found: ${issueIdOrPtr}`);
    }

    const safeDepth = Math.max(1, Math.min(Math.floor(options.maxDepth ?? 16), 64));

    // Variable-length openCypher reachability (with SQLite WITH RECURSIVE cycle guard)
    const cypherUpstream = this.store.kernels.db.cypher<{ blocker: CypherNodeValue }>(
      `MATCH (blocker)-[:${MANAGER_BLOCKS_REL}*1..${safeDepth}]->(dst {id: $id}) RETURN DISTINCT blocker ORDER BY blocker.createdAt ASC`,
      { id: target.id }
    );
    const cypherDownstream = this.store.kernels.db.cypher<{ blocked: CypherNodeValue }>(
      `MATCH (src {id: $id})-[:${MANAGER_BLOCKS_REL}*1..${safeDepth}]->(blocked) RETURN DISTINCT blocked ORDER BY blocked.createdAt ASC`,
      { id: target.id }
    );

    const nodeCache = new Map<string, PointerNode>([[target.id, target]]);
    for (const row of cypherUpstream) {
      const n = cypherNodeToPointerNode(row.blocker);
      nodeCache.set(n.id, n);
    }
    for (const row of cypherDownstream) {
      const n = cypherNodeToPointerNode(row.blocked);
      nodeCache.set(n.id, n);
    }

    const resolveCachedNode = (id: string): PointerNode | null => {
      const cached = nodeCache.get(id);
      if (cached) return cached;
      const loaded = this.store.kernels.pointer.getNode(id);
      if (loaded) nodeCache.set(id, loaded);
      return loaded;
    };

    const collectedEdges = new Map<string, ManagerLinksGraphEdge>();
    const cycleNodes = new Set<string>();
    let hasCycle = false;

    const traverseBfs = (
      direction: 'upstream' | 'downstream'
    ): { reachable: PointerNode[]; paths: ManagerBlockingPath[] } => {
      const visited = new Set<string>([target.id]);
      const reachableMap = new Map<string, PointerNode>();
      const paths: ManagerBlockingPath[] = [];
      const queue: Array<{ nodeId: string; chain: string[]; depth: number }> = [
        { nodeId: target.id, chain: [target.id], depth: 0 },
      ];

      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (curr.depth >= safeDepth) continue;

        const hopRows =
          direction === 'upstream'
            ? this.store.kernels.db.cypher<{ neighbor: CypherNodeValue; r: CypherEdgeValue }>(
                `MATCH (neighbor)-[r:${MANAGER_BLOCKS_REL}]->(cur {id: $id}) RETURN neighbor, r ORDER BY r.createdAt ASC`,
                { id: curr.nodeId }
              )
            : this.store.kernels.db.cypher<{ neighbor: CypherNodeValue; r: CypherEdgeValue }>(
                `MATCH (cur {id: $id})-[r:${MANAGER_BLOCKS_REL}]->(neighbor) RETURN neighbor, r ORDER BY r.createdAt ASC`,
                { id: curr.nodeId }
              );

        for (const row of hopRows) {
          const neighbor = cypherNodeToPointerNode(row.neighbor);
          const edge = cypherEdgeToGraphEdge(row.r);
          nodeCache.set(neighbor.id, neighbor);
          collectedEdges.set(edge.id, edge);

          if (curr.chain.includes(neighbor.id)) {
            hasCycle = true;
            cycleNodes.add(neighbor.id);
            cycleNodes.add(curr.nodeId);
            continue;
          }

          if (!visited.has(neighbor.id)) {
            visited.add(neighbor.id);
            reachableMap.set(neighbor.id, neighbor);
            const nextChain = [...curr.chain, neighbor.id];
            const orderedIds =
              direction === 'upstream' ? [...nextChain].reverse() : nextChain;
            paths.push({
              nodeIds: orderedIds,
              identifiers: orderedIds.map((id) => {
                const n = resolveCachedNode(id);
                return n ? this.identifierForNode(n) : id;
              }),
              depth: curr.depth + 1,
            });
            queue.push({
              nodeId: neighbor.id,
              chain: nextChain,
              depth: curr.depth + 1,
            });
          }
        }
      }

      // Ensure Cypher-discovered nodes are always included even if beyond BFS order
      const cypherList = direction === 'upstream' ? cypherUpstream : cypherDownstream;
      for (const row of cypherList) {
        const raw = 'blocker' in row ? row.blocker : row.blocked;
        const n = cypherNodeToPointerNode(raw);
        if (!reachableMap.has(n.id) && n.id !== target.id) {
          reachableMap.set(n.id, n);
        }
      }

      return {
        reachable: Array.from(reachableMap.values()),
        paths,
      };
    };

    const upstream = traverseBfs('upstream');
    const downstream = traverseBfs('downstream');

    return {
      target,
      upstreamBlockers: upstream.reachable,
      downstreamBlocked: downstream.reachable,
      upstreamPaths: upstream.paths,
      downstreamPaths: downstream.paths,
      edges: Array.from(collectedEdges.values()),
      hasCycle,
      cycleNodeIds: Array.from(cycleNodes),
    };
  }

  /**
   * Computes project-level dependency graph (BLOCKS / IMPLEMENTS / DERIVED_FROM / EXECUTED_BY)
   * with cycle detection and root-blocker identification.
   */
  public getProjectDependencyGraph(projectIdOrKey: string): ManagerDependencyGraphResult {
    const project = this.store.getProject(projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${projectIdOrKey}`);
    }

    const issues = this.store.listIssues({ projectId: project.id, limit: 10000 });
    const modules = this.store.listModules(project.id);
    const milestones = this.store.listMilestones(project.id);

    const nodeMap = new Map<string, PointerNode>();
    for (const iss of issues) {
      const n = this.store.kernels.pointer.getNode(iss.pointerId);
      if (n) nodeMap.set(n.id, n);
    }
    for (const mod of modules) {
      const n = this.store.kernels.pointer.getNode(mod.pointerId);
      if (n) nodeMap.set(n.id, n);
    }
    for (const ms of milestones) {
      const n = this.store.kernels.pointer.getNode(ms.pointerId);
      if (n) nodeMap.set(n.id, n);
    }

    const edgeMap = new Map<string, ManagerLinksGraphEdge>();
    const blocksAdj = new Map<string, string[]>();
    const blocksInDegree = new Map<string, number>();

    for (const ptrId of nodeMap.keys()) {
      blocksAdj.set(ptrId, []);
      blocksInDegree.set(ptrId, 0);
    }

    for (const ptrId of Array.from(nodeMap.keys())) {
      const outRows = this.store.kernels.db.cypher<{ r: CypherEdgeValue; dst: CypherNodeValue }>(
        'MATCH (src {id: $id})-[r]->(dst) RETURN r, dst',
        { id: ptrId }
      );
      for (const row of outRows) {
        if (row.r.relType === 'CONTAINS') continue;
        const dst = cypherNodeToPointerNode(row.dst);
        const edge = cypherEdgeToGraphEdge(row.r);
        nodeMap.set(dst.id, dst);
        edgeMap.set(edge.id, edge);
        if (edge.relType === MANAGER_BLOCKS_REL) {
          const list = blocksAdj.get(edge.srcId) ?? [];
          list.push(edge.dstId);
          blocksAdj.set(edge.srcId, list);
          blocksInDegree.set(edge.dstId, (blocksInDegree.get(edge.dstId) ?? 0) + 1);
          if (!blocksInDegree.has(edge.srcId)) blocksInDegree.set(edge.srcId, 0);
        }
      }
    }

    // Cycle-safe DFS on BLOCKS subgraph
    const color = new Map<string, 0 | 1 | 2>();
    const cycleNodeIds = new Set<string>();
    let hasCycle = false;

    const dfs = (u: string): void => {
      color.set(u, 1);
      for (const v of blocksAdj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          hasCycle = true;
          cycleNodeIds.add(u);
          cycleNodeIds.add(v);
        } else if (c === 0) {
          dfs(v);
        }
      }
      color.set(u, 2);
    };

    for (const id of blocksAdj.keys()) {
      if ((color.get(id) ?? 0) === 0) dfs(id);
    }

    const rootBlockers: PointerNode[] = [];
    for (const [id, outList] of blocksAdj.entries()) {
      if (outList.length > 0 && (blocksInDegree.get(id) ?? 0) === 0) {
        const n = nodeMap.get(id);
        if (n) rootBlockers.push(n);
      }
    }

    return {
      project,
      nodes: Array.from(nodeMap.values()),
      edges: Array.from(edgeMap.values()),
      rootBlockers,
      hasCycle,
      cycleNodeIds: Array.from(cycleNodeIds),
    };
  }
}
