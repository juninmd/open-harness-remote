import type { SQL } from "bun";
import type { ArtifactKind, ArtifactSummary, ArtifactVersionMeta } from "../shared/artifacts";
import { SessionError } from "./sessions";
import {
  artifactSha256,
  parseArtifactInput,
  type ArtifactDetail,
  type PublishedArtifact,
} from "./artifacts-core";

type ArtifactRow = {
  id: string;
  session_id: string;
  slug: string;
  title: string;
  kind: ArtifactKind;
  language: string;
  description: string;
  current_version: number;
  created_at: Date | string;
  updated_at: Date | string;
};
type VersionRow = {
  version: number;
  content?: string;
  content_bytes: number;
  sha256: string;
  summary: string;
  created_at: Date | string;
};
type SummaryRow = ArtifactRow & { version_count: number; content_bytes: number; sha256: string; version_summary: string };

const iso = (value: Date | string) => value instanceof Date ? value.toISOString() : String(value);

function toSummary(row: SummaryRow): ArtifactSummary {
  return {
    id: row.id,
    session_id: row.session_id,
    slug: row.slug,
    title: row.title,
    kind: row.kind,
    language: row.language,
    description: row.description,
    current_version: row.current_version,
    version_count: row.version_count,
    content_bytes: row.content_bytes,
    sha256: row.sha256,
    summary: row.version_summary,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function toVersionMeta(row: VersionRow): ArtifactVersionMeta {
  return {
    version: row.version,
    content_bytes: row.content_bytes,
    sha256: row.sha256,
    summary: row.summary,
    created_at: iso(row.created_at),
  };
}

/** All artifact reads and writes are scoped by session_id + owner_id, including archived sessions. */
export class ArtifactStore {
  constructor(private readonly db: SQL) {}

  async list(sessionId: string, owner: string): Promise<ArtifactSummary[]> {
    const rows = await this.db<SummaryRow[]>`
      SELECT a.id, a.session_id, a.slug, a.title, a.kind, a.language, a.description, a.current_version,
        a.created_at, a.updated_at,
        (SELECT count(*)::int FROM harness_session_artifact_versions vc WHERE vc.artifact_id = a.id) AS version_count,
        v.content_bytes, v.sha256, v.summary AS version_summary
      FROM harness_session_artifacts a
      JOIN harness_session_artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version
      WHERE a.session_id = ${sessionId} AND a.owner_id = ${owner}
      ORDER BY a.updated_at DESC, a.created_at DESC`;
    return rows.map(toSummary);
  }

  async summary(sessionId: string, owner: string, slug: string): Promise<ArtifactSummary | null> {
    const [row] = await this.db<SummaryRow[]>`
      SELECT a.id, a.session_id, a.slug, a.title, a.kind, a.language, a.description, a.current_version,
        a.created_at, a.updated_at,
        (SELECT count(*)::int FROM harness_session_artifact_versions vc WHERE vc.artifact_id = a.id) AS version_count,
        v.content_bytes, v.sha256, v.summary AS version_summary
      FROM harness_session_artifacts a
      JOIN harness_session_artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version
      WHERE a.session_id = ${sessionId} AND a.owner_id = ${owner} AND a.slug = ${slug}`;
    return row ? toSummary(row) : null;
  }

  async detail(sessionId: string, owner: string, slug: string, requestedVersion?: number): Promise<ArtifactDetail | null> {
    const [artifactRow] = await this.db<SummaryRow[]>`
      SELECT a.id, a.session_id, a.slug, a.title, a.kind, a.language, a.description, a.current_version,
        a.created_at, a.updated_at,
        (SELECT count(*)::int FROM harness_session_artifact_versions vc WHERE vc.artifact_id = a.id) AS version_count,
        v.content_bytes, v.sha256, v.summary AS version_summary
      FROM harness_session_artifacts a
      JOIN harness_session_artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version
      WHERE a.session_id = ${sessionId} AND a.owner_id = ${owner} AND a.slug = ${slug}`;
    if (!artifactRow) return null;
    const version = requestedVersion ?? artifactRow.current_version;
    const [versionRow] = await this.db<VersionRow[]>`
      SELECT v.version, v.content, v.content_bytes, v.sha256, v.summary, v.created_at
      FROM harness_session_artifact_versions v
      JOIN harness_session_artifacts a ON a.id = v.artifact_id
      WHERE a.session_id = ${sessionId} AND a.owner_id = ${owner} AND a.slug = ${slug} AND v.version = ${version}`;
    if (!versionRow || versionRow.content === undefined) return null;
    const versions = await this.db<VersionRow[]>`
      SELECT v.version, v.content_bytes, v.sha256, v.summary, v.created_at
      FROM harness_session_artifact_versions v
      JOIN harness_session_artifacts a ON a.id = v.artifact_id
      WHERE a.session_id = ${sessionId} AND a.owner_id = ${owner} AND a.slug = ${slug}
      ORDER BY v.version ASC`;
    return {
      artifact: toSummary(artifactRow),
      versions: versions.map(toVersionMeta),
      version: versionRow.version,
      content: versionRow.content,
      content_bytes: versionRow.content_bytes,
      sha256: versionRow.sha256,
      summary: versionRow.summary,
      created_at: iso(versionRow.created_at),
    };
  }

  async publish(sessionId: string, owner: string, raw: unknown): Promise<PublishedArtifact> {
    const input = parseArtifactInput(raw);
    const bytes = Buffer.byteLength(input.content, "utf8");
    const sha256 = artifactSha256(input.content);
    return this.db.begin(async tx => {
      let [existing] = await tx<ArtifactRow[]>`
        SELECT id, session_id, slug, title, kind, language, description, current_version, created_at, updated_at
        FROM harness_session_artifacts
        WHERE session_id = ${sessionId} AND owner_id = ${owner} AND slug = ${input.slug}
        FOR UPDATE`;
      if (!existing) {
        const [inserted] = await tx<ArtifactRow[]>`
          INSERT INTO harness_session_artifacts
            (session_id, owner_id, slug, title, kind, language, description, current_version)
          VALUES (${sessionId}, ${owner}, ${input.slug}, ${input.title}, ${input.kind}, ${input.language}, ${input.description}, 1)
          ON CONFLICT (session_id, slug) DO NOTHING
          RETURNING id, session_id, slug, title, kind, language, description, current_version, created_at, updated_at`;
        if (inserted) {
          await tx`
            INSERT INTO harness_session_artifact_versions
              (artifact_id, version, content, content_bytes, sha256, summary)
            VALUES (${inserted.id}, 1, ${input.content}, ${bytes}, ${sha256}, ${input.summary})`;
          const [latest] = await tx<VersionRow[]>`
            SELECT version, content_bytes, sha256, summary, created_at
            FROM harness_session_artifact_versions WHERE artifact_id = ${inserted.id} AND version = 1`;
          const summary: ArtifactSummary = {
            id: inserted.id,
            session_id: inserted.session_id,
            slug: inserted.slug,
            title: inserted.title,
            kind: inserted.kind,
            language: inserted.language,
            description: inserted.description,
            current_version: 1,
            version_count: 1,
            content_bytes: latest!.content_bytes,
            sha256: latest!.sha256,
            summary: latest!.summary,
            created_at: iso(inserted.created_at),
            updated_at: iso(inserted.updated_at),
          };
          return { ...summary, version: 1, created: true };
        }
        // Another transaction created the same slug concurrently; lock and apply the update path.
        [existing] = await tx<ArtifactRow[]>`
          SELECT id, session_id, slug, title, kind, language, description, current_version, created_at, updated_at
          FROM harness_session_artifacts
          WHERE session_id = ${sessionId} AND owner_id = ${owner} AND slug = ${input.slug}
          FOR UPDATE`;
        if (!existing) throw new SessionError(409, "Já existe um artefato com este slug nesta sessão.");
      }

      const [latest] = await tx<VersionRow[]>`
        SELECT version, content_bytes, sha256, summary, created_at
        FROM harness_session_artifact_versions
        WHERE artifact_id = ${existing.id} AND version = ${existing.current_version}`;
      const unchanged = latest
        && latest.sha256 === sha256
        && existing.kind === input.kind
        && existing.title === input.title
        && existing.language === input.language
        && existing.description === input.description
        && latest.summary === input.summary;
      if (unchanged) {
        return {
          id: existing.id,
          session_id: existing.session_id,
          slug: existing.slug,
          title: existing.title,
          kind: existing.kind,
          language: existing.language,
          description: existing.description,
          current_version: existing.current_version,
          version_count: existing.current_version,
          content_bytes: latest.content_bytes,
          sha256: latest.sha256,
          summary: latest.summary,
          created_at: iso(existing.created_at),
          updated_at: iso(existing.updated_at),
          version: existing.current_version,
          created: false,
        };
      }

      const next = existing.current_version + 1;
      await tx`
        INSERT INTO harness_session_artifact_versions
          (artifact_id, version, content, content_bytes, sha256, summary)
        VALUES (${existing.id}, ${next}, ${input.content}, ${bytes}, ${sha256}, ${input.summary})`;
      const [updated] = await tx<ArtifactRow[]>`
        UPDATE harness_session_artifacts
        SET title = ${input.title}, kind = ${input.kind}, language = ${input.language},
          description = ${input.description}, current_version = ${next}, updated_at = now()
        WHERE id = ${existing.id} AND session_id = ${sessionId} AND owner_id = ${owner}
        RETURNING id, session_id, slug, title, kind, language, description, current_version, created_at, updated_at`;
      return {
        id: updated!.id,
        session_id: updated!.session_id,
        slug: updated!.slug,
        title: updated!.title,
        kind: updated!.kind,
        language: updated!.language,
        description: updated!.description,
        current_version: next,
        version_count: next,
        content_bytes: bytes,
        sha256,
        summary: input.summary,
        created_at: iso(updated!.created_at),
        updated_at: iso(updated!.updated_at),
        version: next,
        created: true,
      };
    });
  }
}
