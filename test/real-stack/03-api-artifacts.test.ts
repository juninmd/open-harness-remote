import { describe, expect, test } from "bun:test";
import { api, callbackTokenFor, state } from "./helpers";

const describeReal = process.env.HARNESS_REAL_STACK_STATE ? describe : describe.skip;

const v1Content = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>body{font-family:system-ui;background:#f5f4ed;color:#1f1e1b;padding:24px}</style></head><body><h1>Painel de login v1</h1><p>Versão inicial 81%.</p><script>document.documentElement.dataset.ran="1";</script></body></html>`;
const v2Content = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>body{font-family:system-ui;background:#f5f4ed;color:#1f1e1b;padding:22px}h1{font-size:26px}</style></head><body><h1>Painel de login v2</h1><p>Sucesso 93% e latência 128 ms.</p><button id="toggle" type="button">Ver detalhes</button><div id="details" hidden>Detalhes expandidos</div><script>document.getElementById("toggle").onclick=function(){var d=document.getElementById("details");d.hidden=!d.hidden;this.textContent=d.hidden?"Ver detalhes":"Ocultar detalhes";};</script></body></html>`;

function internal(sessionId: string, body: unknown, token: string | null) {
  return fetch(`${state().baseUrl}/internal/sessions/${sessionId}/artifacts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describeReal("real-stack API: artifacts, HMAC boundary and render CSP", () => {
  test("internal endpoint rejects missing/invalid HMAC, wrong session token, invalid slug and GET", async () => {
    const { aliceRunning } = state().ids;
    const base = state().baseUrl;
    const token = callbackTokenFor(aliceRunning);
    const noSig = await fetch(`${base}/internal/sessions/${aliceRunning}/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "x", kind: "html", content: "<p>x</p>" }),
    });
    expect(noSig.status).toBe(401);
    const badSig = await fetch(`${base}/internal/sessions/${aliceRunning}/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer not-a-valid-signature" },
      body: JSON.stringify({ slug: "x", kind: "html", content: "<p>x</p>" }),
    });
    expect(badSig.status).toBe(401);
    const getMethod = await fetch(`${base}/internal/sessions/${aliceRunning}/artifacts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(getMethod.status).toBe(405);
    const invalidSlug = await internal(aliceRunning, { slug: "BAD SLUG", kind: "html", content: "<h1>x</h1>" }, token);
    expect(invalidSlug.status).toBe(400);
  });

  test("publishes immutable v1 then v2 for the same slug", async () => {
    const token = callbackTokenFor(state().ids.aliceRunning);
    const first = await internal(state().ids.aliceRunning, {
      slug: "dashboard-login", title: "Painel de login", kind: "html", content: v1Content,
      description: "Dashboard interativo", summary: "Primeira versão",
    }, token);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ version: 1, created: true });
    const second = await internal(state().ids.aliceRunning, {
      slug: "dashboard-login", title: "Painel de login", kind: "html", content: v2Content,
      description: "Dashboard interativo v2", summary: "Adiciona detalhes expansíveis",
    }, token);
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ version: 2, created: true });
  });

  test("rejects oversized payloads and invalid JSON artifacts", async () => {
    const token = callbackTokenFor(state().ids.aliceRunning);
    const tooLarge = await internal(state().ids.aliceRunning, {
      slug: "big", kind: "code", content: "x".repeat(512 * 1024 + 10),
    }, token);
    expect([400, 413]).toContain(tooLarge.status);
    const badJson = await internal(state().ids.aliceRunning, {
      slug: "broken-json", kind: "json", content: "{not-json",
    }, token);
    expect(badJson.status).toBe(400);
  });

  test("owner lists versions and reads immutable v1 and default v2 detail", async () => {
    const { aliceRunning } = state().ids;
    const list = await api(`/api/sessions/${aliceRunning}/artifacts`, { owner: "alice" });
    expect(list.status).toBe(200);
    const item = (list.json.artifacts as Array<Record<string, unknown>>).find(artifact => artifact.slug === "dashboard-login");
    expect(item).toMatchObject({ slug: "dashboard-login", current_version: 2, version_count: 2 });
    const detail1 = await api(`/api/sessions/${aliceRunning}/artifacts/dashboard-login?version=1`, { owner: "alice" });
    expect(detail1.status).toBe(200);
    expect(detail1.json).toMatchObject({ version: 1 });
    expect(detail1.json.content).toContain("Painel de login v1");
    expect(detail1.json.versions).toHaveLength(2);
    const detail2 = await api(`/api/sessions/${aliceRunning}/artifacts/dashboard-login`, { owner: "alice" });
    expect(detail2.status).toBe(200);
    expect(detail2.json).toMatchObject({ version: 2 });
    expect(detail2.json.content).toContain("Painel de login v2");
  });

  test("render endpoint serves strict CSP and nosniff", async () => {
    const response = await api(`/api/sessions/${state().ids.aliceRunning}/artifacts/dashboard-login/versions/2/render`, { owner: "alice" });
    expect(response.status).toBe(200);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
  });

  test("tenant isolation and boundaries: bob gets 404, unknown version refused, archived list readable", async () => {
    const { aliceRunning, aliceArchived } = state().ids;
    expect((await api(`/api/sessions/${aliceRunning}/artifacts`, { owner: "bob" })).status).toBe(404);
    expect((await api(`/api/sessions/${aliceRunning}/artifacts/dashboard-login?version=2`, { owner: "bob" })).status).toBe(404);
    const badVersion = await api(`/api/sessions/${aliceRunning}/artifacts/dashboard-login?version=99`, { owner: "alice" });
    expect([400, 404]).toContain(badVersion.status);
    expect((await api(`/api/sessions/${aliceArchived}/artifacts`, { owner: "alice" })).status).toBe(200);
  });

  test("publishes markdown, mermaid and chart showcase artifacts", async () => {
    const token = callbackTokenFor(state().ids.aliceRunning);
    const extra = [
      { slug: "spec-login", title: "Especificação de login", kind: "markdown", content: "# Especificação de login\n\n- Cookie renovado\n- Cache invalidado\n\n| Campo | Estado |\n| --- | --- |\n| Testes | Passaram |", summary: "Spec revisada" },
      { slug: "arquitetura-auth", title: "Arquitetura de autenticação", kind: "mermaid", content: "flowchart TD\n  Browser[Browser] --> Edge[Edge TLS]\n  Edge --> API[API de sessão]\n  API --> DB[(PostgreSQL)]", summary: "Fluxograma" },
      { slug: "latencia-ci", title: "Latência de CI (7 dias)", kind: "chart", content: JSON.stringify({ type: "bar", labels: ["Seg", "Ter", "Qua"], values: [42, 38, 51] }), summary: "Barras" },
    ];
    for (const artifact of extra) {
      const response = await internal(state().ids.aliceRunning, artifact, token);
      expect(response.status, artifact.slug).toBe(201);
    }
  });
});
