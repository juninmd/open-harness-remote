import { Button, CodeBlock } from "@juninmd/sonido";
import { ArtifactSandboxFrame } from "./ArtifactSandboxFrame";
import { artifactKindLabel, type ArtifactCardModel } from "./artifactKinds";
import type { ArtifactDetail } from "./ArtifactViewer";

export function ArtifactFullscreen({
  sessionId,
  artifact,
  detail,
  tab,
  currentVersion,
  codeLanguage,
  filename,
  onClose,
}: {
  sessionId: string;
  artifact: ArtifactCardModel;
  detail: ArtifactDetail;
  tab: "preview" | "code";
  currentVersion: number;
  codeLanguage: string;
  filename: string;
  onClose: () => void;
}) {
  const title = artifact.title || artifact.slug;
  return (
    <div
      id="artifact-fullscreen-dialog"
      className="artifact-fullscreen"
      role="dialog"
      aria-modal="true"
      aria-labelledby="artifact-fullscreen-title"
    >
      <div className="artifact-fullscreen-head">
        <div>
          <h2 id="artifact-fullscreen-title">{title}</h2>
          <p>{artifactKindLabel(artifact.kind)} · v{currentVersion}</p>
        </div>
        <Button id="artifact-fullscreen-close" variant="ghost" size="sm" onClick={onClose}>
          Fechar
        </Button>
      </div>
      <div className="artifact-fullscreen-body">
        {tab === "preview" ? (
          <ArtifactSandboxFrame
            id="artifact-fullscreen-frame"
            kind={artifact.kind}
            content={detail.content}
            title={title}
            sessionId={sessionId}
            slug={artifact.slug}
            version={currentVersion}
          />
        ) : (
          <CodeBlock
            id="artifact-fullscreen-code"
            className="artifact-code"
            code={detail.content}
            language={codeLanguage}
            filename={filename}
            copyable={false}
            wrap
          />
        )}
      </div>
    </div>
  );
}
