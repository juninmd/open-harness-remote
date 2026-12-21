/**
 * Local HTTPS terminator for the minikube homologation stack.
 *
 * The manager expects the public origin to be HTTPS and reads preview
 * requests from subdomains such as p<id>x5173.127.0.0.1.nip.io. This proxy
 * terminates TLS, preserves the original Host header, adds the
 * X-Forwarded-Proto header and bridges WebSocket upgrades, mirroring what an
 * ingress controller does in the real deployment.
 */
const upstream = (process.env.PROXY_UPSTREAM ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
const upstreamWs = upstream.replace(/^http/, "ws");
const port = Number(process.env.PROXY_PORT ?? "443");
const cert = process.env.PROXY_CERT ?? "deploy/minikube-cert.pem";
const key = process.env.PROXY_KEY ?? "deploy/minikube-key.pem";

const hopHeaders = new Set(["connection", "upgrade", "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "host"]);

function upstreamHeaders(request, url) {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!hopHeaders.has(name.toLowerCase())) headers.set(name, value);
  }
  headers.set("host", url.host);
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", url.host);
  return headers;
}

Bun.serve({
  hostname: "0.0.0.0",
  port,
  tls: { cert: Bun.file(cert), key: Bun.file(key) },
  async fetch(request, server) {
    const url = new URL(request.url);
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const upgraded = server.upgrade(request, {
        data: {
          upstreamUrl: `${upstreamWs}${url.pathname}${url.search}`,
          headers: upstreamHeaders(request, url),
        },
      });
      return upgraded ? undefined : new Response("WebSocket upgrade failed", { status: 426 });
    }
    const headers = upstreamHeaders(request, url);
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
    const upstreamResponse = await fetch(`${upstream}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      // Pass gzip through: a decompressed body with the original Content-Encoding header is unreadable.
      decompress: false,
      // `kubectl port-forward` drops idle connections, so a reused one fails with ECONNRESET.
      keepalive: false,
    });
    const responseHeaders = new Headers();
    for (const [name, value] of upstreamResponse.headers) responseHeaders.append(name, value);
    const cookies = upstreamResponse.headers.getSetCookie?.() ?? [];
    if (cookies.length) {
      responseHeaders.delete("set-cookie");
      for (const cookie of cookies) responseHeaders.append("set-cookie", cookie);
    }
    return new Response(upstreamResponse.body, { status: upstreamResponse.status, headers: responseHeaders });
  },
  websocket: {
    open(socket) {
      const state = socket.data;
      const upstreamSocket = new WebSocket(state.upstreamUrl, { headers: state.headers });
      state.upstream = upstreamSocket;
      state.pending = [];
      upstreamSocket.addEventListener("open", () => {
        for (const message of state.pending) upstreamSocket.send(message);
        state.pending = [];
      });
      upstreamSocket.addEventListener("message", event => socket.send(event.data));
      upstreamSocket.addEventListener("close", event => {
        try { socket.close(event.code || 1000, event.reason || ""); } catch { /* already closed */ }
      });
      upstreamSocket.addEventListener("error", () => {
        try { socket.close(1011, "Upstream WebSocket failed"); } catch { /* already closed */ }
      });
    },
    message(socket, message) {
      const upstreamSocket = socket.data.upstream;
      if (upstreamSocket?.readyState === WebSocket.OPEN) upstreamSocket.send(message);
      else socket.data.pending?.push(message);
    },
    close(socket) {
      try { socket.data.upstream?.close(); } catch { /* already closed */ }
    },
  },
});
console.log(`HTTPS homologation proxy on https://0.0.0.0:${port} -> ${upstream} (WebSocket bridged)`);
