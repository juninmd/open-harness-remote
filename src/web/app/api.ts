import { markConnected, markDisconnected } from "./connection";

/** Typed fetch wrapper shared by every page. Errors carry the server's message. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  // Reads give up after 20s so a half-open mobile connection cannot freeze a polling loop; writes may legitimately take long.
  const signal = options.signal ?? (!options.method || options.method === "GET" ? AbortSignal.timeout(20_000) : undefined);
  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", ...options, signal });
  } catch (failure) {
    markDisconnected();
    throw failure;
  }
  markConnected();
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new ApiError(typeof body.error === "string" && body.error ? body.error : "Falha ao acessar o serviço.", response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function postJson<T = unknown>(path: string, body: unknown, options: RequestInit = {}): Promise<T> {
  const { headers, ...rest } = options;
  return api<T>(path, {
    method: "POST",
    ...rest,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function errorMessage(failure: unknown, fallback = "Não foi possível concluir a operação."): string {
  return failure instanceof Error && failure.message ? failure.message : fallback;
}
