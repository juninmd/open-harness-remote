import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  ARTIFACT_KINDS,
  ARTIFACT_MAX_BYTES,
  ARTIFACT_SANDBOX,
  ArtifactStore,
  artifactContentSecurityPolicy,
  artifactContentType,
  artifactExtension,
  artifactRenderPath,
  artifactSha256,
  buildArtifactSrcdoc,
  handleInternalArtifact,
  isValidArtifactSlug,
  parseArtifactInput,
  parseArtifactVersion,
} from "../src/server/artifacts";
import { callbackToken } from "../src/server/internal-callback";

const valid = {
  slug: "pricing-table",
  title: "Tabela de preços",
  kind: "html",
  content: "<h1>Planos</h1>",
  language: "html",
  description: "Comparativo",
  summary: "Primeira versão",
};

const uuid = "11111111-2222-4333-8444-555555555555";

describe("artifact validation", () => {
  test("accepts every allowlisted kind and applies defaults", () => {
    for (const kind of ARTIFACT_KINDS) {
      const content = kind === "json" || kind === "chart" ? '{"value": 1}' : "<p>ok</p>";
      const parsed = parseArtifactInput({ slug: "demo", kind, content });
      expect(parsed).toEqual({ slug: "demo", title: "demo", kind, content, language: "", description: "", summary: "" });
    }
  });

  test("validates slug, kind, title, language and JSON payloads", () => {
    expect(isValidArtifactSlug("pricing-table")).toBe(true);
    expect(isValidArtifactSlug("Pricing")).toBe(false);
    expect(isValidArtifactSlug("-bad")).toBe(false);
    expect(isValidArtifactSlug("a".repeat(65))).toBe(false);
    expect(() => parseArtifactInput({ ...valid, slug: "../escape" })).toThrow(/Slug/);
    expect(() => parseArtifactInput({ ...valid, kind: "javascript" })).toThrow(/Tipo/);
    expect(() => parseArtifactInput({ ...valid, title: "x".repeat(121) })).toThrow(/121|120/);
    expect(() => parseArtifactInput({ ...valid, language: "bad language!" })).toThrow(/Linguagem/);
    expect(() => parseArtifactInput({ ...valid, content: 12 })).toThrow(/conteúdo/);
    expect(() => parseArtifactInput({ ...valid, content: "a\u0000b" })).toThrow(/inválidos/);
    expect(() => parseArtifactInput({ ...valid, kind: "json", content: "{nope" })).toThrow(/JSON/);
    expect(() => parseArtifactInput({ ...valid, kind: "chart", content: "[1,2" })).toThrow(/JSON/);
    expect(parseArtifactInput({ ...valid, kind: "chart", content: "[1,2,3]" }).kind).toBe("chart");
  });

  test("caps content at 512 KiB UTF-8 bytes", () => {
    expect(ARTIFACT_MAX_BYTES).toBe(512 * 1024);
    expect(parseArtifactInput({ ...valid, content: "a".repeat(ARTIFACT_MAX_BYTES) }).content.length).toBe(ARTIFACT_MAX_BYTES);
    expect(() => parseArtifactInput({ ...valid, content: "a".repeat(ARTIFACT_MAX_BYTES + 1) })).toThrow(/512 KiB/);
    // Multi-byte characters count by UTF-8 bytes, not code units.
    expect(() => parseArtifactInput({ ...valid, content: "é".repeat(ARTIFACT_MAX_BYTES / 2 + 1) })).toThrow(/512 KiB/);
  });

  test("parses versions as positive integers only", () => {
    expect(parseArtifactVersion("2")).toBe(2);
    expect(parseArtifactVersion(3)).toBe(3);
    expect(parseArtifactVersion(undefined, 4)).toBe(4);
    for (const bad of ["0", "-1", "1.5", "abc", "", 0, undefined]) {
      expect(() => parseArtifactVersion(bad)).toThrow(/versão|Versão/i);
    }
  });

  test("scopes helpers to kind and hashes with SHA-256", () => {
    const digest = createHash("sha256").update(valid.content).digest("hex");
    expect(artifactSha256(valid.content)).toBe(digest);
    expect(artifactContentType("svg")).toContain("image/svg+xml");
    expect(artifactContentType("html")).toContain("text/html");
    expect(artifactContentType("chart")).toContain("application/json");
    expect(artifactExtension("html")).toBe("html");
    expect(artifactExtension("svg")).toBe("svg");
    expect(artifactExtension("markdown")).toBe("md");
    expect(artifactExtension("mermaid")).toBe("mmd");
    expect(artifactExtension("react")).toBe("tsx");
    expect(artifactExtension("json")).toBe("json");
    expect(artifactExtension("code", "python")).toBe("py");
    expect(artifactExtension("code")).toBe("txt");
    expect(artifactRenderPath("session-1", "pricing-table", 2)).toBe("/api/sessions/session-1/artifacts/pricing-table/versions/2/render");
  });
});

describe("artifact sandbox policy and srcdoc", () => {
  test("strict CSP and sandbox never allow same-origin or network access", () => {
    expect(ARTIFACT_SANDBOX).toBe("allow-scripts");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-same-origin");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-top-navigation");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-forms");
    expect(ARTIFACT_SANDBOX).not.toContain("allow-popups");
    const policy = artifactContentSecurityPolicy("html");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline'");
    expect(policy).toContain("style-src 'unsafe-inline'");
    expect(policy).toContain("img-src data: blob:");
    expect(policy).toContain("font-src data:");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toMatch(/https?:/);
  });

  test("srcdoc starts with the strict meta CSP and escapes untrusted fields", () => {
    const title = 'x"><script>alert(1)</script>';
    const doc = buildArtifactSrcdoc("markdown", "# Olá\n\n<script>alert('x')</script>\n\n`code`", title);
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">`);
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<body"));
    expect(doc).not.toContain('x"><script>');
    expect(doc).not.toContain("<script>alert('x')</script>");
    expect(doc).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(doc).toContain("<h1>Olá</h1>");
    expect(doc).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|unsafe-eval/);
    expect(doc).not.toContain("https://");
    expect(doc).not.toContain("http://");
  });

  test("JSON and chart payloads escape script breakout and render visuals", () => {
    const json = JSON.stringify({ html: "</script><script>alert(1)</script>" });
    const jsonDoc = buildArtifactSrcdoc("json", json, "Dados");
    expect(jsonDoc).toContain("&lt;/script&gt;");
    expect(jsonDoc).not.toContain("</script><script>");
    const chartDoc = buildArtifactSrcdoc("chart", JSON.stringify({ type: "bar", labels: ["A", "</text>"], values: [2, 5] }), "Gráfico");
    expect(chartDoc).toContain("<svg");
    expect(chartDoc).toContain("&lt;/text&gt;");
    const pieDoc = buildArtifactSrcdoc("chart", JSON.stringify({ type: "pie", labels: ["A", "B"], values: [1, 2] }), "Pizza");
    expect(pieDoc).toContain("<path");
  });

  test("Mermaid flowcharts render locally without external URLs", () => {
    const doc = buildArtifactSrcdoc("mermaid", "flowchart TD\n A[Login] --> B[API]\n B --> C[(Banco)]", "Fluxo");
    expect(doc).toContain("<svg");
    expect(doc).toContain("Login");
    expect(doc).toContain("Banco");
    expect(doc).not.toMatch(/<script[^>]+src=/);
    expect(doc).not.toContain("https://");
  });

  test("HTML and SVG artifacts stay inside the sandboxed document", () => {
    const html = buildArtifactSrcdoc("html", "<!doctype html><h1>Painel</h1>", "Painel");
    expect(html).toContain("<h1>Painel</h1>");
    expect(html).toContain("Content-Security-Policy");
    const svg = buildArtifactSrcdoc("svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>', "Logo");
    expect(svg).toContain("<svg");
    expect(svg).toContain('class="kind-svg"');
  });
});

describe("internal artifact handler", () => {
  const secret = "artifact-test-secret-at-least-32-bytes";
  const published: Array<{ sessionId: string; owner: string; input: ReturnType<typeof parseArtifactInput> }> = [];
  const artifacts = {
    async publish(sessionId: string, owner: string, raw: unknown) {
      const input = parseArtifactInput(raw);
      const result = {
        id: "id", session_id: sessionId, slug: input.slug, title: input.title, kind: input.kind,
        language: input.language, description: input.description, current_version: 1, version_count: 1,
        content_bytes: Buffer.byteLength(input.content), sha256: artifactSha256(input.content),
        summary: input.summary, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        version: 1, created: true,
      };
      published.push({ sessionId, owner, input });
      return result;
    },
  } as unknown as Pick<ArtifactStore, "publish">;
  const request = (body: unknown, token: string | null = callbackToken(secret, uuid), method = "POST") =>
    new Request(`http://manager.test/internal/sessions/${uuid}/artifacts`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });

  test("requires the session HMAC, a running session and valid content", async () => {
    const run = { id: uuid, owner_id: "github:1", state: "running" };
    expect((await handleInternalArtifact(request(valid, null), secret, async () => run, artifacts)).status).toBe(401);
    expect((await handleInternalArtifact(request(valid, "wrong"), secret, async () => run, artifacts)).status).toBe(401);
    for (const header of ["", "Bearer", "Bearer ", "Basic abc", `bearer ${callbackToken(secret, uuid)}`]) {
      const raw = new Request(`http://manager.test/internal/sessions/${uuid}/artifacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: header },
        body: JSON.stringify(valid),
      });
      expect((await handleInternalArtifact(raw, secret, async () => run, artifacts)).status).toBe(401);
    }
    expect((await handleInternalArtifact(request(valid, callbackToken("another-secret-with-32-bytes-xx", uuid)), secret, async () => run, artifacts)).status).toBe(401);
    expect((await handleInternalArtifact(request(valid), "short", async () => run, artifacts)).status).toBe(404);
    expect((await handleInternalArtifact(request({}, callbackToken(secret, uuid), "GET"), secret, async () => run, artifacts)).status).toBe(405);
    expect((await handleInternalArtifact(request("{not json"), secret, async () => run, artifacts)).status).toBe(400);
    expect((await handleInternalArtifact(request(valid), secret, async () => null, artifacts)).status).toBe(404);
    expect((await handleInternalArtifact(request(valid), secret, async () => ({ ...run, state: "archived" }), artifacts)).status).toBe(409);
  });

  test("publishes with the owner taken from the session row", async () => {
    const response = await handleInternalArtifact(request(valid), secret, async () => ({ id: uuid, owner_id: "github:owner", state: "running" }), artifacts);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ slug: "pricing-table", version: 1, kind: "html", title: "Tabela de preços", created: true });
    expect(published.at(-1)).toMatchObject({ sessionId: uuid, owner: "github:owner", input: { slug: "pricing-table" } });
  });
});
