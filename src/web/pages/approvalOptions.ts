import type { IconName } from "../app/Icon";
import { postJson } from "../app/api";

export type PermissionReply = "once" | "always" | "reject";
export type ApprovalTone = "primary" | "secondary" | "danger";

export type ApprovalOption = {
  reply: PermissionReply;
  label: string;
  tone: ApprovalTone;
  icon: IconName;
};

/** Labels and reply values shared by the session cards, companion and inbox. */
export const APPROVAL_OPTIONS: readonly ApprovalOption[] = [
  { reply: "once", label: "Permitir uma vez", tone: "primary", icon: "check" },
  { reply: "always", label: "Permitir sempre", tone: "secondary", icon: "check" },
  { reply: "reject", label: "Recusar", tone: "danger", icon: "x" },
];

export const PERMISSION_REPLY_ERROR = "Não foi possível responder à autorização.";

export function replyToPermission(sessionId: string, permissionId: string, reply: PermissionReply): Promise<unknown> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`, { reply });
}
