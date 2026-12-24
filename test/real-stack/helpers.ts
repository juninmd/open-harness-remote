import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

export type RealStackState = {
  baseUrl: string;
  dbUrl: string;
  secret: string;
  tokens: { alice: string; bob: string; apiToken: string };
  ids: {
    aliceRunning: string;
    aliceStopped: string;
    aliceArchived: string;
    bobRunning: string;
    aliceRoutineEnabled: string;
    bobRoutine: string;
  };
  tempDir: string;
  statePath: string;
  opencodePort: number;
};

let cached: RealStackState | undefined;

export function state(): RealStackState {
  if (cached) return cached;
  const path = process.env.HARNESS_REAL_STACK_STATE;
  if (!path) throw new Error("HARNESS_REAL_STACK_STATE is not set. Run `bun run test:real-stack`.");
  cached = JSON.parse(readFileSync(path, "utf8")) as RealStackState;
  return cached;
}

export function callbackTokenFor(sessionId: string): string {
  return createHmac("sha256", state().secret).update(`harness-remote/pr-callback/v1:${sessionId}`).digest("base64url");
}

export type ApiOptions = {
  method?: string;
  owner?: "alice" | "bob";
  origin?: string;
  body?: unknown;
  headers?: Record<string, string>;
  rawCookie?: string;
};

export type ApiResponse = {
  status: number;
  headers: Headers;
  text: string;
  json: any;
};

export async function api(path: string, options: ApiOptions = {}): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.owner) headers.Cookie = `harness_session=${state().tokens[options.owner]}`;
  if (options.rawCookie) headers.Cookie = options.rawCookie;
  const method = options.method ?? "GET";
  const origin = options.origin ?? state().baseUrl;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers.Origin = origin;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${state().baseUrl}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, headers: response.headers, text, json };
}

/** Accepts structured JSONB detail (post-fix) and the legacy double-encoded string (current master). */
export function detailOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
