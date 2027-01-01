import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { errorMessage, postJson } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { Icon } from "../../app/Icon";
import { useJson } from "../../app/useJson";
import type { ViewName } from "./types";

const DESIGN_HELP = "Design mode: clique na prévia para ler a posição do clique. Ative novamente para sair.";

type Props = {
  sessionId: string;
  hidden: boolean;
  view: ViewName;
  design: boolean;
  onToggleDesign: () => void;
  onError: (message: string) => void;
};

export function PreviewPane({ sessionId, hidden, view, design, onToggleDesign, onError }: Props) {
  const [port, setPort] = useState("5173");
  const [loading, setLoading] = useState(false);
  const [url, setUrl] = useState("");
  const [designText, setDesignText] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const picked = useRef(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => { if (design) setDesignText(DESIGN_HELP); }, [design]);
  const visible = !hidden && (view === "preview" || view === "split");
  const listening = useJson<{ ports: number[] }>(visible ? `/api/sessions/${sessionId}/ports` : undefined);
  const detected = listening.data?.ports ?? [];
  const reloadPorts = listening.reload;
  // The dev server usually starts after the pane opens: keep looking until something is listening.
  useEffect(() => {
    if (!visible || detected.length) return;
    let tries = 0;
    // Bounded: each look runs a command in the pod; the refresh button covers a server that starts later.
    const timer = setInterval(() => { if (++tries > 24) clearInterval(timer); else reloadPorts(); }, 5000);
    return () => clearInterval(timer);
  }, [visible, detected.length, reloadPorts]);
  useEffect(() => {
    if (!picked.current && detected.length && !detected.includes(Number(port))) setPort(String(detected[0]));
  }, [detected]); // eslint-disable-line react-hooks/exhaustive-deps -- only a fresh detection may replace an untouched default
  useEffect(() => {
    // On touch screens focusing the field opens the list and the keyboard over the pane.
    if (visible && !url && !window.matchMedia?.("(pointer: coarse)").matches) form.current?.querySelector<HTMLElement>("#preview-port input")?.focus();
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps -- focus only when the view changes

  async function load(event: FormEvent) {
    event.preventDefault();
    const value = Number(port);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
      onError("Informe a porta HTTP entre 1024 e 65535.");
      return;
    }
    setLoading(true);
    onError("");
    try {
      const result = await postJson<{ url: string }>(`/api/sessions/${sessionId}/preview`, { port: value });
      setUrl(result.url);
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível abrir o navegador da sessão."));
    } finally {
      setLoading(false);
    }
  }

  // The preview runs on an isolated subdomain, so only the click position inside the frame is observable.
  function overlayClick(event: MouseEvent<HTMLDivElement>) {
    if (!design || !frame.current) return;
    const rect = frame.current.getBoundingClientRect();
    const x = (((event.clientX - rect.left) / Math.max(1, rect.width)) * 100).toFixed(1);
    const y = (((event.clientY - rect.top) / Math.max(1, rect.height)) * 100).toFixed(1);
    setDesignText(`Clique em ${x}% × ${y}% da prévia (frame ${Math.round(rect.width)}×${Math.round(rect.height)}). A prévia é isolada por subdomínio; o seletor do elemento não é acessível à página pai.`);
  }

  return (
    <section id="preview-pane" className={`preview-pane${design ? " is-design-mode" : ""}`} aria-label="Prévia do frontend" hidden={hidden}>
      <form id="preview-form" ref={form} className="preview-toolbar" onSubmit={event => void load(event)}>
        <ChoiceSelect id="preview-port" label="Porta HTTP" hideLabel placeholder="Porta" className="preview-port" value={port} onChange={value => { picked.current = true; setPort(value); }}
          groups={[{ choices: [...new Set([...detected, 5173])].sort((a, b) => a - b).map(value => ({ value: String(value) })) }]}
          customLabel="Outra porta…"
          customProps={{ type: "number", inputMode: "numeric", min: 1024, max: 65535, required: true }} />
        <button id="refresh-ports" type="button" className="button ghost small icon-only" aria-label="Atualizar portas em escuta" title="Atualizar portas em escuta" disabled={listening.loading} onClick={reloadPorts}><Icon name="refresh-cw" /></button>
        <button id="load-preview" type="submit" className="button ghost small" disabled={loading}>Abrir prévia</button>
        <button id="design-mode" type="button" className={`button ghost small${design ? " is-active" : ""}`} aria-pressed={design} onClick={onToggleDesign}>Design mode</button>
        <a id="open-preview" href={url || undefined} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" hidden={!url}>Abrir em nova aba</a>
      </form>
      <p className="preview-help">Inicie o servidor frontend no terminal da sessão, por exemplo em <code>0.0.0.0:5173</code>; as portas em escuta aparecem na lista. A prévia usa um subdomínio isolado da sessão.</p>
      <p id="design-status" className="design-status" role="status" hidden={!design}>{designText}</p>
      <div className="preview-frame-wrap">
        <iframe
          id="preview-frame"
          ref={frame}
          title="Frontend da sessão"
          loading="lazy"
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-forms allow-same-origin allow-downloads allow-popups allow-modals"
          src={url || undefined}
        />
        <div id="design-overlay" className="design-overlay" aria-hidden="true" onClick={overlayClick} />
      </div>
    </section>
  );
}
