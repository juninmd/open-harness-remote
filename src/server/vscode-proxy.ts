import type { ServerWebSocket } from "bun";
import type { VsCodeService } from "./vscode";

const HOP_HEADERS = ["host", "connection", "upgrade", "keep-alive", "transfer-encoding", "cookie", "authorization"];
const UPSTREAM_TIMEOUT_MS = 15_000;
const utf8Encoder = new TextEncoder();

function truncateUtf8(value: string, maxBytes: number): string {
  if (!value || utf8Encoder.encode(value).byteLength <= maxBytes) return value;
  let bytes = 0;
  let out = "";
  for (const ch of value) {
    const size = utf8Encoder.encode(ch).byteLength;
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

export type VsCodeSocketData = {
  kind: "vscode";
  sessionId: string;
  target: string;
  origin: string;
  protocols: string[];
  upstream?: WebSocket;
  queue?: (string | ArrayBuffer | Uint8Array<ArrayBuffer>)[];
  release?: () => void;
  closed?: boolean;
};

export function isVsCodeSocket(data: unknown): data is VsCodeSocketData {
  return (data as VsCodeSocketData | undefined)?.kind === "vscode";
}

/**
 * Reverse proxy `/vscode/<sessionId>/*` to the session pod's loopback code-server.
 * The manager's login gate already authorized the request; the harness cookies and
 * bearer headers are stripped so they never reach the workspace container.
 */
export class VsCodeProxy {
  constructor(private readonly service: VsCodeService, private readonly timeoutMs = UPSTREAM_TIMEOUT_MS) {}

  async handleRequest(
    request: Request,
    sessionId: string,
    upgrade: (data: VsCodeSocketData) => boolean,
  ): Promise<Response | undefined> {
    const target = this.service.target(sessionId);
    if (!target) {
      return new Response("O VS Code desta sessão não está aberto. Use o botão VS Code na sessão.", { status: 404 });
    }
    const url = new URL(request.url);
    const prefix = `/vscode/${sessionId}`;
    if (url.pathname === prefix) {
      return new Response(null, { status: 302, headers: { Location: `${prefix}/${url.search}`, "Cache-Control": "no-store" } });
    }
    const rest = url.pathname.slice(prefix.length);
    if (!rest.startsWith("/") || rest.includes("\0") || rest.includes("\\")) {
      return new Response("Caminho inválido.", { status: 400 });
    }
    try {
      const decoded = decodeURIComponent(rest);
      if (/[\u0000-\u001f\u007f]/.test(decoded) || decoded.includes("\\") ||
        decoded.split("/").some((segment) => segment === ".." || segment === ".")) {
        return new Response("Caminho inválido.", { status: 400 });
      }
    } catch {
      return new Response("Caminho inválido.", { status: 400 });
    }

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (request.headers.get("origin") !== url.origin) {
        return new Response("Origem inválida.", { status: 403 });
      }
      const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const upgraded = upgrade({
        kind: "vscode",
        sessionId,
        // Plain ws only to the local port-forward; the browser side is wss through the ingress.
        // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket
        target: `ws://${target.host}:${target.port}${rest}${url.search}`,
        origin: `http://${target.host}:${target.port}`,
        protocols,
      });
      if (upgraded) return undefined;
      return new Response("Upgrade failed", { status: 400 });
    }

    const headers = new Headers(request.headers);
    for (const name of HOP_HEADERS) headers.delete(name);
    const controller = new AbortController();
    const headerTimer = setTimeout(() => controller.abort(), this.timeoutMs);
    let upstream: Response;
    try {
      upstream = await fetch(`http://${target.host}:${target.port}${rest}${url.search}`, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return new Response("code-server indisponível na sessão.", { status: 502 });
    } finally {
      clearTimeout(headerTimer);
    }
    const out = new Headers(upstream.headers);
    const location = out.get("location");
    if (location?.startsWith("/")) out.set("location", `/vscode/${sessionId}${location}`);
    out.delete("content-encoding");
    out.delete("content-length");
    return new Response(upstream.body, { status: upstream.status, headers: out });
  }

  open(ws: ServerWebSocket<VsCodeSocketData>): void {
    const data = ws.data;
    data.queue = [];
    const upstream = new WebSocket(data.target, {
      headers: { Origin: data.origin },
      protocols: data.protocols,
    } as unknown as string[]);
    upstream.binaryType = "arraybuffer";
    data.upstream = upstream;
    upstream.onopen = () => {
      for (const message of data.queue ?? []) upstream.send(message);
      data.queue = undefined;
    };
    upstream.onmessage = (event) => {
      if (!data.closed) ws.send(event.data as string | ArrayBuffer);
    };
    upstream.onclose = (event) => {
      if (data.closed) return;
      // 1005/1006 are reserved and cannot be sent on a close frame; RFC 6455 caps reasons at 123 UTF-8 bytes.
      ws.close(event.code === 1000 || event.code >= 3000 ? event.code : 1000, truncateUtf8(event.reason, 123));
    };
    upstream.onerror = () => {
      if (!data.closed) ws.close(1011, "upstream error");
    };
  }

  message(ws: ServerWebSocket<VsCodeSocketData>, message: string | Buffer): void {
    if (ws.data.closed) return;
    const { upstream, queue } = ws.data;
    const frame = message as string | Uint8Array<ArrayBuffer>;
    if (queue) queue.push(frame);
    else if (upstream?.readyState === WebSocket.OPEN) upstream.send(frame);
  }

  close(ws: ServerWebSocket<VsCodeSocketData>): void {
    if (ws.data.closed) return;
    ws.data.closed = true;
    ws.data.queue = undefined;
    const upstream = ws.data.upstream;
    ws.data.release?.();
    if (upstream && upstream.readyState <= WebSocket.OPEN) upstream.close();
  }
}
