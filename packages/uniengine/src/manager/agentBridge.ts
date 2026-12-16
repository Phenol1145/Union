/**
 * UniManager Agent Bridge - Assembles cross-module context and dispatches ManagerIssues to UniAgents
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { PointerNode } from '../kernels/index.js';
import type { ManagerGraphQueries } from './cypherQueries.js';
import type { ManagerStore } from './store.js';
import {
  MANAGER_DERIVED_FROM_REL,
  MANAGER_EXECUTED_BY_REL,
  MANAGER_IMPLEMENTS_REL,
  type ManagerAgentDispatchContext,
  type ManagerAgentDispatchFn,
  type ManagerDispatchAgentInput,
  type ManagerDispatchAgentResponse,
} from './types.js';

export class ManagerAgentBridge {
  constructor(
    private readonly store: ManagerStore,
    private readonly queries: ManagerGraphQueries,
    private readonly defaultDispatchFn?: ManagerAgentDispatchFn,
    private readonly roots: {
      workspaceRoot?: string;
      materialsRoot?: string;
      productRoot?: string;
    } = {}
  ) {}

  public assembleContext(issueIdOrIdentifier: string): ManagerAgentDispatchContext {
    const issue = this.store.getIssue(issueIdOrIdentifier);
    if (!issue) {
      throw new Error(`Issue not found: ${issueIdOrIdentifier}`);
    }
    const project = this.store.getProject(issue.projectId);
    if (!project) {
      throw new Error(`Project not found: ${issue.projectId}`);
    }
    const comments = this.store.listComments(issue.id);
    const linksGraph = this.queries.getIssueLinksGraph(issue.pointerId);
    const blockingChain = this.queries.getBlockingChain(issue.pointerId);

    const nodeById = new Map<string, PointerNode>();
    for (const n of linksGraph.nodes) {
      nodeById.set(n.id, n);
    }

    const derivedFromNodes: PointerNode[] = [];
    const implementsNodes: PointerNode[] = [];
    const linkedMaterials: PointerNode[] = [];
    const linkedSpecs: PointerNode[] = [];

    for (const edge of linksGraph.outgoing) {
      const dst = nodeById.get(edge.dstId);
      if (!dst) continue;
      if (edge.relType === MANAGER_DERIVED_FROM_REL) {
        derivedFromNodes.push(dst);
        if (dst.kind.startsWith('material.') || dst.kind.startsWith('quote.')) {
          linkedMaterials.push(dst);
        }
      } else if (edge.relType === MANAGER_IMPLEMENTS_REL) {
        implementsNodes.push(dst);
        linkedSpecs.push(dst);
      }
    }

    for (const edge of linksGraph.incoming) {
      const src = nodeById.get(edge.srcId);
      if (!src) continue;
      if (edge.relType === MANAGER_IMPLEMENTS_REL && !linkedSpecs.some((n) => n.id === src.id)) {
        linkedSpecs.push(src);
      }
    }

    return {
      issue,
      project,
      comments,
      linkedMaterials,
      linkedSpecs,
      blockingIssues: blockingChain.upstreamBlockers,
      blockedByIssues: blockingChain.downstreamBlocked,
      derivedFromNodes,
      implementsNodes,
      workspaceRoot: this.roots.workspaceRoot,
      materialsRoot: this.roots.materialsRoot,
      productRoot: this.roots.productRoot,
    };
  }

  private ensureAgentSessionNode(agentRef: string, sessionSlotId?: string): PointerNode {
    const alias = `agent://session/${sessionSlotId ?? agentRef}`;
    const existing = this.store.kernels.pointer.resolve(alias);
    if (existing) return existing;
    return this.store.kernels.pointer.createAtom({
      kind: 'agent.session',
      label: sessionSlotId ? `${agentRef} (${sessionSlotId})` : agentRef,
      alias,
      props: {
        agentRef,
        sessionSlotId: sessionSlotId ?? null,
      },
    });
  }

  public async dispatchAgent(
    input: ManagerDispatchAgentInput
  ): Promise<ManagerDispatchAgentResponse> {
    const context = this.assembleContext(input.issueIdOrIdentifier);
    const dispatchFn = input.dispatchFn ?? this.defaultDispatchFn;
    if (!dispatchFn) {
      return {
        ok: false,
        dispatched: false,
        issue: context.issue,
        error: 'Agent dispatch callback is not configured',
      };
    }

    const agentRef = input.agentRef?.trim() || 'agent:default';
    const nextAssignees = context.issue.assigneeRefs.includes(agentRef)
      ? context.issue.assigneeRefs
      : [...context.issue.assigneeRefs, agentRef];

    let currentIssue = this.store.updateIssue({
      idOrIdentifier: context.issue.id,
      assigneeRefs: nextAssignees,
      stateGroup: 'started',
      stateName: 'In Progress',
    });

    const preSessionNode = this.ensureAgentSessionNode(agentRef);
    this.store.addLink({
      srcIdOrAlias: currentIssue.pointerId,
      dstIdOrAlias: preSessionNode.id,
      relType: MANAGER_EXECUTED_BY_REL,
      props: { agentRef, status: 'dispatched' },
    });

    const refreshedContext = {
      ...context,
      issue: currentIssue,
    };

    try {
      const result = await dispatchFn(refreshedContext, {
        agentRef,
        instructions: input.instructions,
      });

      if (result.sessionSlotId) {
        const slotNode = this.ensureAgentSessionNode(agentRef, result.sessionSlotId);
        this.store.addLink({
          srcIdOrAlias: currentIssue.pointerId,
          dstIdOrAlias: slotNode.id,
          relType: MANAGER_EXECUTED_BY_REL,
          props: {
            agentRef,
            sessionSlotId: result.sessionSlotId,
            outcome: result.outcome ?? 'started',
          },
        });
      }

      if (Array.isArray(result.artifactPointerIds)) {
        for (const artId of result.artifactPointerIds) {
          const target = this.store.resolvePointer(artId);
          if (target) {
            this.store.addLink({
              srcIdOrAlias: currentIssue.pointerId,
              dstIdOrAlias: target.id,
              relType: MANAGER_IMPLEMENTS_REL,
              props: { producedBy: agentRef },
            });
          }
        }
      }

      const outcome = result.outcome ?? (result.accepted ? 'started' : 'failed');
      let targetStateGroup = currentIssue.stateGroup;
      let targetStateName = currentIssue.stateName;

      if (outcome === 'in_review') {
        targetStateGroup = 'started';
        targetStateName = 'In Review';
      } else if (outcome === 'completed') {
        targetStateGroup = 'completed';
        targetStateName = 'Done';
      } else if (outcome === 'blocked' || outcome === 'failed') {
        targetStateGroup = 'started';
        targetStateName = 'Blocked';
      } else if (outcome === 'started') {
        targetStateGroup = 'started';
        targetStateName = 'In Progress';
      }

      currentIssue = this.store.updateIssue({
        idOrIdentifier: currentIssue.id,
        stateGroup: targetStateGroup,
        stateName: targetStateName,
      });

      const summaryText =
        result.summary?.trim() ||
        result.error?.trim() ||
        `Agent ${agentRef} reported outcome: ${outcome}`;
      const commentBody = result.sessionSlotId
        ? `[${agentRef} | slot:${result.sessionSlotId}] (${outcome}) ${summaryText}`
        : `[${agentRef}] (${outcome}) ${summaryText}`;

      const comment = this.store.addComment({
        issueIdOrIdentifier: currentIssue.id,
        authorRef: agentRef,
        bodyMd: commentBody,
      });

      return {
        ok: result.accepted,
        dispatched: true,
        issue: currentIssue,
        sessionSlotId: result.sessionSlotId,
        outcome,
        summary: summaryText,
        comment,
        ...(result.error ? { error: result.error } : {}),
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      currentIssue = this.store.updateIssue({
        idOrIdentifier: currentIssue.id,
        stateGroup: 'started',
        stateName: 'Blocked',
      });
      const comment = this.store.addComment({
        issueIdOrIdentifier: currentIssue.id,
        authorRef: agentRef,
        bodyMd: `[${agentRef}] (blocked) Dispatch failed: ${errorMsg}`,
      });
      return {
        ok: false,
        dispatched: true,
        issue: currentIssue,
        outcome: 'blocked',
        summary: errorMsg,
        comment,
        error: errorMsg,
      };
    }
  }
}
