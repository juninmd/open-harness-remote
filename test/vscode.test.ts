import { afterAll, describe, expect, test } from "bun:test";
import { VSCODE_PORT, VsCodeService, vscodeLaunchScript, vscodeStopScript } from "../src/server/vscode";
import { VsCodeProxy, type VsCodeSocketData } from "../src/server/vscode-proxy";

describe("VS Code launch scripts", () => {
  test("starts code-server on loopback with auth off and tracks its pid", () => {
    const script = vscodeLaunchScript();
    expect(script).toContain(`--bind-addr 127.0.0.1:${VSCODE_PORT}`);
    expect(script).toContain("--auth none");
    expect(script).not.toContain("0.0.0.0");
    expect(script).toContain("command -v code-server");
    expect(script).toContain("/session/workspace");
    expect(script).toContain("--user-data-dir /session/home/.config/harness-vscode");
    expect(script).toContain(".harness-vscode.pid");
    expect(script).toContain("NO_BINARY");
    expect(script).toContain('printf "TIMEOUT\\n"');
    expect(script).not.toContain("exit 45");
  });

  test("stops the recorded process and validates the pod uid", () => {
    const script = vscodeStopScript();
    expect(script).toContain('test "$HARNESS_POD_UID" = "$1"');
    expect(script).toContain("kill");
    expect(script).toContain(".harness-vscode.pid");
  });
});

describe("VsCodeService", () => {
  test("ensures a target per session pod, invalidates mismatched pods and stops it", async () => {
    const ensured: [string, string][] = [];
    const stopped: [string, string | undefined][] = [];
    const service = new VsCodeService({
      async ensureVsCode(id, uid) {
        ensured.push([id, uid]);
        return { host: "127.0.0.1", port: uid === "pod-a" ? 4100 : 4200 };
      },
      async stopVsCode(id, uid) { stopped.push([id, uid]); },
    });
    await service.ensure({ id: "s1", pod_uid: "pod-a" });
    expect(service.target("s1", "pod-a")).toEqual({ host: "127.0.0.1", port: 4100 });
    expect(service.target("s1", "pod-b")).toBeUndefined();
    expect(service.count()).toBe(1);
    await service.ensure({ id: "s1", pod_uid: "pod-b" });
    expect(service.target("s1", "pod-b")).toEqual({ host: "127.0.0.1", port: 4200 });
    await service.stop("s1");
    expect(service.target("s1")).toBeUndefined();
    expect(stopped).toEqual([["s1", "pod-b"]]);
    expect(ensured).toEqual([["s1", "pod-a"], ["s1", "pod-b"]]);
    await expect(service.ensure({ id: "s2", pod_uid: null })).rejects.toThrow("não está em execução");
  });

  test("dedupes concurrent opens for the same pod", async () => {
    let calls = 0;
    const release = Promise.withResolvers<void>();
    const service = new VsCodeService({
      async ensureVsCode() {
        calls++;
        await release.promise;
        return { host: "127.0.0.1", port: 4100 };
      },
      async stopVsCode() {},
    });
    const first = service.ensure({ id: "s1", pod_uid: "pod-a" });
    const second = service.ensure({ id: "s1", pod_uid: "pod-a" });
    release.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ host: "127.0.0.1", port: 4100 });
    expect(b).toEqual(a);
    expect(calls).toBe(1);
  });
});

describe("VsCodeProxy", () => {
  let upstream: ReturnType<typeof Bun.serve>;
  let upstreamOrigin = "";
  let seenCookie: string | null = null;
  let seenAuthorization: string | null = null;
  let seenPath = "";
  let seenProtocol: string | null = null;
  const service = new VsCodeService({
    async ensureVsCode() { return { host: "127.0.0.1", port: upstream.port! }; },
    async stopVsCode() {},
  });
  const proxy = new VsCodeProxy(service);

  upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      const url = new URL(req.url);
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
        seenCookie = req.headers.get("cookie");
        seenAuthorization = req.headers.get("authorization");
        seenProtocol = req.headers.get("sec-websocket-protocol");
        const protocol = seenProtocol?.split(",")[0]?.trim();
        if (server.upgrade(req, { data: {}, headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : undefined })) return;
        return new Response("upgrade failed", { status: 400 });
      }
      if (url.pathname === "/page") {
        seenCookie = req.headers.get("cookie");
        seenAuthorization = req.headers.get("authorization");
        seenPath = url.pathname + url.search;
        return Response.json({ ok: true });
      }
      if (url.pathname === "/redirect") {
        return new Response(null, { status: 302, headers: { location: "/next?x=1" } });
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws, message) {
        ws.send(`echo:${message}`);
      },
    },
  });
  upstreamOrigin = `http://127.0.0.1:${upstream.port}`;
  const proxyServer = Bun.serve<VsCodeSocketData>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const url = new URL(req.url);
      const id = /^\/vscode\/([^/]+)/.exec(url.pathname)?.[1] ?? "";
      // Browsers send Origin on the upgrade; mirror the manager's public origin for the test client.
      const headers = new Headers(req.headers);
      if (headers.get("upgrade")?.toLowerCase() === "websocket") headers.set("origin", url.origin);
      const proxied = new Request(req, { headers });
      const result = await proxy.handleRequest(proxied, id, data => server.upgrade(req, {
        data,
        headers: data.protocols[0] ? { "Sec-WebSocket-Protocol": data.protocols[0] } : undefined,
      }));
      return result ?? new Response();
    },
    websocket: {
      open: ws => proxy.open(ws),
      message: (ws, message) => proxy.message(ws, message),
      close: ws => proxy.close(ws),
    },
  });

  afterAll(() => {
    proxyServer.stop(true);
    upstream.stop(true);
  });

  test("refuses paths for sessions without an open editor", async () => {
    const response = await proxy.handleRequest(new Request("https://app.test/vscode/s1/page"), "missing", () => false);
    expect(response?.status).toBe(404);
  });

  test("redirects the bare prefix to a trailing slash and rejects traversal paths", async () => {
    await service.ensure({ id: "s1", pod_uid: "pod-a" });
    const bare = await proxy.handleRequest(new Request("https://app.test/vscode/s1?q=1"), "s1", () => false);
    expect(bare?.status).toBe(302);
    expect(bare?.headers.get("location")).toBe("/vscode/s1/?q=1");
    for (const path of ["/vscode/s1/%2e%2e/page", "/vscode/s1/a%5c..%5cpage", "/vscode/s1/%00"]) {
      const invalid = await proxy.handleRequest(new Request(`https://app.test${path}`), "s1", () => false);
      expect(invalid?.status).toBe(400);
    }
  });

  test("forwards HTTP without harness cookies/authorization and keeps links under the prefix", async () => {
    await service.ensure({ id: "s1", pod_uid: "pod-a" });
    const response = await proxy.handleRequest(new Request("https://app.test/vscode/s1/page?q=1", {
      headers: { cookie: "harness_session=secret", authorization: "Bearer secret" },
    }), "s1", () => false);
    expect(response?.status).toBe(200);
    expect(await response!.json()).toEqual({ ok: true });
    expect(seenCookie).toBeNull();
    expect(seenAuthorization).toBeNull();
    expect(seenPath).toBe("/page?q=1");

    const redirect = await proxy.handleRequest(new Request("https://app.test/vscode/s1/redirect"), "s1", () => false);
    expect(redirect?.status).toBe(302);
    expect(redirect?.headers.get("location")).toBe("/vscode/s1/next?x=1");
  });

  test("bridges WebSockets to code-server after checking the request origin", async () => {
    // Wrong Origin on the upgrade is refused before calling `upgrade`.
    const refused = await proxy.handleRequest(new Request("https://app.test/vscode/s1/ws", {
      headers: { upgrade: "websocket", origin: "https://evil.test" },
    }), "s1", () => true);
    expect(refused?.status).toBe(403);

    const socket = new WebSocket(`ws://127.0.0.1:${proxyServer.port}/vscode/s1/ws`);
    const reply = await new Promise<string>((resolve, reject) => {
      socket.onopen = () => socket.send("ping");
      socket.onmessage = event => resolve(String(event.data));
      socket.onerror = () => reject(new Error("socket error"));
      setTimeout(() => reject(new Error("timeout")), 4000);
    });
    socket.close();
    expect(reply).toBe("echo:ping");
    expect(seenCookie).toBeNull();
    expect(seenAuthorization).toBeNull();
  });

  test("forwards WebSocket subprotocols between browser and code-server", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${proxyServer.port}/vscode/s1/ws`, "code-server");
    const reply = await new Promise<string>((resolve, reject) => {
      socket.onopen = () => socket.send("proto");
      socket.onmessage = event => resolve(String(event.data));
      socket.onerror = () => reject(new Error("socket error"));
      setTimeout(() => reject(new Error("timeout")), 4000);
    });
    expect(reply).toBe("echo:proto");
    expect(seenProtocol).toBe("code-server");
    expect(socket.protocol).toBe("code-server");
    socket.close();
  });
});
