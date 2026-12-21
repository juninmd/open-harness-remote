import type { ServerWebSocket } from "bun";
import type { Kubernetes } from "./kubernetes";
import { isVsCodeSocket, type VsCodeSocketData } from "./vscode-proxy";
import {
  isTerminalMode,
  isTerminalSize,
  TerminalSessionService,
  type TerminalListener,
  type TerminalMode,
  type TerminalProcess,
} from "./terminal-sessions";

export type TerminalSocket = {
  id: string;
  uid: string;
  columns: number;
  rows: number;
  title: string;
  mode?: TerminalMode;
  authorized(): Promise<boolean>;
  recordActivity(): Promise<void>;
  lastActivityRecordedAt?: number;
  closed?: boolean;
  live?: unknown;
  listener?: TerminalListener;
  timer?: ReturnType<typeof setInterval>;
};

export type PreviewSocket = {
  previewUrl: string;
  upstreamHeaders?: Record<string, string>;
  /** Subprotocols asked by the browser; Vite only accepts its HMR socket with `vite-hmr`. */
  protocols?: string[];
  release?: () => void;
  upstream?: WebSocket;
  pending?: (string | Buffer<ArrayBuffer>)[];
  pendingBytes?: number;
  timer?: ReturnType<typeof setTimeout>;
  closed?: boolean;
};
export type SessionSocket = TerminalSocket | PreviewSocket | VsCodeSocketData;

const isPreviewSocket = (socket: SessionSocket): socket is PreviewSocket => "previewUrl" in socket;

export interface ExternalSocketBridge {
  open(socket: ServerWebSocket<VsCodeSocketData>): void;
  message(socket: ServerWebSocket<VsCodeSocketData>, message: string | Buffer): void;
  close(socket: ServerWebSocket<VsCodeSocketData>): void;
}

export { isTerminalMode, isTerminalSize, TerminalSessionService };

export function terminalSockets(executor: Pick<Kubernetes, "terminal"> & Partial<Pick<Kubernetes, "resizeTerminal">>, bridge?: ExternalSocketBridge) {
  const service = new TerminalSessionService(
    (id, uid, columns, rows, title, mode) =>
      executor.terminal(id, uid, columns, rows, title, mode) as Promise<TerminalProcess>,
    executor.resizeTerminal && ((id, uid, columns, rows, mode) => executor.resizeTerminal!(id, uid, columns, rows, mode)),
  );
  return createTerminalWebSocket(service, bridge);
}

function parseTerminalSize(frame: Uint8Array): { columns: number; rows: number } | undefined {
  if (frame.byteLength > 64) return undefined;
  try {
    const { columns, rows } = JSON.parse(new TextDecoder().decode(frame)) as { columns: number; rows: number };
    return isTerminalSize(columns, rows) ? { columns, rows } : undefined;
  } catch {
    return undefined;
  }
}

/** Exposed for tests and for the real server to keep the persistent service alive. */
export function createTerminalWebSocket(service: TerminalSessionService, bridge?: ExternalSocketBridge) {
  const active = new Map<string, ServerWebSocket<TerminalSocket>>();
  function releasePreview(socket: ServerWebSocket<SessionSocket>) {
    const state = socket.data;
    if (!isPreviewSocket(state)) return;
    state.closed = true;
    if (state.timer) clearTimeout(state.timer);
    state.release?.();
    try { state.upstream?.close(); } catch { /* Upstream is already closed. */ }
  }
  function detachTerminal(socket: ServerWebSocket<TerminalSocket>) {
    const state = socket.data;
    state.closed = true;
    if (state.timer) clearInterval(state.timer);
    if (state.listener && state.live) {
      service.detach(state.live as never, state.listener);
    }
    const mode = state.mode ?? "tui";
    if (active.get(`${state.id}:${mode}`) === socket) active.delete(`${state.id}:${mode}`);
  }
  return {
    maxPayloadLength: 1024 * 1024,
    backpressureLimit: 1024 * 1024,
    closeOnBackpressureLimit: true,
    service,
    async open(socket: ServerWebSocket<SessionSocket>) {
      if (isVsCodeSocket(socket.data)) {
        bridge?.open(socket as ServerWebSocket<VsCodeSocketData>);
        return;
      }
      if (isPreviewSocket(socket.data)) {
        const state = socket.data;
        state.pending = [];
        // Bun takes an options object here; the DOM lib types only know the subprotocol list.
        const options: Bun.WebSocketOptions = { headers: state.upstreamHeaders, protocols: state.protocols };
        const upstream = new WebSocket(state.previewUrl, options as unknown as string[]);
        state.upstream = upstream;
        upstream.binaryType = "arraybuffer";
        state.timer = setTimeout(() => socket.close(1011, "Tempo limite ao abrir a prévia."), 10_000);
        upstream.addEventListener("open", () => {
          if (state.timer) clearTimeout(state.timer);
          state.timer = undefined;
          for (const pending of state.pending ?? []) upstream.send(pending);
          state.pending = [];
          state.pendingBytes = 0;
        });
        upstream.addEventListener("message", event => {
          if (state.closed) return;
          const data: unknown = event.data;
          let sent: number;
          if (typeof data === "string") sent = socket.sendText(data);
          else if (data instanceof ArrayBuffer) sent = socket.sendBinary(Buffer.from(data));
          else if (Buffer.isBuffer(data)) sent = socket.sendBinary(data);
          else { socket.close(1003, "Tipo de mensagem não suportado."); return; }
          if (sent < 0) socket.close(1013, "Conexão lenta.");
        });
        upstream.addEventListener("close", event => {
          if (state.timer) clearTimeout(state.timer);
          if (!state.closed) socket.close(event.code || 1000, "Conexão da prévia encerrada.");
        });
        upstream.addEventListener("error", () => {
          if (state.timer) clearTimeout(state.timer);
          if (!state.closed) socket.close(1011, "Falha na conexão da prévia.");
        });
        return;
      }
      const terminal = socket as ServerWebSocket<TerminalSocket>;
      const state = terminal.data;
      const mode = state.mode ?? "tui";
      const key = `${state.id}:${mode}`;
      if (active.has(key)) {
        terminal.close(1008, `A sessão já tem um terminal ${mode === "shell" ? "shell" : "TUI"} aberto.`);
        return;
      }
      active.set(key, terminal);
      try {
        if (!await state.authorized()) {
          terminal.close(1008, "Sessão indisponível.");
          return;
        }
        if (state.closed) return;
        state.lastActivityRecordedAt = Date.now();
        await state.recordActivity();
        const listener: TerminalListener = {
          send(data) {
            if (state.closed) return -1;
            return terminal.sendBinary(data);
          },
          close(code, reason) {
            if (!state.closed) terminal.close(code, reason);
          },
        };
        state.listener = listener;
        const live = await service.attach(
          state.id,
          state.uid,
          mode,
          state.columns,
          state.rows,
          state.title,
          listener,
        );
        if (state.closed) {
          service.detach(live, listener);
          return;
        }
        state.live = live;
        // The browser may have been resized while the terminal was opening.
        void service.resize(live, state.columns, state.rows);
        let checking = false;
        state.timer = setInterval(async () => {
          if (checking) return;
          checking = true;
          try {
            if (!await state.authorized()) {
              service.stop(state.id, mode, { code: 1008, reason: "Sessão indisponível." });
            }
          } catch {
            service.stop(state.id, mode, { code: 1011, reason: "Falha ao verificar o acesso." });
          } finally {
            checking = false;
          }
        }, 5000);
      } catch (failure) {
        const message = failure instanceof Error && /encerrou|changed|mudou/i.test(failure.message)
          ? failure.message
          : "Não foi possível abrir o terminal.";
        terminal.close(1011, message);
        active.delete(key);
        state.closed = true;
      }
    },
    async message(socket: ServerWebSocket<SessionSocket>, message: string | Buffer<ArrayBuffer>) {
      if (isVsCodeSocket(socket.data)) {
        bridge?.message(socket as ServerWebSocket<VsCodeSocketData>, message);
        return;
      }
      if (isPreviewSocket(socket.data)) {
        const state = socket.data;
        if (state.closed) return;
        if (state.upstream?.readyState === WebSocket.OPEN) {
          try {
            state.upstream.send(message);
            if (state.upstream.bufferedAmount > 1024 * 1024) socket.close(1013, "Conexão da prévia congestionada.");
          } catch { socket.close(1011, "Conexão da prévia encerrada."); }
          return;
        }
        const size = Buffer.byteLength(message);
        state.pendingBytes = (state.pendingBytes ?? 0) + size;
        if (state.pendingBytes > 65536) { socket.close(1013, "Entrada da prévia congestionada."); return; }
        state.pending ??= [];
        state.pending.push(message);
        return;
      }
      const terminal = socket as ServerWebSocket<TerminalSocket>;
      const state = terminal.data;
      // Keystrokes travel as text; a binary frame is a control message with the new size.
      if (typeof message !== "string") {
        const size = parseTerminalSize(message);
        if (!size || state.closed) return;
        state.columns = size.columns;
        state.rows = size.rows;
        if (state.live) void service.resize(state.live as Parameters<TerminalSessionService["resize"]>[0], size.columns, size.rows);
        return;
      }
      if (!state.live || state.closed) return;
      if (Date.now() - (state.lastActivityRecordedAt ?? 0) >= 30_000) {
        state.lastActivityRecordedAt = Date.now();
        void state.recordActivity();
      }
      const live = state.live as Parameters<TerminalSessionService["write"]>[0];
      const ok = await service.write(live, message);
      if (!ok && !state.closed) terminal.close(1013, "Entrada congestionada ou terminal encerrado.");
    },
    close(socket: ServerWebSocket<SessionSocket>) {
      if (isVsCodeSocket(socket.data)) {
        bridge?.close(socket as ServerWebSocket<VsCodeSocketData>);
        return;
      }
      if (isPreviewSocket(socket.data)) {
        releasePreview(socket);
        return;
      }
      detachTerminal(socket as ServerWebSocket<TerminalSocket>);
    },
    stop(id: string, mode: TerminalMode = "tui", close?: { code: number; reason: string }) {
      const stopped = service.stop(id, mode, close);
      const key = `${id}:${mode}`;
      active.delete(key);
      return stopped;
    },
    stopAll() {
      for (const key of [...active.keys()]) {
        const [id, mode] = key.split(":");
        service.stop(id!, mode === "shell" ? "shell" : "tui");
      }
      service.stopAll();
    },
  };
}
