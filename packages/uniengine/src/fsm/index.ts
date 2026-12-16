export interface FsmState {
  id: string;
  name: string;
  isInitial?: boolean;
}

export interface FsmTransition {
  from: string;
  to: string;
  event: string;
  action?: string;
}

/**
 * 纯 TypeScript 有限状态机引擎
 */
export class FsmEngine {
  private states = new Map<string, FsmState>();
  private transitions: FsmTransition[] = [];
  private currentStateId: string | null = null;

  public addState(state: FsmState): void {
    this.states.set(state.id, state);
    if (state.isInitial || !this.currentStateId) {
      this.currentStateId = state.id;
    }
  }

  public addTransition(transition: FsmTransition): void {
    this.transitions.push(transition);
  }

  public getCurrentState(): FsmState | undefined {
    return this.currentStateId ? this.states.get(this.currentStateId) : undefined;
  }

  public trigger(event: string): { ok: boolean; from?: string; to?: string; action?: string } {
    if (!this.currentStateId) return { ok: false };
    const t = this.transitions.find(trans => trans.from === this.currentStateId && trans.event === event);
    if (!t) return { ok: false, from: this.currentStateId };

    const from = this.currentStateId;
    this.currentStateId = t.to;
    return { ok: true, from, to: t.to, action: t.action };
  }
}
