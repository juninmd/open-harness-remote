import { useMemo } from "react";
import { ARTIFACT_SANDBOX, type ArtifactKind } from "../../../../shared/artifacts";
import { buildArtifactSrcdoc } from "../../../../shared/artifact-srcdoc";

/** The only way artifact HTML/SVG/JS reaches the DOM: an opaque-origin iframe with strict CSP. */
export function ArtifactSandboxFrame({
  kind,
  content,
  title,
  id = "artifact-frame",
  className = "",
}: {
  kind: ArtifactKind;
  content: string;
  title: string;
  id?: string;
  className?: string;
}) {
  const srcDoc = useMemo(() => buildArtifactSrcdoc(kind, content, title), [kind, content, title]);
  return (
    <iframe
      id={id}
      className={`artifact-frame${className ? ` ${className}` : ""}`}
      title={`Artefato: ${title}`}
      sandbox={ARTIFACT_SANDBOX}
      srcDoc={srcDoc}
      referrerPolicy="no-referrer"
      loading="lazy"
      data-artifact-kind={kind}
    />
  );
}
