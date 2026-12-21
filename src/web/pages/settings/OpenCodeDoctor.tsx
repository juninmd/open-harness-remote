import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../app/api";
import { Icon } from "../../app/Icon";

type DoctorStatus = "ok" | "warn" | "error";
type DoctorCheck = { id: string; status: DoctorStatus; title: string; detail: string; hint?: string };
type DoctorReport = {
  engine: "opencode";
  checkedAt: string;
  version: string | null;
  generation: "v1" | "v2" | null;
  image: string;
  checks: DoctorCheck[];
};

const TONE: Record<DoctorStatus, string> = { ok: "ok", warn: "warn", error: "error" };

/** Live readiness report for the in-pod OpenCode executor: version, transport, credentials, token health and catalog. */
export function OpenCodeDoctor() {
  const [report, setReport] = useState<DoctorReport>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Consultando o executor…");

  const load = useCallback(async () => {
    setBusy(true);
    setStatus("Consultando o executor…");
    try {
      const result = await api<DoctorReport>("/api/doctor");
      setReport(result);
      const checked = new Date(result.checkedAt).toLocaleTimeString("pt-BR");
      setStatus(`Verificado às ${checked}. O diagnóstico não mostra chaves.`);
    } catch (failure) {
      setStatus(errorMessage(failure, "Não foi possível consultar o diagnóstico do OpenCode."));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const worst: DoctorStatus | undefined = report?.checks.some(item => item.status === "error")
    ? "error"
    : report?.checks.some(item => item.status === "warn")
      ? "warn"
      : report ? "ok" : undefined;

  return (
    <section id="doctor-settings" className="settings-card" aria-labelledby="doctor-title">
      <div className="quota-header">
        <h2 id="doctor-title">
          Diagnóstico do OpenCode
          {report && (
            <span id="doctor-badge" className={`doctor-badge ${worst ? TONE[worst] : "warn"}`}>
              {report.version ? `v${report.version} · ${report.generation ?? "?"}` : "sem versão"}
            </span>
          )}
        </h2>
        <button id="refresh-doctor" type="button" className="button ghost small" disabled={busy} onClick={() => void load()}>
          <Icon name="refresh-cw" className={busy ? "icon spin" : "icon"} />Rodar de novo
        </button>
      </div>
      <p id="doctor-status" className="provider-status" role="status" aria-live="polite">{status}</p>
      {report && (
        <ul id="doctor-checks" className="doctor-list">
          {report.checks.map(check => (
            <li key={check.id} className={`doctor-row ${TONE[check.status]}`}>
              <span className={`doctor-dot ${TONE[check.status]}`} aria-hidden="true" />
              <div>
                <strong>{check.title}</strong>
                <p>{check.detail}</p>
                {check.hint && <small>{check.hint}</small>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
