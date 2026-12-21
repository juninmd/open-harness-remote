export type StateTone = "live" | "busy" | "paused" | "archived" | "error";

const STATE_META: Record<string, { label: string; tone: StateTone; hint: string }> = {
  starting: { label: "Iniciando", tone: "busy", hint: "Preparando volume e executor" },
  running: { label: "Em execução", tone: "live", hint: "Agente disponível" },
  stopping: { label: "Parando", tone: "busy", hint: "Encerrando o executor" },
  stopped: { label: "Parada", tone: "paused", hint: "Workspace preservado no PVC" },
  archiving: { label: "Arquivando", tone: "busy", hint: "Apagando o workspace" },
  archived: { label: "Arquivada", tone: "archived", hint: "Somente transcrição" },
};

export function stateMeta(state: string) {
  return STATE_META[state] ?? { label: state, tone: "error" as StateTone, hint: "Estado desconhecido" };
}

export function relativeTime(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.round((timestamp - now) / 1000);
  const absolute = Math.abs(seconds);
  const formatter = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
  if (absolute < 45) return "agora";
  if (absolute < 60 * 60) return formatter.format(Math.round(seconds / 60), "minute");
  if (absolute < 24 * 60 * 60) return formatter.format(Math.round(seconds / (60 * 60)), "hour");
  if (absolute < 7 * 24 * 60 * 60) return formatter.format(Math.round(seconds / (24 * 60 * 60)), "day");
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(timestamp);
}

export function repoLabel(url: string | null | undefined): string {
  if (!url) return "";
  return url.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "");
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("pt-BR").format(value);
}

/** `plural(1, "sessão", "sessões")` is "1 sessão"; use it instead of "sessão(ões)". */
export function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}
