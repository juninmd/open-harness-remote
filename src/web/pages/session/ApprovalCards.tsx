import { useState } from "react";
import { Button } from "@juninmd/sonido";
import { Icon, type IconName } from "../../app/Icon";
import { errorMessage, postJson } from "../../app/api";
import type { Permission } from "./types";

const OPTIONS: { reply: string; label: string; variant: "primary" | "secondary" | "danger"; appearance?: "outline"; icon: IconName }[] = [
  { reply: "once", label: "Permitir uma vez", variant: "primary", icon: "check" },
  { reply: "always", label: "Permitir sempre", variant: "secondary", icon: "check" },
  { reply: "reject", label: "Recusar", variant: "danger", appearance: "outline", icon: "x" },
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
    <article className="approval-card sn-approval">
      <p className="sn-approval__title"><Icon name="alert-triangle" /><span>{`Autorização necessária · ${action}`}</span></p>
      {resources.length > 0 && <pre className="sn-approval__detail">{resources.join(" · ")}</pre>}
      <div className="sn-approval__actions approval-actions">
        {OPTIONS.map(option => (
          <Button
            key={option.reply}
            type="button"
            size="sm"
            variant={option.variant}
            appearance={option.appearance}
            disabled={pending !== undefined}
            loading={pending === option.reply}
            iconStart={<Icon name={option.icon} />}
            onClick={() => void reply(option.reply)}
          >
            {option.label}
          </Button>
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
