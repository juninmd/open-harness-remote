// End-to-end proof that the Terminal tab is the real OpenCode TUI: logs in with
// the homologation API token, opens the session terminal WebSocket, receives
// the TUI render, types into it and receives the echo/response back.
// Usage: bun deploy/homologate-tui.ts [baseUrl] [token]
const base = (process.argv[2] ?? "http://127.0.0.1:18080").replace(/\/$/, "");
const token = process.argv[3] ?? "local-homologation-token-0123456789abcdef";
const host = "vibe.127.0.0.1.nip.io";
const origin = "https://vibe.127.0.0.1.nip.io";
const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) process.exitCode = 1; };

let cookie = "";
async function req(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", host);
  if (cookie) headers.set("Cookie", cookie);
  if (init.method) headers.set("Origin", origin);
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const session = (res.headers.getSetCookie?.() ?? []).find((v: string) => v.startsWith("harness_session="));
  if (session) cookie = session.split(";")[0]!;
  return { status: res.status, json: await res.json().catch(() => null) };
}

const login = await req("/auth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
check("token login", login.status === 200 && Boolean(cookie), `status=${login.status}`);

let { json: list } = await req("/api/sessions");
let session = (list?.sessions ?? []).find((s: any) => s.state === "running");
if (!session) {
  const created = await req("/api/sessions", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ title: "Homologação TUI" }),
  });
  check("session create", created.status === 202, `status=${created.status}`);
  for (let i = 0; i < 40 && !session; i++) {
    await Bun.sleep(3000);
    list = (await req("/api/sessions")).json;
    session = (list?.sessions ?? []).find((s: any) => s.id === created.json?.id && s.state === "running");
  }
}
check("running session available", Boolean(session), session ? `id=${session.id}` : "");

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g, "");
let received = "";
let wsError = "";
const wsUrl = `${base.replace(/^http/, "ws")}/api/sessions/${session.id}/terminal?columns=120&rows=40`;
const ws = new WebSocket(wsUrl, { headers: { Host: host, Origin: origin, Cookie: cookie } } as any);
ws.binaryType = "arraybuffer";
const opened = new Promise<boolean>(resolve => {
  ws.addEventListener("open", () => resolve(true));
  ws.addEventListener("error", event => { wsError = String((event as any).message ?? event); resolve(false); });
  setTimeout(() => resolve(false), 15_000);
});
ws.addEventListener("message", event => {
  const data = event.data;
  received += data instanceof ArrayBuffer ? new TextDecoder().decode(data) : String(data);
});
ws.addEventListener("close", event => { wsError = wsError || `closed code=${event.code} reason=${event.reason}`; });

const isOpen = await opened;
check("terminal WebSocket opens (real TUI)", isOpen, wsError);

// Wait for the TUI first render (OpenCode draws its session UI).
for (let i = 0; i < 30 && !/New session|OpenCode|ctrl\+p/i.test(strip(received)); i++) await Bun.sleep(1000);
await Bun.sleep(2000);
const firstRender = strip(received);
check("TUI renders OpenCode UI on connect", /New session|OpenCode|ctrl\+p/i.test(firstRender), `chars=${firstRender.trim().length} sample=${JSON.stringify(firstRender.trim().slice(0, 200))}`);

// Type into the TUI prompt and look for the echo/response. Send each char as
// the xterm client would and give the TUI time to repaint its input box.
const marker = "harness-tui-probe";
const before = received.length;
let echoed = false;
for (let attempt = 0; attempt < 3 && !echoed; attempt++) {
  if (ws.readyState !== WebSocket.OPEN) break;
  for (const ch of marker) { ws.send(ch); await Bun.sleep(120); }
  await Bun.sleep(5000);
  echoed = strip(received.slice(before)).includes(marker) || strip(received).includes(marker);
}
const afterInput = strip(received.slice(before));
check("TUI echoes typed input (send+receive)", echoed, `newChars=${afterInput.trim().length} tail=${JSON.stringify(afterInput.trim().slice(-200))}`);

ws.close();
await Bun.sleep(500);
console.log(results.join("\n"));
