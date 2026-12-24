import { verifyCallbackToken } from "./pr-requests";
import { SessionError } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";
import type { ArtifactStore } from "./artifacts-store";

export * from "../shared/artifacts";
export * from "../shared/artifact-srcdoc";
export * from "./artifacts-core";
export * from "./artifacts-store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type InternalSessionRecord = { id: string; owner_id: string; state: string };
export type SessionResolver = (id: string) => Promise<InternalSessionRecord | null>;

/** Agent-facing publish endpoint: per-session HMAC bearer, owner comes from the session row. */
export async function handleInternalArtifact(
  request: Request,
  secret: string,
  resolveSession: SessionResolver,
  artifacts: Pick<ArtifactStore, "publish">,
): Promise<Response> {
  const match = /^\/internal\/sessions\/([^/]+)\/artifacts$/.exec(new URL(request.url).pathname);
  if (Buffer.byteLength(secret) < 32 || !match) return new Response("Not found", { status: 404 });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const id = match[1]!;
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!UUID.test(id) || !verifyCallbackToken(secret, id, token)) {
    return Response.json({ error: "Credencial inválida." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const body: unknown = await request.json().catch(() => null);
    const session = await resolveSession(id);
    if (!session) throw new SessionError(404, "Sessão não encontrada.");
    if (session.state !== "running") throw new SessionError(409, "A sessão precisa estar em execução para publicar artefatos.");
    const published = await artifacts.publish(id, session.owner_id, body);
    return Response.json({
      slug: published.slug,
      version: published.version,
      kind: published.kind,
      title: published.title,
      updatedAt: published.updated_at,
      created: published.created,
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (failure) {
    if (failure instanceof SessionError) {
      return Response.json({ error: redactSecrets(failure.message) }, { status: failure.status, headers: { "Cache-Control": "no-store" } });
    }
    throw failure;
  }
}
