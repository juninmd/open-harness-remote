export const ARTIFACT_KINDS = ["html", "svg", "markdown", "mermaid", "react", "code", "json", "chart"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  html: "HTML",
  svg: "SVG",
  markdown: "Markdown",
  mermaid: "Diagrama",
  react: "React/JSX",
  code: "Código",
  json: "JSON",
  chart: "Gráfico",
};

export const ARTIFACT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const ARTIFACT_MAX_BYTES = 512 * 1024;
export const ARTIFACT_MAX_TITLE = 120;
export const ARTIFACT_MAX_DESCRIPTION = 1000;
export const ARTIFACT_MAX_SUMMARY = 500;
export const ARTIFACT_MAX_LANGUAGE = 40;
export const ARTIFACT_DIR = ".harness/artifacts";

/** Strict policy used both in response headers and inside every sandboxed srcdoc document. */
export const ARTIFACT_CSP_META = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export const ARTIFACT_RESPONSE_CSP = `${ARTIFACT_CSP_META}; frame-ancestors 'self'`;

export const ARTIFACT_SANDBOX = "allow-scripts";

export function artifactRenderPath(sessionId: string, slug: string, version: number): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(slug)}/versions/${version}/render`;
}

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isValidArtifactSlug(value: unknown): value is string {
  return typeof value === "string" && ARTIFACT_SLUG_PATTERN.test(value);
}

export function artifactContentType(kind: ArtifactKind): string {
  switch (kind) {
    case "html": return "text/html; charset=utf-8";
    case "svg": return "image/svg+xml; charset=utf-8";
    case "json": case "chart": return "application/json; charset=utf-8";
    case "markdown": return "text/markdown; charset=utf-8";
    case "react": return "text/plain; charset=utf-8";
    default: return "text/plain; charset=utf-8";
  }
}

export function artifactExtension(kind: ArtifactKind, language = ""): string {
  switch (kind) {
    case "html": return "html";
    case "svg": return "svg";
    case "markdown": return "md";
    case "mermaid": return "mmd";
    case "json": case "chart": return "json";
    case "react": return "tsx";
    default: {
      const normalized = language.trim().toLowerCase();
      const known: Record<string, string> = {
        ts: "ts", typescript: "ts", tsx: "tsx", js: "js", javascript: "js", jsx: "jsx",
        py: "py", python: "py", css: "css", html: "html", json: "json", sh: "sh", bash: "sh", yaml: "yaml", yml: "yml", go: "go", rs: "rs", rust: "rs",
      };
      return known[normalized] ?? "txt";
    }
  }
}

export type ArtifactSummary = {
  id: string;
  session_id: string;
  slug: string;
  title: string;
  kind: ArtifactKind;
  language: string;
  description: string;
  current_version: number;
  version_count: number;
  content_bytes: number;
  sha256: string;
  summary: string;
  created_at: string;
  updated_at: string;
};

export type ArtifactVersionMeta = {
  version: number;
  content_bytes: number;
  sha256: string;
  summary: string;
  created_at: string;
};

export type ArtifactVersionDetail = ArtifactVersionMeta & { content: string };
