import { ContextMeter } from "@juninmd/sonido";
import { compactTokens, contextPercent, contextTone, type ContextTone } from "../../app/context-usage";
import { formatNumber } from "../../app/format";
import type { ContextUsage } from "./types";

const BAR: Record<ContextTone, string> = { unknown: "bg-fg-faint", ok: "bg-live", warn: "bg-warn", danger: "bg-danger" };

/** Context window of the running conversation: how much is used, how big it is, and how close compaction is. */
export function SessionContextMeter({ usage }: { usage: ContextUsage | null }) {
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
  const title = [detail, tail].filter(Boolean).join(" · ");
  if (usage && usage.limit) {
    return (
      <div id="context-meter" className="session-context" title={title}>
        <ContextMeter
          className="session-context__meter"
          parts={[{ label: "Contexto", tokens: usage.used, tone: tone === "danger" ? "danger" : tone === "warn" ? "warning" : "success" }]}
          limit={usage.limit}
        />
        <div id="context-progress" role="progressbar" aria-label="Uso da janela de contexto" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={detail} hidden>
          <div className={BAR[tone]} style={{ width: `${percent ?? 0}%` }} />
        </div>
      </div>
    );
  }
  return (
    <div id="context-meter" className="session-context" title={title}>
      <span id="context-label" className="context-empty-label">
        <span>Contexto </span>
        {usage ? <><strong>{compactTokens(usage.used)}</strong><span> tokens</span></> : <span>sem uso ainda</span>}
      </span>
      <div
        id="context-progress"
        role="progressbar"
        aria-label="Uso da janela de contexto"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={detail}
        hidden={percent === null}
        className="session-context__track"
      >
        <div className={`session-context__fill ${BAR[tone]}`} style={{ width: `${percent ?? 0}%` }} />
      </div>
    </div>
  );
}
