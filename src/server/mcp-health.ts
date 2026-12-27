import { SessionError, type Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";

export type McpHealth = "connected" | "auth" | "unreachable" | "command" | "invalid" | "disabled" | "error";
export type McpServerHealth = { name: string; health: McpHealth; detail: string };
export type McpHealthReport = { session: { id: string; title: string }; servers: McpServerHealth[] };
type Status = "connected" | "pending" | "disabled" | "failed" | "needs_auth";
export type McpServerStatus = { name: string; status: Status; error: string };

const STATUSES = new Set<string>(["connected", "pending", "disabled", "failed", "needs_auth"]);
const MAX_SERVERS = 50;

/** Normalizes the executor's `/api/mcp` payload. */
export function parseMcpServers(body: string): McpServerStatus[] | undefined {
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { return undefined; }
  const rows = payload && typeof payload === "object" && "data" in payload ? payload.data : undefined;
  if (!Array.isArray(rows)) return undefined;
  return rows.slice(0, MAX_SERVERS).flatMap((row: { name?: unknown; status?: { status?: unknown; error?: unknown } } | null): McpServerStatus[] => {
    const status = row?.status?.status;
    if (typeof row?.name !== "string" || !row.name || typeof status !== "string" || !STATUSES.has(status)) return [];
    return [{ name: row.name, status: status as Status, error: typeof row.status?.error === "string" ? row.status.error : "" }];
  });
}

/** Ordered: a refused credential is the most specific answer, and only a server that is up can give it. */
const FAILURES: [McpHealth, RegExp][] = [
  ["auth", /\bHTTP 40[13]\b|unauthori[sz]ed|forbidden|denied access|requires authorization|invalid (?:api[ _-]?key|token|credentials?)/i],
  ["command", /ChildProcess\.spawn|\bENOENT\b|server process exited/i],
  ["unreachable", /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPROTO|getaddrinfo|unable to connect|certificate|TLS|timed? ?out|\bHTTP 5\d\d\b/i],
  ["invalid", /\bHTTP 4\d\d\b|unusable reply|unexpected content type/i],
];

export function classifyMcp(server: McpServerStatus, owner?: string | null): McpServerHealth {
  const detail = redactSecrets(server.error, owner).trim().slice(0, 300);
  if (server.status === "connected" || server.status === "disabled") return { name: server.name, health: server.status, detail: "" };
  if (server.status === "needs_auth") return { name: server.name, health: "auth", detail };
  if (server.status === "pending") return { name: server.name, health: "unreachable", detail: "Sem resposta dentro do tempo do teste." };
  return { name: server.name, health: FAILURES.find(([, pattern]) => pattern.test(detail))?.[0] ?? "error", detail };
}

export type McpHealthDeps = {
  running(): Promise<Session[]>;
  servers(session: Session): Promise<McpServerStatus[] | undefined>;
  /** Asks OpenCode to connect again; resolves when the attempt ends or its own timeout passes. */
  connect(session: Session, name: string): Promise<unknown>;
  sleep?(ms: number): Promise<unknown>;
};

const POLL_MS = 1_000;
const POLLS = 10;
const PARALLEL = 5;
const MAX_ATTEMPTS = 3;

/**
 * Tests the MCP servers from inside a running session, because that is where their network, credentials and
 * commands are the real ones; the manager itself never calls an address a person typed.
 */
export async function checkMcpServers(deps: McpHealthDeps): Promise<McpHealthReport> {
  const sleep = deps.sleep ?? Bun.sleep;
  const candidates = (await deps.running()).slice(0, MAX_ATTEMPTS);
  if (!candidates.length) throw new SessionError(409, "Inicie uma sessão para testar: a conexão é feita de dentro dela, com a rede e as credenciais reais.");
  for (const session of candidates) {
    const read = () => deps.servers(session).catch(() => undefined);
    let servers = await read();
    if (!servers) continue;
    // OpenCode loads the servers on first use, so the list starts empty.
    for (let i = 0; i < POLLS && !servers.length; i++) { await sleep(POLL_MS); servers = await read() ?? servers; }
    // Servers that work are left alone: reconnecting would break a tool call in progress.
    const retry = servers.filter(server => server.status === "failed" || server.status === "needs_auth");
    for (let i = 0; i < retry.length; i += PARALLEL) {
      await Promise.all(retry.slice(i, i + PARALLEL).map(server => deps.connect(session, server.name).catch(() => {})));
    }
    servers = await read() ?? servers;
    for (let i = 0; i < POLLS && servers.some(server => server.status === "pending"); i++) { await sleep(POLL_MS); servers = await read() ?? servers; }
    return { session: { id: session.id, title: session.title }, servers: servers.map(server => classifyMcp(server, session.owner_id)) };
  }
  throw new SessionError(502, "Nenhuma sessão em execução respondeu ao teste. Tente de novo em instantes.");
}
