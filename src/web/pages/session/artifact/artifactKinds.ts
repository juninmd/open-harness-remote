import {
  ARTIFACT_KIND_LABELS,
  artifactExtension,
  isArtifactKind,
  type ArtifactKind,
  type ArtifactSummary,
} from "../../../../shared/artifacts";
import type { IconName } from "../../../app/Icon";

export { ARTIFACT_KIND_LABELS, artifactExtension, isArtifactKind };
export type { ArtifactKind, ArtifactSummary };

export type ArtifactCardModel = {
  slug: string;
  title: string;
  kind: ArtifactKind;
  version: number;
  description?: string;
  language?: string;
  versionCount?: number;
};

export function artifactKindLabel(kind: ArtifactKind | string): string {
  return isArtifactKind(kind) ? ARTIFACT_KIND_LABELS[kind] : String(kind || "Artefato");
}

export function artifactKindIcon(kind: ArtifactKind): IconName {
  switch (kind) {
    case "svg": return "sparkles";
    case "markdown": return "list";
    case "mermaid": return "panel";
    case "react": return "code";
    case "code": return "code";
    case "json": return "key";
    case "chart": return "activity";
    default: return "globe";
  }
}

export function artifactCardFromSummary(summary: ArtifactSummary): ArtifactCardModel {
  return {
    slug: summary.slug,
    title: summary.title || summary.slug,
    kind: summary.kind,
    version: summary.current_version,
    description: summary.description,
    language: summary.language,
    versionCount: summary.version_count,
  };
}

export function artifactDownloadName(slug: string, version: number, kind: ArtifactKind, language = ""): string {
  return `${slug}-v${version}.${artifactExtension(kind, language)}`;
}

export function formatArtifactBytes(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function formatArtifactDate(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
