import type { Page } from "@playwright/test";
import type { PendingQuestion } from "../src/shared/questions";
import type { AgentMemory } from "../src/server/memories";
import type { Routine } from "../src/server/routines";
import { ROUTINE_TEMPLATES, type RoutineTemplate } from "../src/server/routine-templates";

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

export type MockApiState = {
  sessions: MockSession[];
  history: MockMessage[];
  permissions: Array<{ id: string; permission?: string; patterns?: string[] }>;
  questions: PendingQuestion[];
  memories: AgentMemory[];
  goals: MockGoal[];
  routines: Routine[];
  routineTemplates: RoutineTemplate[];
  mutations: MockMutation[];
  working: boolean;
};

export const SESSION_ID = "11111111-1111-4111-8111-111111111111";
export const STOPPED_SESSION_ID = "22222222-2222-4222-8222-222222222222";

export function createMockState(): MockApiState {
  const now = Date.now();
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
        openPr: true,
        priority: "medium",
        enabled: true,
        deadlineAt: null,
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
        openPr: true,
        priority: "low",
        enabled: false,
        deadlineAt: null,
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
        openPr: false,
        priority: "high",
        enabled: true,
        deadlineAt: null,
        lastRunAt: new Date(now - 45 * 60_000).toISOString(),
        nextRunAt: new Date(now + 6 * 3_600_000).toISOString(),
        createdAt: new Date(now - 2 * 86_400_000).toISOString(),
        updatedAt: new Date(now - 45 * 60_000).toISOString(),
      },
    ],
    routineTemplates: ROUTINE_TEMPLATES.map(template => ({ ...template })),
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
    appTheme: "dark",
    permissionMode: "default",
    autoPermissionModel: "",
    mcpTokens: {},
    telegram: { configured: false, chatId: "", enabled: true },
  };
  const session = () => state.sessions.find(item => item.id === SESSION_ID)!;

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
        openPr: fields.openPr === true,
        priority: priorities.includes(String(fields.priority)) ? fields.priority as Routine["priority"] : "none",
        enabled: fields.enabled !== false,
        deadlineAt: null,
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
      if (typeof fields.openPr === "boolean") routine.openPr = fields.openPr;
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
