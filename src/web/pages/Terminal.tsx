import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../app/Icon";
import { Link, useLocation } from "../app/router";
import { errorMessage } from "../app/api";
import { terminalTheme } from "./terminal/theme";
import { TerminalKeys } from "./terminal/keys";

type Tone = "live" | "busy" | "paused" | "error";
type TerminalMode = "tui" | "shell";
const SESSION_ID = /^[\da-f-]{36}$/i;

/** A binary frame carries the size; keystrokes always go as text. */
function sendSize(socket: WebSocket, { cols, rows }: { cols: number; rows: number }) {
  socket.send(new TextEncoder().encode(JSON.stringify({ columns: cols, rows })));
}

export function TerminalPage() {
  const { params } = useLocation();
  const id = params.get("id");
  const validId = id && SESSION_ID.test(id) ? id : null;
  const mode: TerminalMode = params.get("mode") === "shell" ? "shell" : "tui";
  const modeLabel = mode === "shell" ? "Shell da sessão" : "TUI do OpenCode";
  // Inside the session tab, the session header already has the title and the way back.
  const embedded = window.self !== window.top;
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<{ text: string; tone: Tone }>({ text: "Conectando…", tone: "busy" });
  const [canReconnect, setCanReconnect] = useState(false);
  const [title, setTitle] = useState(modeLabel);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState("");

  useEffect(() => {
    document.body.classList.add("terminal-page");
    return () => document.body.classList.remove("terminal-page");
  }, []);

  const connect = useCallback(() => {
    const terminal = termRef.current;
    const fit = fitRef.current;
    if (!terminal || !fit) return;
    if (!validId) {
      setStatus({ text: "Sessão inválida", tone: "error" });
      return;
    }
    socketRef.current?.close();
    fit.fit();
    terminal.reset();
    setStatus({ text: "Conectando…", tone: "busy" });
    setCanReconnect(false);
    const url = new URL(`/api/sessions/${validId}/terminal`, location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("columns", String(terminal.cols));
    url.searchParams.set("rows", String(terminal.rows));
    if (mode === "shell") url.searchParams.set("mode", "shell");
    const socket = new WebSocket(url);
    socketRef.current = socket;
    socket.binaryType = "arraybuffer";
    const opened = { cols: terminal.cols, rows: terminal.rows };
    socket.addEventListener("open", () => {
      setStatus({ text: "Conectado", tone: "live" });
      if (terminal.cols !== opened.cols || terminal.rows !== opened.rows) sendSize(socket, terminal);
      terminal.focus();
    });
    socket.addEventListener("message", event => terminal.write(new Uint8Array(event.data as ArrayBuffer)));
    socket.addEventListener("close", event => {
      if (socketRef.current !== socket) return;
      setStatus({ text: event.reason || "Terminal desconectado", tone: "paused" });
      setCanReconnect(true);
    });
    socket.addEventListener("error", () => { if (socketRef.current === socket) setStatus({ text: "Falha na conexão", tone: "error" }); });
  }, [validId, mode]);

  const stop = useCallback(async () => {
    if (!validId) return;
    setStopping(true);
    setStopError("");
    try {
      const response = await fetch(`/api/sessions/${validId}/terminal${mode === "shell" ? "?mode=shell" : ""}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(payload.error || "Não foi possível encerrar o terminal.");
      }
      socketRef.current?.close(1000, "Terminal encerrado.");
    } catch (failure) {
      setStopError(errorMessage(failure, "Não foi possível encerrar o terminal."));
    } finally {
      setStopping(false);
    }
  }, [validId, mode]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const rootStyle = getComputedStyle(document.documentElement);
    const mono = rootStyle.getPropertyValue("--sn-font-mono").trim()
      || '"JetBrains Mono", ui-monospace, monospace';
    const rootPx = parseFloat(rootStyle.fontSize) || 16;
    const fontSize = Math.round((parseFloat(rootStyle.getPropertyValue("--fs-mono")) || 0.8125) * rootPx);
    const lineHeight = parseFloat(rootStyle.getPropertyValue("--lh-terminal")) || 1.25;
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily: mono,
      lineHeight,
      scrollback: 4000,
      theme: terminalTheme,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    termRef.current = terminal;
    fitRef.current = fit;

    // xterm measures cell boxes when it opens; re-measure once the web font is ready.
    let disposed = false;
    void document.fonts.load(`${fontSize}px "JetBrains Mono"`, "0123456789")
      .catch(() => undefined)
      .then(() => document.fonts.ready)
      .then(() => {
        if (disposed) return;
        terminal.options.fontFamily = mono;
        fit.fit();
      })
      .catch(() => undefined);

    const data = terminal.onData(input => {
      const socket = socketRef.current;
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 65536) {
        socket.close();
        return;
      }
      socket.send(input);
    });
    const doFit = () => fit.fit();
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const resized = terminal.onResize(({ cols, rows }) => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const socket = socketRef.current;
        if (socket?.readyState === WebSocket.OPEN) sendSize(socket, { cols, rows });
      }, 150);
    });
    const observer = new ResizeObserver(doFit);
    observer.observe(host);
    window.addEventListener("resize", doFit);
    const hide = () => socketRef.current?.close();
    window.addEventListener("pagehide", hide);

    return () => {
      disposed = true;
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("resize", doFit);
      observer.disconnect();
      clearTimeout(resizeTimer);
      resized.dispose();
      data.dispose();
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
      terminal.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  useEffect(() => {
    connect();
  }, [connect]);

  useEffect(() => {
    if (!validId) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/sessions", { cache: "no-store" });
        if (!response.ok) return;
        const payload = await response.json() as { sessions?: { id: string; title: string }[] };
        const session = payload.sessions?.find(item => item.id === validId);
        if (session && !cancelled) {
          setTitle(`${modeLabel} · ${session.title}`);
          document.title = `${modeLabel} · ${session.title}`;
        }
      } catch { /* The terminal keeps working without the session title. */ }
    })();
    return () => { cancelled = true; };
  }, [validId, modeLabel]);

  const modeHref = (next: TerminalMode) => {
    if (!validId) return "/terminal";
    const search = new URLSearchParams({ id: validId });
    if (next === "shell") search.set("mode", "shell");
    return `/terminal?${search}`;
  };

  const sendKey = (input: string) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(input);
    termRef.current?.focus();
  };

  return (
    <>
      <header className={`terminal-topbar${embedded ? " is-embedded" : ""}`}>
        <Link id="terminal-back" className="icon-button" href={validId ? `/session?id=${encodeURIComponent(validId)}` : "/"} aria-label="Voltar para a sessão"><Icon name="chevron-left" /></Link>
        <h1 id="terminal-title">{title}</h1>
        <nav className="terminal-modes" aria-label="Modo do terminal">
          <Link className={`terminal-mode-link${mode === "tui" ? " is-active" : ""}`} href={modeHref("tui")} aria-current={mode === "tui" ? "page" : undefined}>TUI</Link>
          <Link className={`terminal-mode-link${mode === "shell" ? " is-active" : ""}`} href={modeHref("shell")} aria-current={mode === "shell" ? "page" : undefined}>Shell</Link>
        </nav>
        <p id="terminal-status" className={`status-chip tone-${status.tone}`} role="status">
          <span className="status-dot" /><span id="terminal-status-text">{status.text}</span>
        </p>
        <button id="terminal-reconnect" type="button" className="button ghost small" hidden={!canReconnect} onClick={connect}>
          <Icon name="refresh-cw" />Reconectar
        </button>
        <button id="terminal-stop" type="button" className="button ghost small" disabled={stopping} onClick={() => void stop()}>
          <Icon name="stop" />{stopping ? "Encerrando…" : "Encerrar"}
        </button>
      </header>
      <main className="terminal-main">
        <p id="terminal-error" role="alert" className="terminal-error" hidden={!stopError}>{stopError}</p>
        <div id="terminal" ref={hostRef} aria-label={modeLabel} />
        <TerminalKeys onSend={sendKey} />
      </main>
    </>
  );
}
