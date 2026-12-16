/**
 * Pure 3-state Session Lifecycle model (zero `vscode` imports).
 *
 * Three user-facing session states in `会话操作`:
 * - `active`（激活）: non-archived session currently connected in the sidebar
 *   (supports multiple simultaneously connected sessions via `connectedSlotIds`)
 * - `silent`（静默）: non-archived session not currently connected in the sidebar, not discarded
 * - `archived`（归档）: archived or in lost buffer (discarded cache)
 *
 * Encapsulated inside `createSessionStateModel()` with zero external references
 * so `dashboardHtml.ts` can inject it via `Function.prototype.toString()` and
 * `node --test` shares the exact same implementation.
 */

export type SessionDisplayState = 'active' | 'silent' | 'archived';

export interface SessionStateInput {
  slotId?: string | null;
  agentId?: string | null;
  archived?: boolean | null;
  inLostBuffer?: boolean | null;
  source?: string | null;
  status?: string | null;
}

export type ActiveSidebarSlotTarget = string | readonly string[] | ReadonlySet<string> | null | undefined;

export function createSessionStateModel() {
  function resolveSessionDisplayState(
    session: SessionStateInput | null | undefined,
    activeSidebarSlotIds?: ActiveSidebarSlotTarget
  ): SessionDisplayState {
    if (!session || typeof session !== 'object') return 'silent';
    const statusUpper = typeof session.status === 'string' ? session.status.trim().toUpperCase() : '';
    if (
      session.archived === true ||
      session.inLostBuffer === true ||
      session.source === 'lost_buffer' ||
      statusUpper === 'ARCHIVED'
    ) {
      return 'archived';
    }
    const sid =
      (typeof session.slotId === 'string' && session.slotId.trim()) ||
      (typeof session.agentId === 'string' && session.agentId.trim()) ||
      '';
    if (!sid || !activeSidebarSlotIds) return 'silent';

    if (typeof activeSidebarSlotIds === 'string') {
      return activeSidebarSlotIds.trim() === sid ? 'active' : 'silent';
    }
    if (Array.isArray(activeSidebarSlotIds)) {
      return activeSidebarSlotIds.some(id => typeof id === 'string' && id.trim() === sid) ? 'active' : 'silent';
    }
    if (typeof (activeSidebarSlotIds as ReadonlySet<string>).has === 'function') {
      return (activeSidebarSlotIds as ReadonlySet<string>).has(sid) ? 'active' : 'silent';
    }
    return 'silent';
  }

  return {
    resolveSessionDisplayState,
  };
}

const sessionStateModel = createSessionStateModel();
export const resolveSessionDisplayState = sessionStateModel.resolveSessionDisplayState;
