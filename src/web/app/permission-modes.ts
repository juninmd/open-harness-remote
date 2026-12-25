import type { IconName } from "./Icon";

export type PermissionMode = "default" | "ask" | "auto" | "readonly" | "full";
export type PermissionModeTone = "neutral" | "safe" | "auto" | "danger";

export type PermissionModeOption = {
  value: PermissionMode;
  label: string;
  shortLabel: string;
  description: string;
  icon: IconName;
  tone: PermissionModeTone;
  badge?: string;
  /** `live` changes take effect immediately via the manager's AutoPermissionGate; `next` applies to new/resumed pods. */
  effect: "live" | "next";
};

export const PERMISSION_MODES: PermissionModeOption[] = [
  {
    value: "default",
    label: "Padrão do OpenCode",
    shortLabel: "Padrão",
    description: "Mantém o comportamento padrão do OpenCode sem adicionar regras extras.",
    icon: "settings",
    tone: "neutral",
    effect: "next",
  },
  {
    value: "ask",
    label: "Assistida (pedir aprovação)",
    shortLabel: "Assistida",
    description: "Pede sua aprovação manual antes de executar comandos no shell ou editar arquivos.",
    icon: "list-checks",
    tone: "safe",
    badge: "Assistida",
    effect: "next",
  },
  {
    value: "auto",
    label: "Automático (classificador)",
    shortLabel: "Auto",
    description: "O servidor aprova ações locais seguras, nega destrutivas e pergunta na dúvida (fail-closed).",
    icon: "sparkles",
    tone: "auto",
    badge: "Imediato",
    effect: "live",
  },
  {
    value: "readonly",
    label: "Somente leitura",
    shortLabel: "Leitura",
    description: "Bloqueia edições de arquivos e ainda pede aprovação antes de rodar comandos.",
    icon: "alert-triangle",
    tone: "neutral",
    effect: "next",
  },
  {
    value: "full",
    label: "Acesso total (YOLO)",
    shortLabel: "YOLO",
    description: "Libera comandos e edições sem pedir confirmação. Use apenas em ambientes descartáveis.",
    icon: "zap",
    tone: "danger",
    badge: "YOLO",
    effect: "next",
  },
];

export function permissionModeMeta(value: string | undefined): PermissionModeOption {
  return PERMISSION_MODES.find(item => item.value === value) ?? PERMISSION_MODES[0]!;
}
