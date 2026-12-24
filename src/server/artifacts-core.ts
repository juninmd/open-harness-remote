import { createHash } from "node:crypto";
import {
  ARTIFACT_MAX_BYTES,
  ARTIFACT_MAX_DESCRIPTION,
  ARTIFACT_MAX_LANGUAGE,
  ARTIFACT_MAX_SUMMARY,
  ARTIFACT_MAX_TITLE,
  ARTIFACT_RESPONSE_CSP,
  isArtifactKind,
  isValidArtifactSlug,
  type ArtifactKind,
  type ArtifactSummary,
  type ArtifactVersionMeta,
} from "../shared/artifacts";
import { SessionError } from "./sessions";

const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,40}$/;
const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF])/;

export type ArtifactInput = {
  slug: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  language: string;
  description: string;
  summary: string;
};

export type ArtifactDetail = {
  artifact: ArtifactSummary;
  versions: ArtifactVersionMeta[];
  version: number;
  content: string;
  content_bytes: number;
  sha256: string;
  summary: string;
  created_at: string;
};

export type PublishedArtifact = ArtifactSummary & { version: number; created: boolean };

export function artifactSha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function artifactContentSecurityPolicy(_kind: ArtifactKind = "html"): string {
  return ARTIFACT_RESPONSE_CSP;
}

function optionalText(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new SessionError(400, `O campo ${field} do artefato precisa ser texto.`);
  if (value.includes("\u0000")) throw new SessionError(400, `O campo ${field} do artefato contém caracteres inválidos.`);
  if (LONE_SURROGATE.test(value)) throw new SessionError(400, `O campo ${field} do artefato contém texto inválido.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new SessionError(400, `O campo ${field} do artefato excede ${max} caracteres.`);
  return trimmed;
}

/** Validates an artifact payload before it ever reaches PostgreSQL. */
export function parseArtifactInput(value: unknown): ArtifactInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SessionError(400, "Informe os dados do artefato.");
  }
  const fields = value as Record<string, unknown>;
  if (!isValidArtifactSlug(fields.slug)) {
    throw new SessionError(400, "Slug do artefato inválido. Use letras minúsculas, números e hífen (até 64 caracteres).");
  }
  if (!isArtifactKind(fields.kind)) {
    throw new SessionError(400, "Tipo de artefato inválido.");
  }
  const kind = fields.kind;
  const content = fields.content;
  if (typeof content !== "string") throw new SessionError(400, "Informe o conteúdo do artefato.");
  if (content.includes("\u0000")) throw new SessionError(400, "O conteúdo do artefato contém caracteres inválidos.");
  if (LONE_SURROGATE.test(content)) throw new SessionError(400, "O conteúdo do artefato contém texto inválido.");
  if (Buffer.byteLength(content, "utf8") > ARTIFACT_MAX_BYTES) {
    throw new SessionError(413, `O artefato excede ${ARTIFACT_MAX_BYTES / 1024} KiB.`);
  }
  if (kind === "json" || kind === "chart") {
    try { JSON.parse(content); }
    catch { throw new SessionError(400, "O conteúdo JSON do artefato é inválido."); }
  }
  const titleRaw = optionalText(fields.title, "title", ARTIFACT_MAX_TITLE);
  const title = titleRaw || fields.slug;
  const language = optionalText(fields.language, "language", ARTIFACT_MAX_LANGUAGE);
  if (language && !LANGUAGE.test(language)) throw new SessionError(400, "Linguagem do artefato inválida.");
  const description = optionalText(fields.description, "description", ARTIFACT_MAX_DESCRIPTION);
  const summary = optionalText(fields.summary, "summary", ARTIFACT_MAX_SUMMARY);
  return { slug: fields.slug, title, kind, content, language, description, summary };
}

export function parseArtifactVersion(value: unknown, fallback?: number): number {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback;
    throw new SessionError(400, "Informe uma versão válida para o artefato.");
  }
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,9}$/.test(raw)) throw new SessionError(400, "Versão de artefato inválida.");
  const version = Number(raw);
  if (!Number.isSafeInteger(version) || version < 1) throw new SessionError(400, "Versão de artefato inválida.");
  return version;
}
