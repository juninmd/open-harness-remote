import type { ArtifactKind, ArtifactSummary } from "../../../shared/artifacts";
import { Icon, type IconName } from "../../app/Icon";
import { plural } from "../../app/format";
import { InspectorSection } from "./InspectorSection";

const KIND_ICON: Record<ArtifactKind, IconName> = {
  html: "globe", svg: "sparkles", markdown: "list", mermaid: "git-branch",
  react: "code", code: "code", json: "code", chart: "activity",
};

type Props = {
  artifacts: ArtifactSummary[];
  pullRequest: { url: string; number: number | null } | null;
  diffCount: number | null;
  onOpenArtifact: (slug: string) => void;
  onOpenDiff?: () => void;
};

/** What the session has produced so far: artifacts, the pull request and the changed files. */
export function InspectorLibrary({ artifacts, pullRequest, diffCount, onOpenArtifact, onOpenDiff }: Props) {
  const deliveries = Boolean(pullRequest) || Boolean(onOpenDiff);
  if (!artifacts.length && !deliveries) return <p className="inspector-empty">Nada entregue ainda.</p>;
  return (
    <>
      {artifacts.length > 0 && (
        <InspectorSection title="Artefatos" count={artifacts.length}>
          <ul className="inspector-cards">
            {artifacts.map(artifact => (
              <li key={artifact.slug}>
                <button type="button" onClick={() => onOpenArtifact(artifact.slug)}>
                  <span className="inspector-card-tile"><Icon name={KIND_ICON[artifact.kind] ?? "code"} /></span>
                  <strong>{artifact.title}</strong>
                  <small>{new Date(artifact.updated_at).toLocaleDateString("pt-BR", { day: "numeric", month: "short" })}</small>
                </button>
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
      {deliveries && (
        <InspectorSection title="Entregas">
          <ul className="inspector-rows">
            {pullRequest && (
              <li>
                <a href={pullRequest.url} target="_blank" rel="noreferrer">
                  <Icon name="git-pull-request" /><span>Pull request{pullRequest.number ? ` #${pullRequest.number}` : ""}</span><Icon name="external-link" />
                </a>
              </li>
            )}
            {onOpenDiff && (
              <li>
                <button type="button" onClick={onOpenDiff}>
                  <Icon name="code" /><span>Alterações{diffCount === null ? "" : ` · ${plural(diffCount, "arquivo", "arquivos")}`}</span><Icon name="chevron-left" className="icon inspector-forward" />
                </button>
              </li>
            )}
          </ul>
        </InspectorSection>
      )}
    </>
  );
}
