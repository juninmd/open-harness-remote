/** Optional code-server/VS Code in the browser, proxied through the authenticated manager. */

export const VSCODE_PORT = 13337;

export interface VsCodeTarget {
  host: string;
  port: number;
}

export interface VsCodeExecutor {
  ensureVsCode(id: string, uid: string): Promise<VsCodeTarget>;
  stopVsCode(id: string, uid?: string): Promise<void>;
}

export interface VsCodeSession {
  id: string;
  pod_uid?: string | null;
}

/** Shell script that checks code-server, starts it on pod loopback and waits for its health endpoint. */
export function vscodeLaunchScript(port = VSCODE_PORT): string {
  const args = [
    `--bind-addr 127.0.0.1:${port}`,
    "--auth none",
    "--disable-telemetry",
    "--disable-update-check",
    "--disable-workspace-trust",
    "--user-data-dir /session/home/.config/harness-vscode",
    "--extensions-dir /session/home/.config/harness-vscode-ext",
    "/session/workspace",
  ].join(" ");
  return [
    "set -eu",
    'test "$HARNESS_POD_UID" = "$1" || exit 43',
    'if ! command -v code-server >/dev/null 2>&1; then printf "NO_BINARY\\n"; exit 0; fi',
    "bin=$(command -v code-server)",
    "pidfile=/session/home/.harness-vscode.pid",
    'if [ -f "$pidfile" ]; then pid=$(cat "$pidfile" 2>/dev/null || true); if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then printf "RUNNING\\n"; exit 0; fi; fi',
    "mkdir -p /session/home/.config/harness-vscode /session/home/.config/harness-vscode-ext",
    "log=/session/home/.harness-vscode.log",
    `if command -v setsid >/dev/null 2>&1; then setsid "$bin" ${args} >"$log" 2>&1 </dev/null & else nohup "$bin" ${args} >"$log" 2>&1 </dev/null & fi`,
    'echo $! > "$pidfile"',
    "i=0",
    'while [ "$i" -lt 60 ]; do',
    `  if curl -fsS -o /dev/null "http://127.0.0.1:${port}/healthz" 2>/dev/null || curl -fsS -o /dev/null "http://127.0.0.1:${port}/" 2>/dev/null; then printf "STARTED\\n"; exit 0; fi`,
    "  i=$((i+1))",
    "  sleep 0.5",
    "done",
    // kubectl treats a non-zero exit as a generic failure, so report timeout as a status word.
    'printf "TIMEOUT\\n"',
  ].join("\n");
}

export function vscodeStopScript(): string {
  return [
    "set -eu",
    'test "$HARNESS_POD_UID" = "$1" || exit 43',
    "pidfile=/session/home/.harness-vscode.pid",
    'if [ -f "$pidfile" ]; then pid=$(cat "$pidfile" 2>/dev/null || true); if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null || true; fi; rm -f "$pidfile"; fi',
  ].join("\n");
}

export class VsCodeService {
  private readonly targets = new Map<string, { uid: string; host: string; port: number; lastUsed: number }>();
  private readonly starting = new Map<string, Promise<VsCodeTarget>>();

  constructor(
    private readonly executor: VsCodeExecutor,
    private readonly now: () => number = Date.now,
  ) {}

  /** Reuses an in-flight start for the same pod so double clicks do not exec twice. */
  async ensure(session: VsCodeSession): Promise<VsCodeTarget> {
    if (!session.pod_uid) throw new Error("A sessão não está em execução.");
    const uid = session.pod_uid;
    const key = `${session.id}:${uid}`;
    const pending = this.starting.get(key);
    if (pending) return pending;
    const launch = this.start(session.id, uid).finally(() => {
      if (this.starting.get(key) === launch) this.starting.delete(key);
    });
    this.starting.set(key, launch);
    return launch;
  }

  private async start(id: string, uid: string): Promise<VsCodeTarget> {
    const target = await this.executor.ensureVsCode(id, uid);
    this.targets.set(id, { uid, ...target, lastUsed: this.now() });
    return target;
  }

  /** Target of an open editor instance; marks it as used. */
  target(id: string, uid?: string | null): VsCodeTarget | undefined {
    const entry = this.targets.get(id);
    if (!entry) return undefined;
    if (uid && entry.uid !== uid) return undefined;
    entry.lastUsed = this.now();
    return { host: entry.host, port: entry.port };
  }

  async stop(id: string, uid?: string | null): Promise<void> {
    const entry = this.targets.get(id);
    this.targets.delete(id);
    await this.executor.stopVsCode(id, uid ?? entry?.uid).catch(() => {});
  }

  count(): number {
    return this.targets.size;
  }
}
