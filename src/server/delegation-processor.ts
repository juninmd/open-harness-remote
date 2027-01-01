import type { Session } from "./sessions";
import { lastAssistantSummary, type Delegations } from "./delegations";

export type DelegationProcessorDeps = {
  delegations: Pick<Delegations, "pendingChildren" | "pendingDeliveries" | "markChildRunning" | "completeChild" | "failChild" | "deliverResult">;
  prompt: (child: Session, text: string) => Promise<unknown>;
  peek: (child: Session) => Promise<{ working: boolean; permissionIds: string[]; questions?: unknown[] }>;
  history: (child: Session) => Promise<unknown>;
  deliverPrompt: (parent: Session, text: string) => Promise<unknown>;
  stop?: (child: Session) => Promise<unknown>;
};

/** Drives delegated children: sends the task, detects completion after two quiet observations, auto-stops and delivers back. */
export class DelegationProcessor {
  private readonly idle = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;

  constructor(private readonly deps: DelegationProcessorDeps, private readonly intervalMs = 5_000) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const children = await this.deps.delegations.pendingChildren();
      const live = new Set(children.map(child => child.id));
      for (const id of this.idle.keys()) if (!live.has(id)) this.idle.delete(id);
      for (const child of children) await this.advance(child);
      const deliveries = await this.deps.delegations.pendingDeliveries();
      for (const child of deliveries) {
        try { await this.deps.delegations.deliverResult(child.id, this.deps.deliverPrompt); }
        catch { /* Parent pod may be restarting; retry on the next tick. */ }
      }
    } finally { this.busy = false; }
  }

  private async advance(child: Session) {
    const terminated = child.state === "stopped" || child.state === "archiving" || child.state === "archived";
    if (child.delegation_status === "pending") {
      if (child.state === "running" && child.pod_uid) {
        try {
          await this.deps.prompt(child, child.delegation_task ?? "");
          await this.deps.delegations.markChildRunning(child.id);
        } catch { /* Pod not ready yet; retry next tick. */ }
      } else if (terminated) {
        await this.deps.delegations.failChild(child.id, child.last_error ?? "A sessão delegada parou antes de iniciar.");
      }
      return;
    }
    if (terminated) {
      await this.deps.delegations.failChild(child.id, child.last_error ?? "A sessão delegada parou antes de concluir.");
      return;
    }
    if (child.state !== "running" || !child.pod_uid) return;
    try {
      const snapshot = await this.deps.peek(child);
      const quiet = !snapshot.working && snapshot.permissionIds.length === 0 && (snapshot.questions?.length ?? 0) === 0;
      const count = quiet ? (this.idle.get(child.id) ?? 0) + 1 : 0;
      this.idle.set(child.id, count);
      if (count < 2) return;
      this.idle.delete(child.id);
      const history = await this.deps.history(child).catch(() => undefined);
      await this.deps.delegations.completeChild(child.id, lastAssistantSummary(history));
      await this.deps.stop?.(child).catch(() => undefined);
    } catch {
      this.idle.set(child.id, 0);
    }
  }
}

