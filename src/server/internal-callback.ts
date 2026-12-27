import { createHmac, timingSafeEqual } from "node:crypto";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The pod proves which session it is with an HMAC only the manager can derive; it unlocks nothing but this one request. */
export function callbackToken(secret: string, sessionId: string) {
  return createHmac("sha256", secret).update(`harness-remote/pr-callback/v1:${sessionId}`).digest("base64url");
}

export function verifyCallbackToken(secret: string, sessionId: string, token: string | undefined) {
  if (!token) return false;
  const expected = Buffer.from(callbackToken(secret, sessionId));
  const received = Buffer.from(token);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/**
 * Checks a call from the in-pod MCP server to `/internal/sessions/:id/<action>`. Disabled (404) when no 32-byte
 * secret exists to sign tokens with. Returns the session the token proves, or the refusal.
 */
export function callbackSession(request: Request, secret: string, action: string): string | Response {
  const [, id, received] = /^\/internal\/sessions\/([^/]+)\/([a-z-]+)$/.exec(new URL(request.url).pathname) ?? [];
  if (Buffer.byteLength(secret) < 32 || !id || received !== action) return new Response("Not found", { status: 404 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!uuid.test(id) || !verifyCallbackToken(secret, id, token)) {
    return Response.json({ error: "Credencial inválida." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  return id;
}
