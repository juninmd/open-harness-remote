import { expect, test } from "bun:test";
import { createTerminalWebSocket, TerminalSessionService, type SessionSocket } from "../src/server/terminal";

test("the preview WebSocket forwards the app headers and the HMR subprotocol", async () => {
  let seen: Headers | undefined;
  const app = Bun.serve<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      seen = request.headers;
      return server.upgrade(request, { data: undefined }) ? undefined : new Response(null, { status: 426 });
    },
    websocket: { message(socket, message) { socket.send(`echo:${message}`); } },
  });
  const manager = Bun.serve<SessionSocket>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const data = {
        previewUrl: `ws://127.0.0.1:${app.port}/`,
        upstreamHeaders: { Cookie: "app=1", Authorization: "Bearer app-token" },
        protocols: ["vite-hmr"],
      };
      return server.upgrade(request, { data }) ? undefined : new Response(null, { status: 426 });
    },
    websocket: createTerminalWebSocket(new TerminalSessionService(async () => { throw new Error("unused"); })),
  });
  try {
    const client = new WebSocket(`ws://127.0.0.1:${manager.port}/`, "vite-hmr");
    const reply = new Promise<string>((resolve, reject) => {
      client.onmessage = event => resolve(String(event.data));
      client.onerror = () => reject(new Error("preview socket failed"));
    });
    client.onopen = () => client.send("ping");
    expect(await reply).toBe("echo:ping");
    expect(client.protocol).toBe("vite-hmr");
    expect(seen?.get("cookie")).toBe("app=1");
    expect(seen?.get("authorization")).toBe("Bearer app-token");
    expect(seen?.get("sec-websocket-protocol")).toBe("vite-hmr");
    client.close();
  } finally {
    await manager.stop(true);
    await app.stop(true);
  }
});
