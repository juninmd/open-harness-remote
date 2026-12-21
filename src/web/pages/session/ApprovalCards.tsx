import { useState } from "react";
import { Icon, type IconName } from "../../app/Icon";
import { errorMessage, postJson } from "../../app/api";
import type { Permission } from "./types";

const OPTIONS: { reply: string; label: string; variant: "primary" | "ghost" | "danger"; icon: IconName }[] = [
  { reply: "once", label: "Permitir uma vez", variant: "primary", icon: "check" },
  { reply: "always", label: "Permitir sempre", variant: "ghost", icon: "check" },
  { reply: "reject", label: "Recusar", variant: "danger", icon: "x" },
];

function ApprovalCard({ item, sessionId, onDone, onError }: { item: Permission; sessionId: string; onDone: () => Promise<void>; onError: (message: string) => void }) {
  const [pending, setPending] = useState<string>();
  const action = item.permission ?? item.action ?? "ação do agente";
  const resources = item.patterns ?? item.resources ?? [];
  async function reply(value: string) {
    setPending(value);
    try {
      await postJson(`/api/sessions/${sessionId}/permissions/${encodeURIComponent(item.id!)}`, { reply: value });
      await onDone();
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível responder à autorização."));
      setPending(undefined);
    }
  }
  return (
    <article className="approval-card">
      <strong><Icon name="alert-triangle" /><span>{`Autorização necessária · ${action}`}</span></strong>
      {resources.length > 0 && <p>{resources.join(" · ")}</p>}
      <div className="approval-actions">
        {OPTIONS.map(option => (
          <button key={option.reply} type="button" className={`button ${option.variant} small`} disabled={pending !== undefined} onClick={() => void reply(option.reply)}>
            <Icon name={option.icon} /><span className="button-label">{option.label}</span>
          </button>
        ))}
      </div>
    </article>
  );
}

export function ApprovalCards({ permissions, sessionId, hidden, refresh, onError }: { permissions: Permission[]; sessionId: string; hidden: boolean; refresh: () => Promise<void>; onError: (message: string) => void }) {
  const pending = permissions.filter(item => typeof item.id === "string");
  return (
    <section id="approvals" className="approvals" aria-label="Aprovações pendentes" hidden={hidden || pending.length === 0}>
      {pending.map(item => <ApprovalCard key={item.id} item={item} sessionId={sessionId} onDone={refresh} onError={onError} />)}
    </section>
  );
}
