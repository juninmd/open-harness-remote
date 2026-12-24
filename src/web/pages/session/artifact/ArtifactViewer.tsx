import { Badge, CodeBlock } from "@juninmd/sonido";
import type { BadgeTone } from "@juninmd/sonido";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../../../app/Icon";
import { artifactContentType, type ArtifactKind, type ArtifactSummary, type ArtifactVersionDetail } from "../../../../shared/artifacts";
import { ArtifactFullscreen } from "./ArtifactFullscreen";
import { ArtifactSandboxFrame } from "./ArtifactSandboxFrame";
import {
  artifactDownloadName,
  artifactKindIcon,
  artifactKindLabel,
  formatArtifactBytes,
  formatArtifactDate,
  type ArtifactCardModel,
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

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function ArtifactVersionMeta({
  summary,
  bytes,
  createdAt,
}: {
  summary?: string;
  bytes?: number;
  createdAt?: string;
}) {
  const parts = [summary, formatArtifactBytes(bytes), formatArtifactDate(createdAt)].filter(Boolean);
  if (!parts.length) return null;
  return <p className="artifact-version-meta">{parts.join(" · ")}</p>;
}

export type ArtifactDetail = ArtifactVersionDetail & {
  versions?: { version: number; summary?: string; content_bytes?: number; created_at?: string }[];
  current_version?: number;
  version_count?: number;
};

export function ArtifactViewer({
  sessionId,
  artifact,
  detail,
  onVersionChange,
}: {
  sessionId: string;
  artifact: ArtifactSummary | ArtifactCardModel;
  detail: ArtifactDetail;
  onVersionChange: (version: number) => void;
}) {
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const currentVersion = detail.version;
  const versions = useMemo<Array<{ version: number; summary?: string; content_bytes?: number; created_at?: string }>>(() => {
    const listed = detail.versions ?? [];
    if (listed.length) return listed;
    const count = Math.max(1, ("current_version" in artifact ? artifact.current_version : undefined) ?? currentVersion);
    return Array.from({ length: count }, (_, index) => ({ version: index + 1 }));
  }, [artifact, currentVersion, detail.versions]);
  const language = "language" in artifact ? artifact.language || "" : "";
  const description = "description" in artifact ? artifact.description || "" : "";
  const currentMeta = versions.find(item => item.version === currentVersion);
  const codeLanguage = language || (artifact.kind === "json" || artifact.kind === "chart" ? "json" : artifact.kind === "markdown" ? "markdown" : artifact.kind === "html" ? "html" : artifact.kind === "svg" ? "xml" : artifact.kind === "react" ? "tsx" : artifact.kind === "code" ? "ts" : artifact.kind === "mermaid" ? "mermaid" : "");
  const filename = artifactDownloadName(artifact.slug, currentVersion, artifact.kind, language);

  useEffect(() => {
    setTab("preview");
    setFullscreen(false);
    setCopied(false);
    setCopyFailed(false);
  }, [artifact.slug]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setFullscreen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  async function copy() {
    clearTimeout(timer.current);
    const ok = await copyText(detail.content);
    setCopied(ok);
    setCopyFailed(!ok);
    if (ok) timer.current = setTimeout(() => setCopied(false), 1600);
  }

  function download() {
    const blob = new Blob([detail.content], { type: artifactContentType(artifact.kind) });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const label = artifactKindLabel(artifact.kind);
  const chrome = (
    <>
      <header className="artifact-viewer-head">
        <div className="artifact-viewer-heading">
          <span className={`artifact-kind-icon kind-${artifact.kind}`} aria-hidden="true">
            <Icon name={artifactKindIcon(artifact.kind)} />
          </span>
          <div className="artifact-viewer-titles">
            <h2 id="artifact-title" className="artifact-viewer-title">{artifact.title || artifact.slug}</h2>
            <div className="artifact-viewer-meta">
              <Badge tone={TONES[artifact.kind]} appearance="soft" className="artifact-kind-badge">{label}</Badge>
              <span className="artifact-slug">{artifact.slug}</span>
              <span className="artifact-size">{formatArtifactBytes(detail.content_bytes)}</span>
            </div>
          </div>
        </div>
        <div className="artifact-viewer-actions" role="toolbar" aria-label="Ações do artefato">
          <button
            id="artifact-copy"
            type="button"
            className={`button ghost small artifact-action${copied ? " is-active" : ""}`}
            aria-label={copied ? "Código do artefato copiado" : "Copiar conteúdo do artefato"}
            title={copyFailed ? "Não foi possível copiar" : "Copiar conteúdo"}
            onClick={() => void copy()}
          >
            <Icon name={copied ? "check" : "copy"} />
            <span>{copied ? "Copiado" : "Copiar"}</span>
          </button>
          <button
            id="artifact-download"
            type="button"
            className="button ghost small artifact-action"
            aria-label={`Baixar artefato como ${filename}`}
            title={`Baixar ${filename}`}
            onClick={download}
          >
            <Icon name="download" />
            <span>Baixar</span>
          </button>
          <button
            id="artifact-fullscreen"
            type="button"
            className={`button ghost small artifact-action${fullscreen ? " is-active" : ""}`}
            aria-label={fullscreen ? "Sair da tela cheia" : "Abrir artefato em tela cheia"}
            aria-pressed={fullscreen}
            title="Tela cheia"
            onClick={() => setFullscreen(open => !open)}
          >
            <Icon name="columns" />
            <span>Tela cheia</span>
          </button>
        </div>
      </header>

      {description && <p className="artifact-description">{description}</p>}
      <ArtifactVersionMeta summary={currentMeta?.summary} bytes={currentMeta?.content_bytes} createdAt={currentMeta?.created_at} />

      <div className="artifact-viewer-bar">
        <div className="artifact-viewer-tabs" role="tablist" aria-label="Modo de visualização do artefato">
          <button
            id="artifact-tab-preview"
            type="button"
            role="tab"
            aria-selected={tab === "preview"}
            aria-controls="artifact-panel-preview"
            aria-label="Prévia (Preview)"
            tabIndex={tab === "preview" ? 0 : -1}
            className={`artifact-view-tab${tab === "preview" ? " is-active" : ""}`}
            onClick={() => setTab("preview")}
          >
            <Icon name="globe" /><span>Prévia</span>
          </button>
          <button
            id="artifact-tab-code"
            type="button"
            role="tab"
            aria-selected={tab === "code"}
            aria-controls="artifact-panel-code"
            aria-label="Código (Code)"
            tabIndex={tab === "code" ? 0 : -1}
            className={`artifact-view-tab${tab === "code" ? " is-active" : ""}`}
            onClick={() => setTab("code")}
          >
            <Icon name="code" /><span>Código</span>
          </button>
        </div>
        <div className="artifact-version-pills" role="group" aria-label="Versões do artefato">
          <span className="artifact-version-label">Versão</span>
          {versions.map(item => (
            <button
              key={item.version}
              type="button"
              data-artifact-version={item.version}
              className={`artifact-version-pill${item.version === currentVersion ? " is-active" : ""}`}
              aria-pressed={item.version === currentVersion}
              aria-label={`Selecionar v${item.version}`}
              title={[`v${item.version}`, item.summary, formatArtifactDate(item.created_at)].filter(Boolean).join(" · ")}
              onClick={() => onVersionChange(item.version)}
            >
              v{item.version}
            </button>
          ))}
        </div>
      </div>

      <div className="artifact-panel-wrap">
        <div
          id="artifact-panel-preview"
          className="artifact-panel artifact-preview-panel"
          role="tabpanel"
          aria-labelledby="artifact-tab-preview"
          hidden={tab !== "preview"}
        >
          <ArtifactSandboxFrame
            kind={artifact.kind}
            content={detail.content}
            title={artifact.title || artifact.slug}
            sessionId={sessionId}
            slug={artifact.slug}
            version={currentVersion}
          />
        </div>
        <div
          id="artifact-panel-code"
          className="artifact-panel artifact-code-panel"
          role="tabpanel"
          aria-labelledby="artifact-tab-code"
          hidden={tab !== "code"}
        >
          <CodeBlock
            id="artifact-code"
            className="artifact-code"
            code={detail.content}
            language={codeLanguage}
            filename={filename}
            copyable={false}
            wrap
          />
        </div>
      </div>

      {fullscreen && (
        <ArtifactFullscreen
          sessionId={sessionId}
          artifact={{
            slug: artifact.slug,
            title: artifact.title || artifact.slug,
            kind: artifact.kind,
            version: currentVersion,
          }}
          detail={detail}
          tab={tab}
          currentVersion={currentVersion}
          codeLanguage={codeLanguage}
          filename={filename}
          onClose={() => setFullscreen(false)}
        />
      )}
    </>
  );

  return (
    <article id="artifact-viewer" className="artifact-viewer" data-artifact-slug={artifact.slug} data-artifact-kind={artifact.kind}>
      {chrome}
    </article>
  );
}
