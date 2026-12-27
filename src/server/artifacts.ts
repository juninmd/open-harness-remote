import { callbackSession } from "./internal-callback";
import { SessionError } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";
import type { ArtifactStore } from "./artifacts-store";

export * from "../shared/artifacts";
export * from "../shared/artifact-srcdoc";
export * from "./artifacts-core";
export * from "./artifacts-store";

export type InternalSessionRecord = { id: string; owner_id: string; state: string };
export type SessionResolver = (id: string) => Promise<InternalSessionRecord | null>;

/** Agent-facing publish endpoint: per-session HMAC bearer, owner comes from the session row. */
export async function handleInternalArtifact(
  request: Request,
  secret: string,
  resolveSession: SessionResolver,
  artifacts: Pick<ArtifactStore, "publish">,
): Promise<Response> {
  const id = callbackSession(request, secret, "artifacts");
  if (id instanceof Response) return id;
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
