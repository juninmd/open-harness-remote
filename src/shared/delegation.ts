export type DelegationStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export const DELEGATION_STATUS_LABEL: Record<DelegationStatus, string> = {
  pending: "Aguardando vaga",
  running: "Em execução",
  completed: "Concluída",
  failed: "Falhou",
  cancelled: "Cancelada",
};

export const DELEGATION_TASK_MAX = 3000;
export const DELEGATION_TITLE_MAX = 100;
export const DELEGATION_RESULT_MAX = 3000;

export function isActiveDelegation(status: string | null | undefined): boolean {
  return status === "pending" || status === "running";
}

/** Active delegated children allowed for one parent, leaving the parent's own slot protected. */
export function delegationConcurrencyLimit(capacity: number): number {
  return Math.max(1, Math.trunc(capacity) - 1);
}

export function delegationStatusLabel(status: string | null | undefined): string {
  return status && status in DELEGATION_STATUS_LABEL
    ? DELEGATION_STATUS_LABEL[status as DelegationStatus]
    : "Em execução";
}
