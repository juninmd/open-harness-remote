export type MobileSession = {
  id: string;
  title: string;
  state: string;
  repository_url?: string | null;
  work_branch?: string | null;
  last_activity_at?: string | null;
};

export type Permission = {
  id?: string;
  permission?: string;
  patterns?: string[];
  action?: string;
  resources?: string[];
};

export type PendingApproval = { session: MobileSession; item: Permission & { id: string } };
export type PermissionReply = "once" | "always" | "reject";

export type MobileQuestion = { session: MobileSession; item: import("../../../shared/questions").PendingQuestion };
