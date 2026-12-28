import { useState } from "react";
import { Button } from "@juninmd/sonido";
import { Icon } from "../../app/Icon";
import { errorMessage } from "../../app/api";
import { APPROVAL_OPTIONS, PERMISSION_REPLY_ERROR, replyToPermission, type PermissionReply } from "../approvalOptions";
import type { Permission } from "./types";

const STYLE = {
  primary: { variant: "primary" as const },
  secondary: { variant: "secondary" as const },
  danger: { variant: "danger" as const, appearance: "outline" as const },
};

function ApprovalCard({ item, sessionId, onDone, onError }: { item: Permission; sessionId: string; onDone: () => Promise<void>; onError: (message: string) => void }) {
  const [pending, setPending] = useState<PermissionReply>();
  const action = item.permission ?? item.action ?? "ação do agente";
  const resources = item.patterns ?? item.resources ?? [];
  async function reply(value: PermissionReply) {
    setPending(value);
    try {
      await replyToPermission(sessionId, item.id!, value);
      await onDone();
    } catch (failure) {
      onError(errorMessage(failure, PERMISSION_REPLY_ERROR));
      setPending(undefined);
    }
  }
  return (
    <article className="approval-card sn-approval">
      <p className="sn-approval__title"><Icon name="alert-triangle" /><span>{`Autorização necessária · ${action}`}</span></p>
      {resources.length > 0 && <pre className="sn-approval__detail">{resources.join(" · ")}</pre>}
      <div className="sn-approval__actions approval-actions">
        {APPROVAL_OPTIONS.map(option => (
          <Button
            key={option.reply}
            type="button"
            size="sm"
            {...STYLE[option.tone]}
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
