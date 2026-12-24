import { useMemo } from "react";
import { ARTIFACT_SANDBOX, artifactRenderPath, type ArtifactKind } from "../../../../shared/artifacts";
import { buildArtifactSrcdoc } from "../../../../shared/artifact-srcdoc";

/** The only way artifact HTML/SVG/JS reaches the DOM: an opaque-origin iframe with strict CSP. */
export function ArtifactSandboxFrame({
  kind,
  content,
  title,
  sessionId,
  slug,
  version,
  id = "artifact-frame",
  className = "",
}: {
  kind: ArtifactKind;
  content: string;
  title: string;
  sessionId?: string;
  slug?: string;
  version?: number;
  id?: string;
  className?: string;
}) {
  const src = sessionId && slug && version !== undefined ? artifactRenderPath(sessionId, slug, version) : undefined;
  const srcDoc = useMemo(() => src ? undefined : buildArtifactSrcdoc(kind, content, title), [src, kind, content, title]);
  return (
    <iframe
      key={src ?? `${kind}:${title}:${content.length}`}
      id={id}
      className={`artifact-frame${className ? ` ${className}` : ""}`}
      title={`Artefato: ${title}`}
      sandbox={ARTIFACT_SANDBOX}
      src={src}
      srcDoc={srcDoc}
      referrerPolicy="no-referrer"
      loading="lazy"
      data-artifact-kind={kind}
    />
  );
}
