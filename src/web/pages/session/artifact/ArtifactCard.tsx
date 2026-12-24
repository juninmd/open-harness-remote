import { Badge } from "@juninmd/sonido";
import type { BadgeTone } from "@juninmd/sonido";
import { Icon } from "../../../app/Icon";
import {
  artifactKindIcon,
  artifactKindLabel,
  type ArtifactCardModel,
  type ArtifactKind,
} from "./artifactKinds";

const TONES: Record<ArtifactKind, BadgeTone> = {
  html: "accent",
  svg: "violet",
  markdown: "neutral",
  mermaid: "info",
  react: "aqua",
  code: "gold",
  json: "gold",
  chart: "success",
};

export function ArtifactCard({
  artifact,
  active = false,
  compact = false,
  onOpen,
}: {
  artifact: ArtifactCardModel;
  active?: boolean;
  compact?: boolean;
  onOpen?: (slug: string) => void;
}) {
  const label = artifactKindLabel(artifact.kind);
  return (
    <article
      className={`artifact-card${active ? " is-active" : ""}${compact ? " is-compact" : ""}`}
      data-artifact-slug={artifact.slug}
      data-artifact-kind={artifact.kind}
    >
      <button
        type="button"
        className="artifact-card-button"
        aria-label={`Abrir artefato ${artifact.title} (${label}, versão ${artifact.version})`}
        aria-pressed={active || undefined}
        onClick={() => onOpen?.(artifact.slug)}
      >
        <span className={`artifact-kind-icon kind-${artifact.kind}`} aria-hidden="true">
          <Icon name={artifactKindIcon(artifact.kind)} />
        </span>
        <span className="artifact-card-copy">
          <span className="artifact-card-topline">
            <Badge tone={TONES[artifact.kind]} appearance="soft" className="artifact-kind-badge">{label}</Badge>
            <span className="artifact-version-badge">v{artifact.version}</span>
          </span>
          <span className="artifact-card-title">{artifact.title || artifact.slug}</span>
          {artifact.description && <span className="artifact-card-description">{artifact.description}</span>}
        </span>
        <span className="artifact-card-side" aria-hidden="true">
          {artifact.versionCount && artifact.versionCount > 1 && <span className="artifact-card-count">{artifact.versionCount} versões</span>}
          <Icon name="chevron-left" className="artifact-card-arrow" />
        </span>
      </button>
    </article>
  );
}
