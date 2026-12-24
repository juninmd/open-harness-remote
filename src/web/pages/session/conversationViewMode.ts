// Conversation view modes and their localStorage preference.
export const CONVERSATION_VIEW_MODE_KEY = "harness.conversationViewMode";

export const CONVERSATION_VIEW_MODES = [
  { value: "summary", label: "Resumo", hint: "Só a resposta final e um resumo das ações" },
  { value: "normal", label: "Normal", hint: "Detalhes recolhidos, abertos enquanto o agente trabalha" },
  { value: "verbose", label: "Detalhado", hint: "Ações e raciocínio expandidos para transparência total" },
] as const;

export type ConversationViewMode = (typeof CONVERSATION_VIEW_MODES)[number]["value"];
export const DEFAULT_CONVERSATION_VIEW_MODE: ConversationViewMode = "normal";

type ViewModeStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): ViewModeStorage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function isConversationViewMode(value: unknown): value is ConversationViewMode {
  return typeof value === "string" && CONVERSATION_VIEW_MODES.some(item => item.value === value);
}

/** Unknown or malformed stored values fall back to the default mode. */
export function parseConversationViewMode(value: unknown): ConversationViewMode {
  return isConversationViewMode(value) ? value : DEFAULT_CONVERSATION_VIEW_MODE;
}

export function readConversationViewMode(storage?: ViewModeStorage | null): ConversationViewMode {
  const target = storage === undefined ? browserStorage() : storage;
  if (!target) return DEFAULT_CONVERSATION_VIEW_MODE;
  try { return parseConversationViewMode(target.getItem(CONVERSATION_VIEW_MODE_KEY)); } catch { return DEFAULT_CONVERSATION_VIEW_MODE; }
}

export function writeConversationViewMode(mode: ConversationViewMode, storage?: ViewModeStorage | null): void {
  const target = storage === undefined ? browserStorage() : storage;
  if (!target) return;
  try { target.setItem(CONVERSATION_VIEW_MODE_KEY, mode); } catch { /* Private browsing keeps the preference for this visit only. */ }
}

export type WorkLogPresentation = { compact: boolean; defaultOpen: boolean };

export function workLogPresentation(mode: ConversationViewMode, live: boolean): WorkLogPresentation {
  if (mode === "verbose") return { compact: false, defaultOpen: true };
  if (mode === "summary") return { compact: true, defaultOpen: false };
  return { compact: false, defaultOpen: live };
}

export type ReasoningPresentation = { visible: boolean; defaultOpen: boolean };

export function reasoningPresentation(mode: ConversationViewMode, live: boolean): ReasoningPresentation {
  if (mode === "summary") return { visible: live, defaultOpen: false };
  if (mode === "verbose") return { visible: true, defaultOpen: true };
  return { visible: true, defaultOpen: false };
}

export function toolCardDefaultOpen(mode: ConversationViewMode, failed: boolean): boolean {
  return mode === "verbose" || failed;
}
