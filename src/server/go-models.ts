export type GoModel = { id: string; name: string };

const ENDPOINT = "https://opencode.ai/inference/go/v1/models";
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/;
const MAX_BYTES = 1_000_000;
const FAILURE_TTL_MS = 30_000;
const MAX_MODELS = 200;
const TTL_MS = 10 * 60_000;

/** `data[].id` from the OpenAI-shaped list, as `opencode-go/<id>`; invalid rows are dropped. */
export function parseGoModels(payload: unknown): GoModel[] {
  const rows = payload && typeof payload === "object" && "data" in payload && Array.isArray(payload.data) ? payload.data : [];
  const models = new Map<string, GoModel>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || !("id" in row) || typeof row.id !== "string" || !MODEL_ID.test(row.id) || row.id.includes("..")) continue;
    const name = "name" in row && typeof row.name === "string" ? row.name.slice(0, 120) : row.id;
    models.set(row.id, { id: `opencode-go/${row.id}`, name });
    if (models.size >= MAX_MODELS) break;
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
}

let cached: { at: number; models: GoModel[] } | undefined;
let failed: { at: number; message: string } | undefined;
let inflight: Promise<GoModel[]> | undefined;

async function fetchModels(fetchImpl: typeof fetch): Promise<GoModel[]> {
  const response = await fetchImpl(ENDPOINT, { signal: AbortSignal.timeout(5000), redirect: "error" });
  if (!response.ok) throw new Error(`OpenCode Go respondeu HTTP ${response.status} ao listar modelos.`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error("A lista de modelos do OpenCode Go é grande demais.");
  const models = parseGoModels(JSON.parse(text));
  if (!models.length) throw new Error("A API do OpenCode Go não retornou modelos utilizáveis.");
  return models;
}

/** Public catalogue (no key involved): cached, concurrent calls share one request, and an outage is remembered briefly. */
export async function listGoModels(fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<GoModel[]> {
  if (cached && now - cached.at < TTL_MS) return cached.models;
  if (failed && now - failed.at < FAILURE_TTL_MS) throw new Error(failed.message);
  inflight ??= fetchModels(fetchImpl)
    .then(models => { cached = { at: now, models }; failed = undefined; return models; })
    .catch((failure: unknown) => {
      const message = failure instanceof Error && !(failure instanceof SyntaxError) ? failure.message : "A resposta do OpenCode Go veio em formato inválido.";
      failed = { at: now, message };
      throw new Error(message);
    })
    .finally(() => { inflight = undefined; });
  return inflight;
}

/** Test hook: forget cached state. */
export function resetGoModels() { cached = undefined; failed = undefined; inflight = undefined; }
