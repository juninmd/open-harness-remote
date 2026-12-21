import { compactTokens, contextPercent, contextTone, type ContextTone } from "../../app/context-usage";
import { formatNumber } from "../../app/format";
import type { ContextUsage } from "./types";

const BAR: Record<ContextTone, string> = { unknown: "bg-fg-faint", ok: "bg-live", warn: "bg-warn", danger: "bg-danger" };

/** Context window of the running conversation: how much is used, how big it is, and how close compaction is. */
export function ContextMeter({ usage }: { usage: ContextUsage | null }) {
  const percent = usage ? contextPercent(usage.used, usage.limit) : null;
  const tone = contextTone(percent);
  const detail = !usage
    ? "Contexto: ainda sem uso"
    : usage.limit === null
      ? `Contexto: ${formatNumber(usage.used)} tokens usados · tamanho indisponível`
      : `Contexto: ${formatNumber(usage.used)} de ${formatNumber(usage.limit)} tokens (${percent}%)`;
  const compaction = usage?.compaction;
  const tail = compaction?.auto === false ? "compactação desativada"
    : typeof compaction?.remaining === "number" ? `~${compactTokens(compaction.remaining)} até compactar` : "";
  return (
    <div id="context-meter" className="mt-0.5 grid min-w-0 gap-[0.3rem]" title={[detail, tail].filter(Boolean).join(" · ")}>
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-[0.8125rem] text-fg-muted">
        <span id="context-label" className="min-w-0 truncate">
          <span className="text-fg-faint">Contexto </span>
          {usage ? <><strong className="font-semibold text-fg">{compactTokens(usage.used)}</strong>{usage.limit !== null && <span> / {compactTokens(usage.limit)}</span>}<span className="text-fg-faint"> tokens</span></> : <span className="text-fg-faint">sem uso ainda</span>}
        </span>
        <span className="flex min-w-0 flex-none items-baseline gap-2">
          <span className={`flex-none font-semibold ${tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : "text-fg-muted"}`}>{percent === null ? "" : `${percent}%`}</span>
        </span>
      </div>
      <div id="context-progress" role="progressbar" aria-label="Uso da janela de contexto" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={detail} hidden={percent === null}
        className="h-[0.36rem] overflow-hidden rounded-full bg-surface-3">
        <div className={`h-full rounded-full transition-[width] duration-500 ${BAR[tone]}`} style={{ width: `${percent ?? 0}%` }} />
      </div>
    </div>
  );
}
