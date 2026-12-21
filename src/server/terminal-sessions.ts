import type { Kubernetes } from "./kubernetes";

export type TerminalMode = "tui" | "shell";
export const TERMINAL_MODES: readonly TerminalMode[] = ["tui", "shell"];
export const isTerminalMode = (value: unknown): value is TerminalMode =>
  value === "tui" || value === "shell";

export type TerminalProcess = Awaited<ReturnType<Kubernetes["terminal"]>>;

export interface TerminalListener {
  send(data: Uint8Array): number;
  close(code: number, reason: string): void;
}

interface LiveTerminal {
  key: string;
  id: string;
  uid: string;
  mode: TerminalMode;
  process: TerminalProcess;
  cols: number;
  rows: number;
  wanted: { cols: number; rows: number };
  resizing: boolean;
  buffer: Uint8Array[];
  bufferBytes: number;
  listeners: Set<TerminalListener>;
  pendingInput: number;
  exited: boolean;
  stopped: boolean;
}

export type TerminalStarter = (
  id: string,
  uid: string,
  columns: number,
  rows: number,
  title: string,
  mode: TerminalMode,
) => Promise<TerminalProcess>;

/** Tells the process in the pod that the screen changed size. */
export type TerminalResizer = (id: string, uid: string, columns: number, rows: number, mode: TerminalMode) => Promise<void>;

const MAX_BUFFER_BYTES = 256 * 1024;
const MAX_PENDING_INPUT = 64 * 1024;

export function isTerminalSize(columns: number, rows: number): boolean {
  return Number.isInteger(columns) && columns >= 20 && columns <= 250
    && Number.isInteger(rows) && rows >= 8 && rows <= 100;
}

function keyOf(id: string, mode: TerminalMode) {
  return `${id}:${mode}`;
}

function concatBuffer(live: LiveTerminal): Uint8Array {
  if (live.bufferBytes === 0) return new Uint8Array(0);
  const out = new Uint8Array(live.bufferBytes);
  let offset = 0;
  for (const chunk of live.buffer) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * One live PTY per session and mode, owned by the manager rather than by a WebSocket.
 * Closing the browser detaches the listener; the process keeps running in the pod and a
 * reconnecting client receives the buffered output (screen snapshot) followed by live data.
 */
export class TerminalSessionService {
  private readonly live = new Map<string, LiveTerminal>();
  private readonly starting = new Map<string, Promise<LiveTerminal>>();
  private readonly cancelled = new Set<string>();

  constructor(private readonly start: TerminalStarter, private readonly resizer?: TerminalResizer) {}

  isOpen(id: string, mode: TerminalMode = "tui"): boolean {
    const entry = this.live.get(keyOf(id, mode));
    return Boolean(entry && !entry.exited && !entry.stopped);
  }

  activeCount(): number {
    return this.live.size;
  }

  /** Attaches a WebSocket listener, replaying the snapshot first and then live chunks. */
  async attach(
    id: string,
    uid: string,
    mode: TerminalMode,
    cols: number,
    rows: number,
    title: string,
    listener: TerminalListener,
  ): Promise<LiveTerminal> {
    const live = await this.ensure(id, uid, mode, cols, rows, title);
    if (live.exited || live.stopped) throw new Error("O terminal encerrou.");
    const snapshot = concatBuffer(live);
    live.listeners.add(listener);
    if (snapshot.byteLength > 0 && listener.send(snapshot) < 0) {
      live.listeners.delete(listener);
      listener.close(1013, "Conexão lenta.");
    }
    // The PTY outlives the browser, so it may still have the size of another device.
    void this.resize(live, cols, rows);
    return live;
  }

  /** Applies the last requested size; calls that arrive while one is running are coalesced. */
  async resize(live: LiveTerminal, cols: number, rows: number): Promise<void> {
    if (!this.resizer || !isTerminalSize(cols, rows)) return;
    live.wanted = { cols, rows };
    if (live.resizing) return;
    live.resizing = true;
    try {
      while (!live.exited && !live.stopped && (live.wanted.cols !== live.cols || live.wanted.rows !== live.rows)) {
        const next = live.wanted;
        await this.resizer(live.id, live.uid, next.cols, next.rows, live.mode);
        live.cols = next.cols;
        live.rows = next.rows;
      }
    } catch {
      // The terminal stays usable at its previous size; the next resize tries again.
    } finally {
      live.resizing = false;
    }
  }

  detach(live: LiveTerminal, listener: TerminalListener): void {
    live.listeners.delete(listener);
  }

  private ensure(id: string, uid: string, mode: TerminalMode, cols: number, rows: number, title: string): Promise<LiveTerminal> {
    const key = keyOf(id, mode);
    const existing = this.live.get(key);
    if (existing && !existing.exited && !existing.stopped && existing.uid === uid) {
      return Promise.resolve(existing);
    }
    if (existing) {
      this.live.delete(key);
      this.kill(existing);
    }
    const pending = this.starting.get(key);
    if (pending) return pending;
    const launching = this.launch(key, id, uid, mode, cols, rows, title).finally(() => {
      if (this.starting.get(key) === launching) this.starting.delete(key);
    });
    this.starting.set(key, launching);
    return launching;
  }

  private async launch(key: string, id: string, uid: string, mode: TerminalMode, cols: number, rows: number, title: string): Promise<LiveTerminal> {
    let process: TerminalProcess;
    try {
      process = await this.start(id, uid, cols, rows, title, mode);
    } catch (failure) {
      this.cancelled.delete(key);
      throw failure;
    }
    if (this.cancelled.delete(key)) {
      try { process.kill(); } catch { /* Process already ended. */ }
      throw new Error("O terminal encerrou.");
    }
    const live: LiveTerminal = {
      key,
      id,
      uid,
      mode,
      process,
      cols,
      rows,
      wanted: { cols, rows },
      resizing: false,
      buffer: [],
      bufferBytes: 0,
      listeners: new Set(),
      pendingInput: 0,
      exited: false,
      stopped: false,
    };
    this.live.set(key, live);
    void this.read(live, process);
    return live;
  }

  private emit(live: LiveTerminal, chunk: Uint8Array): void {
    if (!chunk.byteLength) return;
    const copy = chunk.slice();
    live.buffer.push(copy);
    live.bufferBytes += copy.byteLength;
    while (live.bufferBytes > MAX_BUFFER_BYTES && live.buffer.length > 0) {
      const first = live.buffer[0]!;
      const overflow = live.bufferBytes - MAX_BUFFER_BYTES;
      if (first.byteLength <= overflow) {
        live.buffer.shift();
        live.bufferBytes -= first.byteLength;
      } else {
        live.buffer[0] = first.subarray(overflow);
        live.bufferBytes -= overflow;
      }
    }
    for (const listener of [...live.listeners]) {
      if (listener.send(copy) < 0) {
        live.listeners.delete(listener);
        listener.close(1013, "Conexão lenta.");
      }
    }
  }

  private async read(live: LiveTerminal, process: TerminalProcess): Promise<void> {
    try {
      const stream = process.stdout;
      if (!stream || typeof stream === "number") return;
      const reader = (stream as ReadableStream<Uint8Array>).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) this.emit(live, value instanceof Uint8Array ? value : new Uint8Array(value));
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // The stream ended with the process; exit handling below closes listeners.
    } finally {
      const code = await process.exited.catch(() => 1);
      this.finish(live, Number.isNaN(code) ? 1 : code);
    }
  }

  private finish(live: LiveTerminal, code: number): void {
    if (live.exited) return;
    live.exited = true;
    if (this.live.get(live.key) === live) this.live.delete(live.key);
    // A stopped entry already notified listeners and killed the process.
    if (live.stopped) return;
    const message = code === 0 ? "Terminal encerrado." : "Falha no terminal.";
    for (const listener of [...live.listeners]) listener.close(code === 0 ? 1000 : 1011, message);
    live.listeners.clear();
  }

  private kill(live: LiveTerminal): void {
    try { live.process.kill(); } catch { /* Process already ended. */ }
  }

  async write(live: LiveTerminal, data: string | Uint8Array): Promise<boolean> {
    if (live.exited || live.stopped) return false;
    const input = live.process.stdin;
    if (!input || typeof input === "number") return false;
    const size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    live.pendingInput += size;
    try {
      if (live.pendingInput > MAX_PENDING_INPUT) return false;
      const sink = input as Bun.FileSink;
      if (await sink.write(data) < 0) return false;
      await sink.flush?.();
      return true;
    } catch {
      return false;
    } finally {
      live.pendingInput -= size;
    }
  }

  /** Ends the process on purpose (explicit stop or revoked authorization). */
  stop(id: string, mode: TerminalMode = "tui", close?: { code: number; reason: string }): boolean {
    const key = keyOf(id, mode);
    if (!this.live.has(key) && this.starting.has(key)) {
      this.cancelled.add(key);
      return true;
    }
    const live = this.live.get(key);
    if (!live) return false;
    this.live.delete(key);
    live.stopped = true;
    this.kill(live);
    if (close) for (const listener of [...live.listeners]) listener.close(close.code, close.reason);
    live.listeners.clear();
    return true;
  }

  stopAll(): void {
    for (const key of this.starting.keys()) this.cancelled.add(key);
    for (const live of [...this.live.values()]) {
      live.stopped = true;
      this.kill(live);
      live.listeners.clear();
    }
    this.live.clear();
  }
}
