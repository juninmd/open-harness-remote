import type { Page } from "@playwright/test";
import type { PendingQuestion } from "../src/shared/questions";
import type { AgentMemory } from "../src/server/memories";
import type { SecretRequestView } from "../src/server/secret-requests";
import type { RoutineRun } from "../src/server/routine-runs";
import type { Routine } from "../src/server/routines";
import { ROUTINE_TEMPLATES, type RoutineTemplate } from "../src/server/routine-templates";
import { ARTIFACT_RESPONSE_CSP } from "../src/shared/artifacts";
import { buildArtifactSrcdoc } from "../src/shared/artifact-srcdoc";
import { buildInbox } from "../src/server/inbox";
import { defaultLaneLabels } from "../src/shared/lanes";
import type { DelegationStatus } from "../src/shared/delegation";

export type MockSession = {
  id: string;
  title: string;
  state: "starting" | "running" | "stopping" | "stopped" | "archiving" | "archived";
  pod_uid: string | null;
  last_error: string | null;
  repository_url?: string | null;
  default_branch?: string | null;
  work_branch?: string | null;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
  last_activity_at?: string;
  pull_request_created_at?: string | null;
  last_resumed_at?: string | null;
  parent_session_id?: string | null;
  delegation_depth?: number;
  delegation_status?: DelegationStatus | null;
  delegation_task?: string | null;
  delegation_result?: string | null;
  delegation_error?: string | null;
  delegation_requested_at?: string | null;
  delegation_completed_at?: string | null;
  delegation_result_delivered_at?: string | null;
};

export type MockMutation = { method: string; path: string; body: unknown };

export type MockPart = { type: string; text?: string; [key: string]: unknown };
export type MockMessage = { info: { id: string; role: string; time: { created: number } }; parts: MockPart[] };

export type MockGoal = {
  id: string;
  ownerId: string;
  repository: string;
  metric: "ci_p90_ms" | "ci_p50_ms";
  targetMs: number;
  windowDays: number;
  scheduleCron: string;
  enabled: boolean;
  lastEvaluatedAt: string | null;
  lastMeasuredMs: number | null;
  lastStatus: "met" | "missed" | "insufficient_data" | null;
  createdAt: string;
  updatedAt: string;
};

export type MockArtifact = {
  id: string;
  session_id: string;
  slug: string;
  title: string;
  kind: "html" | "svg" | "markdown" | "mermaid" | "react" | "code" | "json" | "chart";
  language: string;
  description: string;
  current_version: number;
  created_at: string;
  updated_at: string;
  versions: Array<{ version: number; content: string; summary: string; content_bytes: number; sha256: string; created_at: string }>;
};

export type MockApiState = {
  sessions: MockSession[];
  history: MockMessage[];
  permissions: Array<{ id: string; permission?: string; patterns?: string[]; action?: string; resources?: string[] }>;
  questions: PendingQuestion[];
  memories: AgentMemory[];
  goals: MockGoal[];
  tokenBudget: { dailyTokens: number | null; warnPercent: number; timeZone: string; extraPercent: number; usedTokens: number; resetsAt: string };
  routines: Routine[];
  routineRuns: RoutineRun[];
  secretRequests: SecretRequestView[];
  routineTemplates: RoutineTemplate[];
  artifacts: MockArtifact[];
  acceptanceCriteria: string | null;
  appTheme?: "auto" | "dark" | "light" | "midnight" | "forest";
  permissionMode?: "default" | "ask" | "auto" | "readonly" | "full";
  autoPermissionModel?: string;
  mutations: MockMutation[];
  working: boolean;
};

export const SESSION_ID = "11111111-1111-4111-8111-111111111111";
export const STOPPED_SESSION_ID = "22222222-2222-4222-8222-222222222222";

export function createMockState(): MockApiState {
  const now = Date.now();
  const artifactTime = new Date(now - 45_000).toISOString();
  const dashboardV1 = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#f5f4ed;color:#1f1e1b;font-family:system-ui,sans-serif}h1{margin:0 0 8px;font-size:26px}p{margin:0;color:#63615a;line-height:1.5}</style></head>
<body><p style="text-transform:uppercase;letter-spacing:.08em;font-size:12px;color:#b8502d">Sessão · auth</p><h1>Painel de login v1</h1><p>Versão inicial com taxa de sucesso de 81% e latência média de 240 ms.</p></body></html>`;
  const dashboardV2 = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><style>
body{margin:0;padding:22px;background:#f5f4ed;color:#1f1e1b;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.eyebrow{margin:0 0 6px;color:#b8502d;font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase}
h1{margin:0 0 6px;font-size:26px;letter-spacing:-.02em}p.lead{margin:0 0 18px;color:#63615a;font-size:14px;line-height:1.55}
.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:16px}
.metric{padding:12px;border:1px solid #e6e3d8;border-radius:12px;background:#fbfaf6}
.metric strong{display:block;font-size:22px;letter-spacing:-.02em}.metric span{color:#63615a;font-size:12px}
.chart{display:block;width:100%;height:auto;margin:0 0 14px;border:1px solid #e6e3d8;border-radius:12px;background:#fbfaf6}
button{min-height:38px;padding:8px 14px;border:1px solid #b8502d;border-radius:9px;background:#b8502d;color:#fff;font-weight:650;cursor:pointer}
#details{margin-top:12px;padding:12px;border:1px solid #e6e3d8;border-radius:12px;background:#fbfaf6;font-size:13px;line-height:1.55}
</style></head>
<body>
<p class="eyebrow">Sessão · auth</p>
<h1>Painel de login v2</h1>
<p class="lead">Métricas da correção de sessão: queda de 401 após recarga da página.</p>
<section class="metrics" aria-label="Métricas">
  <div class="metric"><strong>93%</strong><span>sucesso no login</span></div>
  <div class="metric"><strong>128 ms</strong><span>latência p95</span></div>
  <div class="metric"><strong>4</strong><span>alertas resolvidos</span></div>
</section>
<svg class="chart" viewBox="0 0 320 110" role="img" aria-label="Barras de latência">
  <rect x="22" y="62" width="34" height="32" rx="5" fill="#d97757"/><rect x="82" y="46" width="34" height="48" rx="5" fill="#c25d3a"/>
  <rect x="142" y="28" width="34" height="66" rx="5" fill="#b8502d"/><rect x="202" y="54" width="34" height="40" rx="5" fill="#c9795a"/>
  <rect x="262" y="70" width="34" height="24" rx="5" fill="#e0b86b"/>
</svg>
<button id="toggle" type="button">Ver detalhes</button>
<div id="details" hidden>Cache de sessão invalidado no logout e cookie renovado com SameSite=Lax.</div>
<script>document.getElementById("toggle").onclick=function(){var d=document.getElementById("details");d.hidden=!d.hidden;this.textContent=d.hidden?"Ver detalhes":"Ocultar detalhes";};</script>
</body></html>`;
  const mermaid = `flowchart TD
  Browser[Browser] --> Edge[Edge TLS]
  Edge --> API[API de sessão]
  API --> DB[(PostgreSQL)]
  API --> Cache[(Redis)]`;
  const chart = JSON.stringify({ type: "bar", labels: ["Seg", "Ter", "Qua", "Qui", "Sex"], values: [42, 38, 51, 44, 36] }, null, 2);
  const markdown = `# Especificação de login

Corrige o fluxo de sessão após recarregar a página.

## Critérios de aceite

- O cookie de sessão é renovado no login.
- Requisições concorrentes não geram 401 em cascata.
- O logout invalida o cache de sessão.

\`\`\`ts
export function sessionCookie(token: string) {
  return \`harness_session=\${token}; HttpOnly; SameSite=Lax\`;
}
\`\`\`

Veja também a [documentação de sessões](https://example.com/docs/session).

| Campo | Estado |
| --- | --- |
| Testes | Passaram |
| Revisão | Aprovada |`;
  const version = (v: number, content: string, summary: string) => ({
    version: v,
    content,
    summary,
    content_bytes: new TextEncoder().encode(content).length,
    sha256: `e2e-${v}-${content.length}`,
    created_at: artifactTime,
  });
  return {
    sessions: [
      {
        id: SESSION_ID,
        title: "Corrigir bug de login",
        state: "running",
        pod_uid: "pod-uid-1",
        last_error: null,
        repository_url: "https://github.com/acme/site.git",
        default_branch: "main",
        work_branch: "harness/11111111",
        github_pr_number: null,
        github_pr_url: null,
        last_activity_at: new Date(now - 60_000).toISOString(),
        pull_request_created_at: null,
        last_resumed_at: null,
      },
      {
        id: STOPPED_SESSION_ID,
        title: "Atualizar documentação",
        state: "stopped",
        pod_uid: null,
        last_error: null,
        repository_url: "https://github.com/acme/site.git",
        default_branch: "main",
        work_branch: "harness/22222222",
        github_pr_number: null,
        github_pr_url: null,
        last_activity_at: new Date(now - 3_600_000).toISOString(),
        pull_request_created_at: null,
        last_resumed_at: null,
      },
    ],
    history: [
      {
        info: { id: "msg-user-long", role: "user", time: { created: now - 120_000 } },
        parts: [{ type: "text", text: [
          "Revise este log longo do erro de login e proponha uma correção segura:",
          ...Array.from({ length: 14 }, (_, index) => `linha ${index + 1}: POST /auth/login -> 401 durante a recarga da sessão`),
        ].join("\n") }],
      },
      {
        info: { id: "msg-user", role: "user", time: { created: now - 30_000 } },
        parts: [{ type: "text", text: "O login falha depois de recarregar a página." }],
      },
      {
        info: { id: "msg-assistant", role: "assistant", time: { created: now - 20_000 } },
        parts: [
          { type: "text", text: "**Qual é o erro?** Envie os passos para reproduzir." },
          { type: "tool", name: "bash", state: { status: "completed", title: "bun test", input: { command: "bun test" }, output: "12 pass, 0 fail", time: { start: 1000, end: 2400 } } },
          { type: "tool", name: "read", state: { status: "completed", input: { filePath: "src/session.ts" }, time: { start: 2500, end: 2700 } } },
          { type: "tool", name: "edit", state: { status: "completed", input: { filePath: "src/web/pages/Session.tsx" }, time: { start: 2800, end: 3900 } } },
          { type: "tool", name: "bash", state: { status: "completed", title: "bun run check", input: { command: "bun run check" }, output: "ok", time: { start: 4000, end: 5200 } } },
        ],
      },
      {
        info: { id: "msg-assistant-artifacts", role: "assistant", time: { created: now - 17_500 } },
        parts: [
          { type: "text", text: "Publiquei os artefatos da investigação: o painel interativo, o diagrama de arquitetura, o gráfico de latência e a especificação." },
          {
            type: "tool",
            name: "publish_artifact",
            state: {
              status: "completed",
              title: "publish_artifact",
              input: { slug: "dashboard-login", title: "Painel de login", kind: "html" },
              output: 'Published artifact "dashboard-login" (html, version 2).',
              time: { start: 5300, end: 5650 },
            },
          },
        ],
      },
      {
        info: { id: "msg-assistant-code", role: "assistant", time: { created: now - 15_000 } },
        parts: [
          { type: "text", text: [
            "Ajuste sugerido no componente:",
            "",
            "```ts",
            ...Array.from({ length: 24 }, (_, index) => `const linha${index + 1} = ${index + 1};`),
            "```",
          ].join("\n") },
          {
            type: "tool",
            name: "todowrite",
            state: {
              status: "completed",
              input: {
                todos: [
                  { content: "Reproduzir a falha de login", status: "completed" },
                  { content: "Corrigir a sessão expirada", status: "completed" },
                  { content: "Adicionar teste de regressão", status: "completed" },
                  { content: "Revisar o diff final", status: "in_progress" },
                  { content: "Abrir o pull request", status: "pending" },
                ],
              },
            },
          },
        ],
      },
    ],
    permissions: [{ id: "perm-1", permission: "shell", patterns: ["npm test"] }],
    questions: [{
      id: "q-1",
      questions: [{
        header: "Banco",
        question: "Qual banco devo usar no teste?",
        options: [
          { label: "Postgres", description: "Banco principal do servidor" },
          { label: "SQLite", description: "Somente para testes locais" },
        ],
        multiple: false,
      }],
    }],
    memories: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        scope: "global",
        repository_url: null,
        title: "Responder em português",
        content: "Prefira respostas curtas em pt-BR e cite arquivos com caminho:linha.",
        active: true,
        created_at: new Date(now - 86_400_000).toISOString(),
        updated_at: new Date(now - 86_400_000).toISOString(),
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        scope: "repository",
        repository_url: "https://github.com/acme/site.git",
        title: "Site usa Bun + React",
        content: "Rode bun run check e CI=true bun test antes de abrir PR neste repositório.",
        active: true,
        created_at: new Date(now - 43_200_000).toISOString(),
        updated_at: new Date(now - 43_200_000).toISOString(),
      },
    ],
    tokenBudget: { dailyTokens: null, warnPercent: 80, timeZone: "America/Sao_Paulo", extraPercent: 0, usedTokens: 2_140_000, resetsAt: "2026-07-21T03:00:00.000Z" },
    goals: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        ownerId: "github:e2e",
        repository: "acme/site",
        metric: "ci_p90_ms",
        targetMs: 420_000,
        windowDays: 7,
        scheduleCron: "0 9 * * 1",
        enabled: true,
        lastEvaluatedAt: new Date(now - 3_600_000).toISOString(),
        lastMeasuredMs: 342_000,
        lastStatus: "met",
        createdAt: new Date(now - 7 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 3_600_000).toISOString(),
      },
      {
        id: "77777777-7777-4777-8777-777777777777",
        ownerId: "github:e2e",
        repository: "acme/api",
        metric: "ci_p90_ms",
        targetMs: 300_000,
        windowDays: 7,
        scheduleCron: "0 9 * * 1",
        enabled: true,
        lastEvaluatedAt: new Date(now - 2 * 3_600_000).toISOString(),
        lastMeasuredMs: 372_000,
        lastStatus: "missed",
        createdAt: new Date(now - 14 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 2 * 3_600_000).toISOString(),
      },
    ],
    routines: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        environmentId: "e2e",
        ownerId: "github:e2e",
        title: "Higiene de dependências e segurança",
        prompt: "Revise as dependências e os avisos de segurança do repositório.",
        repositoryUrl: "https://github.com/acme/site.git",
        defaultBranch: "main",
        cronExpression: "0 7 * * 2",
        timeZone: "America/Sao_Paulo",
        openPr: true,
        priority: "medium",
        enabled: true,
        deadlineAt: null,
        maxMinutes: 60,
        maxTokens: null,
        consecutiveFailures: 0,
        disabledReason: null,
        lastRunAt: new Date(now - 2 * 3_600_000).toISOString(),
        nextRunAt: new Date(now + 24 * 3_600_000).toISOString(),
        createdAt: new Date(now - 7 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 2 * 3_600_000).toISOString(),
      },
      {
        id: "77777777-7777-4777-8777-777777777777",
        environmentId: "e2e",
        ownerId: "github:e2e",
        title: "Atualizar documentação desatualizada",
        prompt: "Revise README e guias contra o código atual.",
        repositoryUrl: "https://github.com/acme/site.git",
        defaultBranch: "main",
        cronExpression: "0 10 * * 3",
        timeZone: "America/Sao_Paulo",
        openPr: true,
        priority: "low",
        enabled: false,
        deadlineAt: null,
        maxMinutes: 60,
        maxTokens: null,
        consecutiveFailures: 3,
        disabledReason: "Pausada após 3 falhas seguidas. Último erro: Insufficient balance",
        lastRunAt: new Date(now - 3 * 86_400_000).toISOString(),
        nextRunAt: null,
        createdAt: new Date(now - 14 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 3 * 86_400_000).toISOString(),
      },
      {
        id: "88888888-8888-4888-8888-888888888888",
        environmentId: "e2e",
        ownerId: "github:e2e",
        title: "Triagem de testes instáveis",
        prompt: "Analise os resultados recentes de CI e estabilize testes intermitentes.",
        repositoryUrl: "https://github.com/acme/api.git",
        defaultBranch: "main",
        cronExpression: "0 9 * * 1-5",
        timeZone: "America/Sao_Paulo",
        openPr: false,
        priority: "high",
        enabled: true,
        deadlineAt: null,
        maxMinutes: 60,
        maxTokens: null,
        consecutiveFailures: 0,
        disabledReason: null,
        lastRunAt: new Date(now - 45 * 60_000).toISOString(),
        nextRunAt: new Date(now + 6 * 3_600_000).toISOString(),
        createdAt: new Date(now - 2 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 45 * 60_000).toISOString(),
      },
    ],
    secretRequests: [],
    routineRuns: [
      { id: "61000000-0000-4000-8000-000000000001", routineId: "88888888-8888-4888-8888-888888888888", routineTitle: "Triagem de testes instáveis", sessionId: SESSION_ID, status: "running", error: null, tokens: 182_400, startedAt: new Date(now - 45 * 60_000).toISOString(), finishedAt: null },
      { id: "61000000-0000-4000-8000-000000000002", routineId: "66666666-6666-4666-8666-666666666666", routineTitle: "Higiene de dependências e segurança", sessionId: SESSION_ID, status: "completed", error: null, tokens: 941_200, startedAt: new Date(now - 2 * 3_600_000).toISOString(), finishedAt: new Date(now - 96 * 60_000).toISOString() },
      { id: "61000000-0000-4000-8000-000000000003", routineId: "77777777-7777-4777-8777-777777777777", routineTitle: "Atualizar documentação desatualizada", sessionId: null, status: "failed", error: "Repositório indisponível.", tokens: null, startedAt: new Date(now - 3 * 86_400_000).toISOString(), finishedAt: new Date(now - 3 * 86_400_000).toISOString() },
    ],
    routineTemplates: ROUTINE_TEMPLATES.map(template => ({ ...template })),
    appTheme: "dark",
    artifacts: [
      {
        id: "aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        session_id: SESSION_ID,
        slug: "dashboard-login",
        title: "Painel de login",
        kind: "html",
        language: "html",
        description: "Dashboard interativo com métricas da correção de sessão",
        current_version: 2,
        created_at: artifactTime,
        updated_at: artifactTime,
        versions: [version(1, dashboardV1, "Primeira versão do painel"), version(2, dashboardV2, "Adiciona gráfico de latência e detalhes expansíveis")],
      },
      {
        id: "aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        session_id: SESSION_ID,
        slug: "arquitetura-auth",
        title: "Arquitetura de autenticação",
        kind: "mermaid",
        language: "mermaid",
        description: "Fluxo do browser ao banco e cache",
        current_version: 1,
        created_at: artifactTime,
        updated_at: artifactTime,
        versions: [version(1, mermaid, "Fluxograma de autenticação")],
      },
      {
        id: "aaaaaaa3-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        session_id: SESSION_ID,
        slug: "latencia-ci",
        title: "Latência de CI (7 dias)",
        kind: "chart",
        language: "json",
        description: "Segundos médios por dia da semana",
        current_version: 1,
        created_at: artifactTime,
        updated_at: artifactTime,
        versions: [version(1, chart, "Barras de latência diária")],
      },
      {
        id: "aaaaaaa4-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
        session_id: SESSION_ID,
        slug: "spec-login",
        title: "Especificação de login",
        kind: "markdown",
        language: "markdown",
        description: "Critérios de aceite e exemplo de cookie",
        current_version: 1,
        created_at: artifactTime,
        updated_at: artifactTime,
        versions: [version(1, markdown, "Spec revisada")],
      },
    ],
    acceptanceCriteria: "- [ ] Login funciona em 390 px\n- [ ] Testes passam sem regressão",
    mutations: [],
    working: true,
  };
}

/** Routes every `/api/**` call to deterministic fixtures so no database or pod is required. */
export async function mockApi(page: Page, state: MockApiState = createMockState()): Promise<MockApiState> {
  const providerView = {
    openCodeConfig: {},
    globalInstructions: "",
    hookPlugin: "",
    opencodeGo: { configured: false },
    github: { configured: true, app: { available: false, connected: false } },
    gitlab: { baseUrl: "https://gitlab.com", configured: false },
    litellm: { baseUrl: "", configured: false, models: [] },
    defaultModel: "",
    appTheme: state.appTheme ?? "dark",
    permissionMode: state.permissionMode ?? "default",
    autoPermissionModel: state.autoPermissionModel ?? "",
    mcpTokens: {},
    telegram: { configured: false, chatId: "", enabled: true },
  };
  const session = () => state.sessions.find(item => item.id === SESSION_ID)!;
  const artifactSummary = (item: MockArtifact) => {
    const latest = item.versions.find(version => version.version === item.current_version) ?? item.versions.at(-1)!;
    return {
      id: item.id,
      session_id: item.session_id,
      slug: item.slug,
      title: item.title,
      kind: item.kind,
      language: item.language,
      description: item.description,
      current_version: item.current_version,
      version_count: item.versions.length,
      content_bytes: latest.content_bytes,
      sha256: latest.sha256,
      summary: latest.summary,
      created_at: item.created_at,
      updated_at: item.updated_at,
    };
  };

  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    if (method !== "GET") state.mutations.push({ method, path, body });
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });

    if (path === "/api/auth") return json({ signedIn: true, providers: [], tokenEnabled: false, terminalEnabled: false, admin: false, account: "github:e2e" });
    if (path === "/api/inbox" && method === "GET") {
      const running = state.sessions.find(item => item.state === "running");
      const permissionsBySession = new Map<string, Array<{ id: string; action: string; resources: string[] }>>();
      if (running && state.permissions.length) {
        permissionsBySession.set(running.id, state.permissions.map(permission => ({
          id: permission.id,
          action: permission.action ?? permission.permission ?? "ação do agente",
          resources: permission.resources ?? permission.patterns ?? [],
        })));
      }
      const questionsBySession = new Map<string, Array<{ id: string; text: string }>>();
      if (running && state.questions.length) {
        questionsBySession.set(running.id, state.questions.map(question => ({
          id: question.id,
          text: question.questions[0]?.question ?? "",
        })));
      }
      const secretRequestsBySession = new Map<string, Array<{ id: string; name: string; reason: string }>>();
      if (running && state.secretRequests.length) {
        secretRequestsBySession.set(running.id, state.secretRequests.map(request => ({
          id: request.id,
          name: request.name,
          reason: request.reason,
        })));
      }
      return json(buildInbox(state.sessions, { permissionsBySession, questionsBySession, secretRequestsBySession }));
    }
    if (path === "/api/settings/providers") {
      if (method === "POST" && body && typeof body === "object") Object.assign(providerView, body);
      return json(providerView);
    }
    if (path === "/api/settings/providers/opencode-go/models") return json({ models: [] });
    if (path === "/api/settings/providers/opencode-go/usage") return json({ configured: false });
    if (path === "/api/settings/agents") return json({
      live: false,
      unreachable: false,
      agents: [
        { name: "build", description: "Agente padrão", mode: "primary", builtin: true },
        { name: "plan", description: "Planeja sem editar", mode: "primary", builtin: true },
      ],
    });
    if (path === "/api/settings/agent-templates") return json({ templates: [
      { slug: "bug-fixer", name: "Bug Fixer", description: "Investiga a causa raiz e corrige com teste.", category: "Engineering", instructions: "Investigue a causa raiz antes de corrigir.", skills: [] },
    ] });
    if (path === "/api/prompts" && method === "GET") return json({ prompts: [
      { id: "builtin-review", title: "Revisar alterações", description: "Revisão focada", content: "Revise o diff.", category: "Engenharia", builtin: true },
    ] });
    if (path.startsWith("/api/prompts")) return json({ prompt: { id: "custom-1", title: "Novo", description: "", content: "texto", category: "", builtin: false } });
    if (path === "/api/settings/test/telegram") return json({ ok: true });
    if (path === "/api/mcp/catalog") return json({ policy: "open", items: [], configured: {} });
    if (path === "/api/github/repositories") return json({ repositories: [
      { fullName: "acme/site", defaultBranch: "main", private: false },
      { fullName: "acme/api", defaultBranch: "main", private: true },
    ] });
    if (path === "/api/gitlab/repositories") return json({ repositories: [
      { fullName: "acme/tools", defaultBranch: "main", private: false },
    ] });
    if (path === "/api/push/key") return json({ enabled: false, publicKey: null, subscriptions: 0 });
    if (path === "/api/repository/branches") return json({ branches: ["main"] });
    if (path === "/api/metrics/ci" && method === "GET") {
      const windowDays = Number(url.searchParams.get("windowDays") ?? 7) === 30 ? 30 : 7;
      return json({
        windowDays,
        count: windowDays === 30 ? 96 : 28,
        p50Ms: 185_000,
        p90Ms: 342_000,
        passRate: 0.93,
        trend: "improving",
        trendDeltaPct: -12.4,
        previousP90Ms: 390_000,
        workflows: [
          { workflowName: "CI", count: windowDays === 30 ? 54 : 16, p50Ms: 168_000, p90Ms: 342_000, passRate: 0.94 },
          { workflowName: "Deploy preview", count: windowDays === 30 ? 24 : 7, p50Ms: 142_000, p90Ms: 228_000, passRate: 0.9 },
          { workflowName: "Lint", count: windowDays === 30 ? 18 : 5, p50Ms: 64_000, p90Ms: 92_000, passRate: 0.96 },
        ],
        slowestWorkflows: [
          { workflowName: "CI", count: windowDays === 30 ? 54 : 16, p50Ms: 168_000, p90Ms: 342_000, passRate: 0.94 },
          { workflowName: "Deploy preview", count: windowDays === 30 ? 24 : 7, p50Ms: 142_000, p90Ms: 228_000, passRate: 0.9 },
          { workflowName: "Lint", count: windowDays === 30 ? 18 : 5, p50Ms: 64_000, p90Ms: 92_000, passRate: 0.96 },
        ],
        recentRuns: [
          { runId: "512", workflowName: "CI", status: "success", durationMs: 342_000, recordedAt: new Date(Date.now() - 3_600_000).toISOString() },
          { runId: "511", workflowName: "Deploy preview", status: "success", durationMs: 228_000, recordedAt: new Date(Date.now() - 4_200_000).toISOString() },
        ],
      });
    }
    if (path === "/api/token-budget" || path === "/api/token-budget/extend") {
      const budget = state.tokenBudget;
      if (method === "PUT") Object.assign(budget, body);
      if (method === "POST") budget.extraPercent += (body as { percent: number }).percent;
      const limitTokens = budget.dailyTokens === null ? null : Math.floor(budget.dailyTokens * (100 + budget.extraPercent) / 100);
      return json({ ...budget, limitTokens, paused: limitTokens !== null && budget.usedTokens >= limitTokens });
    }
    if (path === "/api/goals") {
      if (method === "GET") return json(state.goals);
      if (method === "POST" && body && typeof body === "object") {
        const fields = body as Record<string, unknown>;
        const now = new Date().toISOString();
        const goal: MockGoal = {
          id: `88888888-8888-4888-8888-${String(state.goals.length + 1).padStart(12, "0")}`,
          ownerId: "github:e2e",
          repository: typeof fields.repository === "string" ? fields.repository.trim() : "",
          metric: fields.metric === "ci_p50_ms" ? "ci_p50_ms" : "ci_p90_ms",
          targetMs: typeof fields.targetMs === "number" ? fields.targetMs : 300_000,
          windowDays: typeof fields.windowDays === "number" ? fields.windowDays : 7,
          scheduleCron: typeof fields.scheduleCron === "string" ? fields.scheduleCron : "0 9 * * 1",
          enabled: fields.enabled !== false,
          lastEvaluatedAt: null,
          lastMeasuredMs: null,
          lastStatus: null,
          createdAt: now,
          updatedAt: now,
        };
        state.goals.unshift(goal);
        return json(goal, 201);
      }
    }
    const goalRoute = /^\/api\/goals\/([^/]+)$/.exec(path);
    if (goalRoute) {
      const goal = state.goals.find(item => item.id === goalRoute[1]);
      if (!goal) return json({ error: "Meta não encontrada." }, 404);
      if (method === "PATCH" || method === "PUT") {
        const fields = body && typeof body === "object" ? body as Record<string, unknown> : {};
        if (typeof fields.enabled === "boolean") goal.enabled = fields.enabled;
        if (typeof fields.repository === "string") goal.repository = fields.repository.trim();
        if (typeof fields.targetMs === "number") goal.targetMs = fields.targetMs;
        if (typeof fields.windowDays === "number") goal.windowDays = fields.windowDays;
        if (typeof fields.scheduleCron === "string") goal.scheduleCron = fields.scheduleCron;
        if (fields.metric === "ci_p50_ms" || fields.metric === "ci_p90_ms") goal.metric = fields.metric;
        goal.updatedAt = new Date().toISOString();
        return json(goal);
      }
      if (method === "DELETE") {
        state.goals = state.goals.filter(item => item.id !== goal.id);
        return json({ ok: true });
      }
    }

    if (path === "/api/routines/templates" && method === "GET") return json({ templates: state.routineTemplates });
    const secretRequests = /^\/api\/sessions\/([^/]+)\/secret-requests(?:\/([^/]+))?$/.exec(path);
    if (secretRequests && method === "GET") return json({ requests: secretRequests[1] === SESSION_ID ? state.secretRequests : [] });
    if (secretRequests?.[2] && method === "POST") {
      state.secretRequests = state.secretRequests.filter(item => item.id !== secretRequests[2]);
      return json({ state: (body as { dismiss?: boolean } | undefined)?.dismiss ? "dismissed" : "saved", delivered: true });
    }
    if (path === "/api/settings/mcp/test" && method === "POST") {
      return json({ session: { id: SESSION_ID, title: "Revisar o checkout" }, servers: [
        { name: "context7", health: "connected", detail: "" },
        { name: "github", health: "auth", detail: "Version negotiation failed: the server requires authorization (HTTP 401)" },
        { name: "interno", health: "unreachable", detail: "Version negotiation probe failed: getaddrinfo ENOTFOUND mcp.example.com" },
      ] });
    }
    if (path === "/api/routines/runs" && method === "GET") return json({ runs: state.routineRuns });
    if (path === "/api/routines" && method === "GET") return json(state.routines);
    if (path === "/api/routines" && method === "POST") {
      const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const repository = String(fields.repository ?? "").trim();
      const title = String(fields.title ?? "").trim();
      const prompt = String(fields.prompt ?? "").trim();
      const cronExpression = String(fields.cronExpression ?? "").trim();
      if (!repository || !title || !prompt || !cronExpression) {
        return json({ error: "Informe repositório, título, expressão cron e prompt da rotina." }, 400);
      }
      const repositoryUrl = repository.startsWith("github:")
        ? `https://github.com/${repository.slice("github:".length)}.git`
        : repository.startsWith("gitlab:")
          ? `https://gitlab.com/${repository.slice("gitlab:".length)}.git`
          : repository;
      const nowIso = new Date().toISOString();
      const priorities = ["none", "low", "medium", "high", "urgent"];
      const routine: Routine = {
        id: `60000000-0000-4000-8000-${String(state.routines.length + 1).padStart(12, "0")}`,
        environmentId: "e2e",
        ownerId: "github:e2e",
        title,
        prompt,
        repositoryUrl,
        defaultBranch: "main",
        cronExpression,
        timeZone: typeof fields.timeZone === "string" ? fields.timeZone : null,
        openPr: fields.openPr === true,
        priority: priorities.includes(String(fields.priority)) ? fields.priority as Routine["priority"] : "none",
        enabled: fields.enabled !== false,
        deadlineAt: null,
        maxMinutes: 60,
        maxTokens: null,
        consecutiveFailures: 0,
        disabledReason: null,
        lastRunAt: null,
        nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.routines.unshift(routine);
      return json(routine, 201);
    }
    const routineRunNow = /^\/api\/routines\/([^/]+)\/run-now$/.exec(path);
    if (routineRunNow && method === "POST") {
      const routine = state.routines.find(item => item.id === routineRunNow[1]);
      if (!routine) return json({ error: "Rotina não encontrada." }, 404);
      const nowIso = new Date().toISOString();
      routine.lastRunAt = nowIso;
      routine.updatedAt = nowIso;
      routine.nextRunAt = new Date(Date.now() + 3_600_000).toISOString();
      return json({ ...session(), title: routine.title }, 202);
    }
    const routineSchedule = /^\/api\/routines\/([^/]+)\/schedule$/.exec(path);
    if (routineSchedule && method === "PUT") {
      const routine = state.routines.find(item => item.id === routineSchedule[1]);
      if (!routine) return json({ error: "Rotina não encontrada." }, 404);
      const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      if (typeof fields.cronExpression === "string" && fields.cronExpression.trim()) routine.cronExpression = fields.cronExpression.trim();
      if (typeof fields.enabled === "boolean") routine.enabled = fields.enabled;
      routine.updatedAt = new Date().toISOString();
      return json(routine);
    }
    const routineRoute = /^\/api\/routines\/([^/]+)$/.exec(path);
    if (routineRoute && method === "PUT") {
      const routine = state.routines.find(item => item.id === routineRoute[1]);
      if (!routine) return json({ error: "Rotina não encontrada." }, 404);
      const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      if (typeof fields.enabled === "boolean") routine.enabled = fields.enabled;
      if (typeof fields.title === "string" && fields.title.trim()) routine.title = fields.title.trim();
      if (typeof fields.prompt === "string" && fields.prompt.trim()) routine.prompt = fields.prompt.trim();
      if (typeof fields.cronExpression === "string" && fields.cronExpression.trim()) routine.cronExpression = fields.cronExpression.trim();
      if (typeof fields.timeZone === "string") routine.timeZone = fields.timeZone;
      if (typeof fields.openPr === "boolean") routine.openPr = fields.openPr;
      if (fields.maxMinutes !== undefined) routine.maxMinutes = fields.maxMinutes as number | null;
      if (fields.maxTokens !== undefined) routine.maxTokens = fields.maxTokens as number | null;
      if (typeof fields.priority === "string" && ["none", "low", "medium", "high", "urgent"].includes(fields.priority)) {
        routine.priority = fields.priority as Routine["priority"];
      }
      if (!routine.enabled) routine.nextRunAt = null;
      else if (!routine.nextRunAt) routine.nextRunAt = new Date(Date.now() + 3_600_000).toISOString();
      routine.updatedAt = new Date().toISOString();
      return json(routine);
    }
    if (routineRoute && method === "DELETE") {
      const before = state.routines.length;
      state.routines = state.routines.filter(item => item.id !== routineRoute[1]);
      return before === state.routines.length ? json({ error: "Rotina não encontrada." }, 404) : json({ ok: true });
    }

    if (path === "/api/sessions" && method === "GET") {
      const active = state.sessions.filter(item => item.state === "running" || item.state === "starting").length;
      return json({ capacity: 2, occupied: active, sessions: state.sessions });
    }
    if (path === "/api/lanes" && method === "GET") {
      return json({
        enabled: false,
        overrides: {},
        defaults: { github: defaultLaneLabels("github"), gitlab: defaultLaneLabels("gitlab") },
        status: { running: false, lastSyncAt: null, repos: [] },
      });
    }
    const delegationListRoute = /^\/api\/sessions\/([^/]+)\/delegations$/.exec(path);
    if (delegationListRoute) {
      const parent = state.sessions.find(item => item.id === delegationListRoute[1]);
      if (!parent) return json({ error: "Sessão não encontrada." }, 404);
      const children = state.sessions.filter(item => item.parent_session_id === parent.id);
      const activeCount = children.filter(item => item.delegation_status === "pending" || item.delegation_status === "running").length;
      if (method === "GET") return json({ capacity: 2, maxDepth: 2, maxConcurrentChildren: 1, activeCount, children });
      if (method === "POST") {
        const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        const task = typeof fields.task === "string" ? fields.task.trim() : "";
        if (!task) return json({ error: "Descreva a subtarefa." }, 400);
        const id = `99999999-0000-4000-8000-${String(state.sessions.length + 1).padStart(12, "0")}`;
        const child: MockSession = {
          id,
          title: typeof fields.title === "string" && fields.title.trim() ? fields.title.trim() : `Delegado: ${task.slice(0, 80)}`,
          state: "starting",
          pod_uid: null,
          last_error: null,
          repository_url: parent.repository_url ?? null,
          default_branch: parent.default_branch ?? null,
          work_branch: `harness/${id.slice(0, 8)}`,
          last_activity_at: new Date().toISOString(),
          parent_session_id: parent.id,
          delegation_depth: 1,
          delegation_status: "pending",
          delegation_task: task,
          delegation_requested_at: new Date().toISOString(),
        };
        state.sessions.unshift(child);
        return json({ child }, 202);
      }
    }
    const delegationCancelRoute = /^\/api\/sessions\/([^/]+)\/delegations\/([^/]+)\/cancel$/.exec(path);
    if (delegationCancelRoute && method === "POST") {
      const child = state.sessions.find(item => item.id === delegationCancelRoute[2] && item.parent_session_id === delegationCancelRoute[1]);
      if (!child) return json({ error: "Subtarefa não encontrada." }, 404);
      child.delegation_status = "cancelled";
      child.delegation_error = "Cancelada pelo usuário.";
      child.state = "stopped";
      return json({ child }, 202);
    }
    const acceptanceCriteriaRoute = /^\/api\/sessions\/([^/]+)\/acceptance-criteria$/.exec(path);
    if (acceptanceCriteriaRoute && (method === "GET" || method === "PUT")) {
      const id = acceptanceCriteriaRoute[1];
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      if (method === "GET") return json({ criteria: state.acceptanceCriteria });
      const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
      const raw = fields.criteria;
      if (raw !== null && raw !== undefined && typeof raw !== "string") {
        return json({ error: "Informe os critérios de aceite como texto." }, 400);
      }
      const criteria = typeof raw === "string" ? raw.trim() : "";
      if (criteria.length > 4000) return json({ error: "Os critérios de aceite excedem 4 mil caracteres." }, 400);
      state.acceptanceCriteria = criteria || null;
      return json({ criteria: state.acceptanceCriteria });
    }
    if (path === "/api/memories") {
      if (method === "GET") return json({ memories: state.memories });
      if (method === "POST" && body && typeof body === "object") {
        const fields = body as Record<string, unknown>;
        const now = new Date().toISOString();
        const memory: AgentMemory = {
          id: `55555555-5555-4555-8555-${String(state.memories.length + 1).padStart(12, "0")}`,
          scope: fields.scope === "repository" ? "repository" : "global",
          repository_url: fields.scope === "repository" ? String(fields.repositoryUrl ?? "") : null,
          title: String(fields.title ?? "").trim(),
          content: String(fields.content ?? "").trim(),
          active: fields.active !== false,
          created_at: now,
          updated_at: now,
        };
        state.memories.unshift(memory);
        return json({ memory }, 201);
      }
    }
    const memoryRoute = /^\/api\/memories\/([^/]+)$/.exec(path);
    if (memoryRoute && method === "PATCH") {
      const memory = state.memories.find(item => item.id === memoryRoute[1]);
      if (!memory) return json({ error: "Memória não encontrada." }, 404);
      const fields = body && typeof body === "object" ? body as Record<string, unknown> : {};
      if (typeof fields.title === "string") memory.title = fields.title.trim();
      if (typeof fields.content === "string") memory.content = fields.content.trim();
      if (fields.scope === "global" || fields.scope === "repository") memory.scope = fields.scope;
      if ("repositoryUrl" in fields) memory.repository_url = memory.scope === "repository" ? String(fields.repositoryUrl ?? "") : null;
      if (typeof fields.active === "boolean") memory.active = fields.active;
      memory.updated_at = new Date().toISOString();
      return json({ memory });
    }
    if (memoryRoute && method === "DELETE") {
      const before = state.memories.length;
      state.memories = state.memories.filter(item => item.id !== memoryRoute[1]);
      return before === state.memories.length ? json({ error: "Memória não encontrada." }, 404) : json({ ok: true });
    }
    const artifactListRoute = /^\/api\/sessions\/([^/]+)\/artifacts$/.exec(path);
    if (artifactListRoute && method === "GET") {
      const id = artifactListRoute[1]!;
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      return json({ artifacts: state.artifacts.filter(item => item.session_id === id).map(artifactSummary) });
    }
    const artifactRenderRoute = /^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)\/versions\/([^/]+)\/render$/.exec(path);
    if (artifactRenderRoute && method === "GET") {
      const [, id, slug, rawVersion] = artifactRenderRoute;
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      const artifact = state.artifacts.find(item => item.session_id === id && item.slug === slug);
      if (!artifact) return json({ error: "Artefato não encontrado." }, 404);
      const selected = artifact.versions.find(item => item.version === Number(rawVersion));
      if (!selected) return json({ error: "Artefato não encontrado." }, 404);
      return route.fulfill({
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": ARTIFACT_RESPONSE_CSP,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
        body: buildArtifactSrcdoc(artifact.kind, selected.content, artifact.title),
      });
    }
    const artifactDetailRoute = /^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)$/.exec(path);
    if (artifactDetailRoute && method === "GET") {
      const [, id, slug] = artifactDetailRoute;
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      const artifact = state.artifacts.find(item => item.session_id === id && item.slug === slug);
      if (!artifact) return json({ error: "Artefato não encontrado." }, 404);
      const rawVersion = url.searchParams.get("version");
      const versionNumber = rawVersion ? Number(rawVersion) : artifact.current_version;
      const selected = artifact.versions.find(item => item.version === versionNumber);
      if (!selected) return json({ error: "Artefato não encontrado." }, 404);
      return json({
        artifact: artifactSummary(artifact),
        versions: artifact.versions.map(({ content: _content, ...meta }) => meta),
        version: selected.version,
        content: selected.content,
        content_bytes: selected.content_bytes,
        sha256: selected.sha256,
        summary: selected.summary,
        created_at: selected.created_at,
      });
    }
    const sessionRoute = /^\/api\/sessions\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (sessionRoute) {
      const [, id, operation, extra] = sessionRoute;
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      if (operation === "history") return json({ data: state.history });
      if (operation === "permissions" && !extra) return json({ data: state.permissions });
      if (operation === "questions" && !extra) return json({ data: state.questions });
      if (operation === "permissions" && extra && method === "POST") {
        state.permissions = state.permissions.filter(item => item.id !== decodeURIComponent(extra));
        return json({ ok: true });
      }
      if (operation === "status") return json({ data: { state: state.working ? "working" : "idle" } });
      if (operation === "context") return json({ data: null });
      if (operation === "suggestions") return json({
        commands: [],
        agents: [],
        skills: [
          { id: "skill-frontend", name: "frontend-design", description: "Design de interfaces React e acessibilidade" },
          { id: "skill-tests", name: "test-runner", description: "Rodar testes e analisar falhas" },
        ],
      });
      if (operation === "pull-request-request") return json({ enabled: false, request: null });
      if (operation === "files") return json({ files: [] });
      if (operation === "ports") return json({ ports: [] });
      if (operation === "prompt" && method === "POST") {
        const text = body && typeof body === "object" && "text" in body ? String((body as { text: unknown }).text) : "";
        state.history.push(
          { info: { id: `user-${state.history.length}`, role: "user", time: { created: Date.now() } }, parts: [{ type: "text", text }] },
          { info: { id: `assistant-${state.history.length}`, role: "assistant", time: { created: Date.now() + 1 } }, parts: [{ type: "text", text: "Recebido. Vou continuar a investigação." }] },
        );
        return json({ ok: true });
      }
      if (operation === "model" || operation === "command" || operation === "interrupt") return json({ ok: true });
    }
    const questionAction = /^\/api\/sessions\/([^/]+)\/questions\/([^/]+)\/(reply|reject)$/.exec(path);
    if (questionAction && method === "POST") {
      const [, id, questionId, action] = questionAction;
      if (id !== SESSION_ID && id !== STOPPED_SESSION_ID) return json({ error: "Sessão não encontrada." }, 404);
      state.questions = state.questions.filter(item => item.id !== decodeURIComponent(questionId));
      return json({ ok: true, action });
    }
    if (path === "/api/sessions" && method === "POST") return json(session(), 202);
    const sessionPatch = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionPatch && method === "PATCH") {
      const target = state.sessions.find(item => item.id === sessionPatch[1]);
      if (!target) return json({ error: "Sessão não encontrada." }, 404);
      const title = body && typeof body === "object" && "title" in body ? String((body as { title: unknown }).title).trim() : "";
      if (!title || title.length > 100) return json({ error: "Informe um título de 1 a 100 caracteres." }, 400);
      target.title = title;
      return json(target);
    }
    const sessionAction = /^\/api\/sessions\/([^/]+)\/(stop|resume|archive)$/.exec(path);
    if (sessionAction && method === "POST") {
      const target = state.sessions.find(item => item.id === sessionAction[1]);
      if (target) target.state = sessionAction[2] === "stop" ? "stopped" : sessionAction[2] === "resume" ? "running" : "archived";
      return json(target, 202);
    }
    if (path === "/api/pull-requests") return json(state.sessions.filter(item => item.github_pr_url));
    return json({ error: `Rota não mockada: ${method} ${path}` }, 404);
  });
  return state;
}
