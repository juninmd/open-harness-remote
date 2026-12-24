import { timingSafeEqual } from "node:crypto";
import { conversationProxy } from "../../src/server/conversation-proxy";

const { HARNESS_OPENCODE_UPSTREAM, HARNESS_OPENCODE_UPSTREAM_PASSWORD, HARNESS_OPENCODE_SESSION,
  HARNESS_PROXY_PASSWORD } = process.env;
const port = Number(process.env.HARNESS_PROXY_PORT ?? 14100);
if (!HARNESS_OPENCODE_UPSTREAM || !HARNESS_OPENCODE_UPSTREAM_PASSWORD || !HARNESS_OPENCODE_SESSION ||
  !HARNESS_PROXY_PASSWORD || HARNESS_PROXY_PASSWORD.length < 24 || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Configure the upstream, scoped session, and separate proxy password.");
}
const upstream = new URL(HARNESS_OPENCODE_UPSTREAM);
if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1") {
  throw new Error("The prototype expects a local SSH tunnel.");
}
const basic = (password: string) => "Basic " + Buffer.from("opencode:" + password).toString("base64");
const expected = Buffer.from(basic(HARNESS_PROXY_PASSWORD));
const relay = conversationProxy(upstream, HARNESS_OPENCODE_SESSION, basic(HARNESS_OPENCODE_UPSTREAM_PASSWORD));
// As PID 1 the default action of SIGTERM is ignored, which held every stop for the 30 s grace period.
process.on("SIGTERM", () => process.exit(0));
Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 0,
  // A 12,000 character prompt can take 48 KB in UTF-8.
  maxRequestBodySize: 65536,
  async fetch(request) {
    if (new URL(request.url).host !== `127.0.0.1:${port}` || request.headers.has("origin")) {
      return new Response(null, { status: 403 });
    }
    const supplied = Buffer.from(request.headers.get("authorization") ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Harness prototype"' } });
    }
    const response = await relay(request);
    if (process.env.HARNESS_PROXY_TRACE === "1") {
      console.log(request.method, new URL(request.url).pathname, response.status);
    }
    return response;
  },
});
console.log(`Scoped OpenCode proxy listening on 127.0.0.1:${port}`);
