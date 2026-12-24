import { ContextMeter } from "@juninmd/sonido";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { breakdownEntries, compactTokens, contextPercent, contextTone, formatCompact, type ContextTone } from "../../app/context-usage";
import { formatNumber, plural } from "../../app/format";
import { Icon } from "../../app/Icon";
import { Link } from "../../app/router";
import type { ContextUsage } from "./types";

const BAR: Record<ContextTone, string> = { unknown: "bg-fg-faint", ok: "bg-live", warn: "bg-warn", danger: "bg-danger" };

type Position = { top: number; left: number; width: number; maxHeight: number };

/** Context window of the running conversation, with a popover for token usage details. */
export function SessionContextMeter({ usage, model }: { usage: ContextUsage | null; model?: string | null }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<Position | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const percent = usage ? contextPercent(usage.used, usage.limit) : null;
  const tone = contextTone(percent);
  const detail = !usage
    ? "Contexto: ainda sem uso"
    : usage.limit === null
      ? `Contexto: ${formatNumber(usage.used)} tokens usados · tamanho indisponível`
      : `Contexto: ${formatNumber(usage.used)} de ${formatNumber(usage.limit)} tokens (${percent}%)`;
  const compaction = usage?.compaction;
  const compactionTail = compaction?.auto === false ? "compactação desativada"
    : typeof compaction?.remaining === "number" ? `~${compactTokens(compaction.remaining)} até compactar` : "";
  const title = [detail, compactionTail].filter(Boolean).join(" · ");
  const compactionStatus = !compaction ? ""
    : compaction.auto === false ? "Compactação automática desativada"
      : typeof compaction.remaining === "number" ? `Compactação automática · ~${compactTokens(compaction.remaining)} até compactar`
        : "Compactação automática ativa";
  const breakdown = breakdownEntries(usage?.breakdown);
  const activeModel = usage?.model ?? model ?? null;

  function place() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(360, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const top = rect.bottom + 8;
    setPosition({ top, left, width, maxHeight: Math.max(160, window.innerHeight - top - 12) });
  }

  useLayoutEffect(() => { if (open) place(); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onViewportChange = () => place();
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open]);

  const usageLabel = usage
    ? <><strong className="session-context__used">{compactTokens(usage.used)}</strong>{usage.limit !== null && <span className="session-context__limit"> / {compactTokens(usage.limit)}</span>}{percent !== null && <span className="session-context__percent"> · {percent}%</span>}</>
    : <span>sem uso ainda</span>;

  return (
    <>
      <button
        id="context-meter"
        ref={triggerRef}
        type="button"
        className="session-context session-context__trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="context-popover"
        aria-label={`${title}. Abrir detalhes de uso e tokens.`}
        title={title}
        onClick={() => setOpen(current => !current)}
      >
        <span className="session-context__head">
          <span className="session-context__caption" aria-hidden="true">Contexto</span>
          <span id="context-label" className="context-empty-label">{usageLabel}</span>
          <span className="session-context__compact" aria-hidden="true">{percent !== null ? `${percent}%` : "—"}</span>
        </span>
        <span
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
          <span className={`session-context__fill ${BAR[tone]}`} style={{ width: `${percent ?? 0}%` }} />
        </span>
      </button>
      {open && (
        <div
          id="context-popover"
          ref={popoverRef}
          role="dialog"
          aria-labelledby="context-popover-title"
          className="context-popover"
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 8,
            width: position?.width ?? 360,
            maxHeight: position?.maxHeight,
            visibility: position ? "visible" : "hidden",
          }}
        >
          <header className="context-popover__head">
            <div>
              <p className="context-popover__eyebrow">Uso e tokens</p>
              <h2 id="context-popover-title">Janela de contexto</h2>
            </div>
            <button type="button" className="icon-button context-popover__close" aria-label="Fechar uso e tokens" onClick={() => { setOpen(false); triggerRef.current?.focus(); }}>
              <Icon name="x" />
            </button>
          </header>

          <p className="context-popover__model"><span>Modelo ativo</span><strong>{activeModel ?? "Modelo não informado"}</strong></p>

          {usage && usage.limit !== null ? (
            <div className="context-popover__window">
              <ContextMeter
                className="context-popover__meter"
                parts={[{ label: "Contexto", tokens: usage.used, tone: tone === "danger" ? "danger" : tone === "warn" ? "warning" : "success" }]}
                limit={usage.limit}
              />
              <dl className="context-popover__stats">
                <div><dt>Usado</dt><dd>{formatNumber(usage.used)} tokens</dd></div>
                <div><dt>Limite</dt><dd>{formatNumber(usage.limit)} tokens</dd></div>
                <div><dt>Restante</dt><dd>{usage.remaining !== null ? `${formatNumber(usage.remaining)} tokens` : "—"}</dd></div>
                <div><dt>Percentual</dt><dd>{percent ?? 0}%</dd></div>
              </dl>
            </div>
          ) : usage ? (
            <p className="context-popover__empty">Contexto: {formatNumber(usage.used)} tokens usados · tamanho da janela indisponível.</p>
          ) : (
            <p className="context-popover__empty">Ainda sem uso de contexto registrado nesta sessão.</p>
          )}

          {compactionStatus && <p className="context-popover__compaction"><span className="context-popover__dot" aria-hidden="true" />{compactionStatus}</p>}

          <section className="context-popover__section" aria-labelledby="context-tokens-title">
            <div className="context-popover__section-head">
              <h3 id="context-tokens-title">Tokens</h3>
              {usage?.breakdown?.turns ? <span>{plural(usage.breakdown.turns, "turno", "turnos")}</span> : null}
            </div>
            {breakdown.length ? (
              <>
                <dl className="context-popover__grid">
                  {breakdown.map(entry => (
                    <div key={entry.key}>
                      <dt>{entry.label}</dt>
                      <dd title={`${formatNumber(entry.value)} tokens`}>{formatCompact(entry.value)}</dd>
                    </div>
                  ))}
                </dl>
                {typeof usage?.breakdown?.total === "number" && usage.breakdown.total > 0 && (
                  <p className="context-popover__total">Total <strong>{formatCompact(usage.breakdown.total)}</strong> tokens</p>
                )}
              </>
            ) : (
              <p className="context-popover__empty">Detalhamento de tokens indisponível para esta sessão.</p>
            )}
          </section>

          <footer className="context-popover__foot">
            <Link href="/settings#go-usage" className="context-popover__link" onClick={() => setOpen(false)}>
              Ver cota em Configurações <Icon name="external-link" className="icon tiny" />
            </Link>
          </footer>
        </div>
      )}
    </>
  );
}
