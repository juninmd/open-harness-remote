import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Icon } from "../../app/Icon";

type Meter = { status: "ok" | "rate-limited"; percent: number; resetsAt: string };
type Usage = { configured: boolean; checkedAt?: string; usage?: Record<"rolling" | "weekly" | "monthly", Meter> };

const LABELS = { rolling: "Janela de 5 horas", weekly: "Semana", monthly: "Mês" } as const;
const KEYS = ["rolling", "weekly", "monthly"] as const;

/** OpenCode Go quota meters; refetches whenever `nonce` changes (after load and after each save). */
export function GoUsage({ configured, nonce }: { configured: boolean; nonce: number }) {
  const [status, setStatus] = useState("Disponível quando uma chave Go está configurada.");
  const [meters, setMeters] = useState<Usage["usage"]>();
  const [busy, setBusy] = useState(false);
  const configuredRef = useRef(configured);
  configuredRef.current = configured;

  const refresh = useCallback(async () => {
    setMeters(undefined);
    if (!configuredRef.current) {
      setStatus("Configure uma chave OpenCode Go para consultar a quota.");
      return;
    }
    setBusy(true);
    setStatus("Consultando limites de 5 horas, semana e mês…");
    try {
      const response = await api<Usage>("/api/settings/providers/opencode-go/usage");
      if (!response.configured || !response.usage) {
        setStatus("Sem chave OpenCode Go configurada.");
        return;
      }
      setMeters(response.usage);
      const checked = response.checkedAt ? new Date(response.checkedAt).toLocaleTimeString("pt-BR") : "agora";
      setStatus(`Atualizado às ${checked}.`);
    } catch (failure) {
      setStatus(errorMessage(failure, "Não foi possível consultar a quota Go."));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (nonce > 0) void refresh(); }, [nonce, refresh]);

  return (
    <section id="go-usage-settings" className="settings-card" aria-labelledby="go-usage-title">
      <div className="quota-header">
        <h2 id="go-usage-title">Quota OpenCode Go</h2>
        <button id="refresh-go-usage" type="button" className="button ghost small" disabled={busy || !configured} onClick={() => void refresh()}><Icon name="refresh-cw" />Atualizar</button>
      </div>
      <p id="go-usage-status" className="provider-status" aria-live="polite">{status}</p>
      <div id="go-usage-meters" className="quota-meters">
        {meters && KEYS.map(key => {
          const meter = meters[key];
          return (
            <div className="quota-meter" key={key}>
              <div className="quota-meter-heading">
                <strong>{LABELS[key]}</strong>
                <span>{meter.percent}%{meter.status === "rate-limited" ? " · limite atingido" : " usado"}</span>
              </div>
              <progress max={100} value={meter.percent} aria-label={`${LABELS[key]}: ${meter.percent}% usado`} />
              <small>Reinicia em {new Date(meter.resetsAt).toLocaleString("pt-BR")}</small>
            </div>
          );
        })}
      </div>
    </section>
  );
}
