import { createHmac, timingSafeEqual } from "node:crypto";

export type PreviewClaims = { id: string; uid: string; owner: string; port: number; exp: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makePreviewToken(secret: string, claims: PreviewClaims) {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`harness-preview:v1:${payload}`).digest("base64url");
  return `${payload}.${signature}`;
}

export function readPreviewToken(secret: string, token: string | undefined, now = Date.now()): PreviewClaims | undefined {
  if (!token || token.length > 2048) return;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return;
  const expected = createHmac("sha256", secret).update(`harness-preview:v1:${payload}`).digest();
  const provided = Buffer.from(signature, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return;
  try {
    const value: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!value || typeof value !== "object") return;
    const claims = value as Record<string, unknown>;
    if (typeof claims.id !== "string" || !uuid.test(claims.id) || typeof claims.uid !== "string" || claims.uid.length > 100 ||
      typeof claims.owner !== "string" || claims.owner.length > 200 || typeof claims.port !== "number" || !Number.isInteger(claims.port) ||
      claims.port < 1024 || claims.port > 65535 || typeof claims.exp !== "number" || !Number.isInteger(claims.exp) ||
      claims.exp <= Math.floor(now / 1000)) return;
    return claims as PreviewClaims;
  } catch { return; }
}
