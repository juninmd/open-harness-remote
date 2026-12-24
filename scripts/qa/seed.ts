import { SQL } from "bun";
import { createHash, createHmac } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SEED_IDS = {
  aliceRunning: "a1111111-1111-4111-8111-111111111111",
  aliceStopped: "a2222222-2222-4222-8222-222222222222",
  aliceArchived: "a3333333-3333-4333-8333-333333333333",
  bobRunning: "b1111111-1111-4111-8111-111111111111",
  aliceRoutineEnabled: "e1111111-1111-4111-8111-111111111111",
  bobRoutine: "e3333333-3333-4333-8333-333333333333",
} as const;

export type SeedOptions = {
  dbUrl: string;
  environment: string;
  kubeDir: string;
  opencodeStatePath: string;
  aliceToken: string;
  bobToken: string;
  apiToken: string;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");

export function callbackToken(secret: string, sessionId: string): string {
  return createHmac("sha256", secret).update(`harness-remote/pr-callback/v1:${sessionId}`).digest("base64url");
}

/** Seeds a fresh PostgreSQL database and the stub state used by the real-stack suite. */
export async function seedRealStack(options: SeedOptions): Promise<void> {
  const { dbUrl, environment: env, kubeDir, opencodeStatePath } = options;
  const db = new SQL(dbUrl);
  try {
    const podsDir = join(kubeDir, "pods");
    mkdirSync(podsDir, { recursive: true });

    await db`DELETE FROM harness_logins`;
    for (const [token, owner] of [
      [options.aliceToken, "alice"],
      [options.bobToken, "bob"],
      [options.apiToken, "api-token"],
    ] as const) {
      await db`INSERT INTO harness_logins (token_hash, owner_id, expires_at)
        VALUES (${hashToken(token)}, ${owner}, now() + interval '12 hours')`;
    }

    await db`INSERT INTO harness_environments (id, capacity) VALUES (${env}, 5)
      ON CONFLICT (id) DO UPDATE SET capacity = 5`;

    const { aliceRunning, aliceStopped, aliceArchived, bobRunning } = SEED_IDS;
    const sessions = [
      { id: aliceRunning, owner: "alice", request: "c1111111-1111-4111-8111-111111111111", title: "Corrigir bug de login", state: "running", pod: `uid-session-${aliceRunning}`, repo: "https://github.com/acme/site.git", branch: "harness/a1111111", minutes: 1 },
      { id: aliceStopped, owner: "alice", request: "c2222222-2222-4222-8222-222222222222", title: "Atualizar documentação", state: "stopped", pod: null, repo: "https://github.com/acme/site.git", branch: "harness/a2222222", minutes: 120 },
      { id: aliceArchived, owner: "alice", request: "c3333333-3333-4333-8333-333333333333", title: "Migrar página de API", state: "archived", pod: null, repo: "https://github.com/acme/api.git", branch: "harness/a3333333", minutes: 3 * 24 * 60 },
      { id: bobRunning, owner: "bob", request: "d1111111-1111-4111-8111-111111111111", title: "Sessão do Bob", state: "running", pod: `uid-session-${bobRunning}`, repo: "https://github.com/acme/site.git", branch: "harness/b1111111", minutes: 5 },
    ];

    for (const session of sessions) {
      await db`INSERT INTO harness_sessions
        (id, environment_id, owner_id, request_id, title, state, pod_uid, repository_url, default_branch, work_branch, last_activity_at, created_at)
        VALUES (${session.id}, ${env}, ${session.owner}, ${session.request}, ${session.title}, ${session.state}, ${session.pod},
          ${session.repo}, 'main', ${session.branch}, now() - (${session.minutes} * interval '1 minute'), now() - interval '2 days')`;
    }

    await db`UPDATE harness_sessions SET github_pr_number = 42, github_pr_url = 'https://github.com/acme/site/pull/42',
      pull_request_created_at = now() - interval '1 day' WHERE id = ${aliceStopped}`;

    for (const session of sessions.filter(item => item.state === "running")) {
      writeFileSync(join(podsDir, `session-${session.id}.json`), JSON.stringify({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name: `session-${session.id}`,
          namespace: env,
          uid: session.pod,
          labels: { "harness-remote/session": session.id },
          creationTimestamp: new Date(Date.now() - 60_000).toISOString(),
        },
      }, null, 2));
    }

    const archivedTranscript = [
      { info: { id: "ar-1", role: "user", time: { created: Date.now() - 3 * 86400000 } }, parts: [{ type: "text", text: "Migre a página de API para o novo cliente." }] },
      { info: { id: "ar-2", role: "assistant", time: { created: Date.now() - 3 * 86400000 + 5000 } }, parts: [{ type: "text", text: "Página migrada e validada com bun test." }] },
    ];
    await db`INSERT INTO harness_session_transcripts (session_id, owner_id, transcript)
      VALUES (${aliceArchived}, 'alice', ${db.json(archivedTranscript)})`;

    const convId = (id: string) => `ses_harness${id.replaceAll("-", "")}`;
    const now = Date.now();
    const aliceConv = convId(aliceRunning);
    const bobConv = convId(bobRunning);
    const state = {
      conversations: {
        [aliceConv]: {
          id: aliceConv,
          title: "Corrigir bug de login",
          working: false,
          messages: [
            { info: { id: "msg-u1", role: "user", time: { created: now - 120000 } }, parts: [{ type: "text", text: "O login falha depois de recarregar a página. Revise o log e proponha uma correção." }] },
            {
              info: { id: "msg-a1", role: "assistant", time: { created: now - 100000 }, tokens: { input: 12000, output: 900, cache: { read: 4000, write: 0 } }, model: { providerID: "mock", modelID: "mock-echo" } },
              parts: [
                { type: "text", text: "**Qual é o erro?** Envie os passos para reproduzir.\n\n- Cookie de sessão renovado no login\n- Cache invalidado no logout\n\nPlano atualizado abaixo." },
                { type: "tool", name: "bash", state: { status: "completed", title: "bun test", input: { command: "bun test" }, output: "12 pass, 0 fail", time: { start: 1000, end: 2400 } } },
                { type: "tool", name: "read", state: { status: "completed", input: { filePath: "src/session.ts" }, time: { start: 2500, end: 2700 } } },
                { type: "tool", name: "todowrite", state: { status: "completed", input: { todos: [
                  { content: "Reproduzir a falha de login", status: "completed" },
                  { content: "Corrigir a sessão expirada", status: "in_progress" },
                  { content: "Abrir o pull request", status: "pending" },
                ] } } },
                { type: "tool", name: "publish_artifact", state: { status: "completed", title: "publish_artifact", input: { slug: "dashboard-login", title: "Painel de login", kind: "html" }, output: 'Published artifact "dashboard-login" (html, version 2).', time: { start: 5300, end: 5650 } } },
              ],
            },
          ],
          permissions: [
            { id: "perm-ask", action: "shell", resources: ["git push origin harness/a1111111"] },
            { id: "perm-safe", action: "shell", resources: ["bun test"] },
            { id: "perm-danger", action: "shell", resources: ["rm -rf /"] },
          ],
          forms: [{
            id: "form-db",
            sessionID: aliceConv,
            title: "Banco",
            fields: [{
              key: "db", type: "string", title: "Banco", description: "Qual banco devo usar no teste?",
              options: [{ label: "Postgres", value: "postgres" }, { label: "SQLite", value: "sqlite" }],
            }],
          }],
        },
        [bobConv]: {
          id: bobConv,
          title: "Sessão do Bob",
          working: false,
          messages: [
            { info: { id: "bob-1", role: "user", time: { created: now - 60000 } }, parts: [{ type: "text", text: "Conteúdo privado do Bob." }] },
            { info: { id: "bob-2", role: "assistant", time: { created: now - 50000 } }, parts: [{ type: "text", text: "Resposta privada do Bob." }] },
          ],
          permissions: [],
          forms: [],
        },
      },
    };
    writeFileSync(opencodeStatePath, JSON.stringify(state, null, 2));

    const memories = [
      { owner: "alice", scope: "global", repo: null, title: "Responder em português", content: "Prefira respostas curtas em pt-BR e cite arquivos com caminho:linha.", active: true },
      { owner: "alice", scope: "repository", repo: "https://github.com/acme/site.git", title: "Site usa Bun + React", content: "Rode bun run check e CI=true bun test antes de abrir PR neste repositório.", active: true },
      { owner: "alice", scope: "global", repo: null, title: "Segredos nunca em log", content: "Nunca imprima tokens, chaves ou conteúdo de .env em respostas.", active: true },
      { owner: "alice", scope: "global", repo: null, title: "Memória pausada", content: "Conteúdo desativado que não deve ser usado.", active: false },
      { owner: "bob", scope: "global", repo: null, title: "Preferência do Bob", content: "Conteúdo do Bob.", active: true },
    ];
    for (const memory of memories) {
      await db`INSERT INTO harness_agent_memories (owner_id, scope, repository_url, title, content, active)
        VALUES (${memory.owner}, ${memory.scope}, ${memory.repo}, ${memory.title}, ${memory.content}, ${memory.active})`;
    }

    const routines = [
      { id: SEED_IDS.aliceRoutineEnabled, owner: "alice", title: "Higiene de dependências e segurança", repo: "https://github.com/acme/site.git", cron: "0 7 * * 2", enabled: true, priority: "medium", openPr: true, last: new Date(Date.now() - 2 * 3600000).toISOString(), next: new Date(Date.now() + 86400000).toISOString() },
      { id: "e2222222-2222-4222-8222-222222222222", owner: "alice", title: "Atualizar documentação desatualizada", repo: "https://github.com/acme/api.git", cron: "0 10 * * 3", enabled: false, priority: "low", openPr: true, last: new Date(Date.now() - 3 * 86400000).toISOString(), next: null },
      { id: SEED_IDS.bobRoutine, owner: "bob", title: "Rotina do Bob", repo: "https://github.com/acme/site.git", cron: "0 9 * * 1", enabled: true, priority: "high", openPr: false, last: null, next: new Date(Date.now() + 2 * 86400000).toISOString() },
    ];
    for (const routine of routines) {
      await db`INSERT INTO harness_routines
        (id, environment_id, owner_id, title, prompt, repository_url, default_branch, cron_expression, open_pr, priority, enabled, last_run_at, next_run_at, created_at, updated_at)
        VALUES (${routine.id}, ${env}, ${routine.owner}, ${routine.title}, 'Revise o repositório e proponha melhorias.', ${routine.repo},
          'main', ${routine.cron}, ${routine.openPr}, ${routine.priority}, ${routine.enabled},
          ${routine.last}, ${routine.next}, now() - interval '7 days', now() - interval '2 hours')`;
    }

    for (let i = 0; i < 20; i++) {
      const duration = 120000 + i * 5000;
      await db`INSERT INTO harness_ci_runs (repository, workflow_name, run_id, status, duration_ms, recorded_at)
        VALUES ('acme/site', ${i % 5 === 4 ? "Deploy preview" : "CI"}, ${`site-${i}`}, ${i === 7 || i === 15 ? "failure" : "success"}, ${duration}, now() - (${i + 1} * interval '3 hours'))`;
    }
    for (let i = 0; i < 8; i++) {
      await db`INSERT INTO harness_ci_runs (repository, workflow_name, run_id, status, duration_ms, recorded_at)
        VALUES ('acme/api', 'CI', ${`api-${i}`}, 'success', ${80000 + i * 7000}, now() - (${i + 1} * interval '5 hours'))`;
    }

    const goals = [
      { id: "f1111111-1111-4111-8111-111111111111", owner: "alice", repo: "acme/site", metric: "ci_p90_ms", target: 420000, window: 7, status: "met", measured: 342000 },
      { id: "f2222222-2222-4222-8222-222222222222", owner: "alice", repo: "acme/api", metric: "ci_p50_ms", target: 300000, window: 30, status: "missed", measured: 372000 },
      { id: "f3333333-3333-4333-8333-333333333333", owner: "bob", repo: "acme/site", metric: "ci_p90_ms", target: 500000, window: 7, status: null, measured: null },
    ];
    for (const goal of goals) {
      await db`INSERT INTO harness_optimization_goals
        (id, owner_id, repository, metric, target_ms, window_days, schedule_cron, enabled, last_evaluated_at, last_measured_ms, last_status)
        VALUES (${goal.id}, ${goal.owner}, ${goal.repo}, ${goal.metric}, ${goal.target}, ${goal.window}, '0 9 * * 1', true,
          ${goal.status ? new Date(Date.now() - 3600000).toISOString() : null}, ${goal.measured}, ${goal.status})`;
    }

    await db`INSERT INTO harness_prompt_templates (owner_id, title, description, content, category)
      VALUES ('alice', 'Revisar alterações', 'Revisão focada no diff', 'Revise o diff e aponte riscos.', 'Engenharia')`;

    const auditRows = [
      { owner: "alice", action: "permission.auto", target: aliceRunning, detail: { decision: "allow", action: "shell", resource: "bun test", reason: "Comando local seguro reconhecido pelo fast-path.", source: "fast-path" } },
      { owner: "alice", action: "permission.auto", target: aliceRunning, detail: { decision: "deny", action: "shell", resource: "rm -rf /", reason: "Remoção recursiva/forçada destructive (rm -rf).", source: "fast-path" } },
      { owner: "alice", action: "permission.auto", target: aliceRunning, detail: { decision: "ask", action: "shell", resource: "git push origin harness/a1111111", reason: "Classificador automático não configurado.", source: "fail-closed" } },
      { owner: "alice", action: "pr.review", target: "https://github.com/acme/site/pull/42", detail: { verdict: "comment", findings: 1, blockers: 0, warnings: 1, suggestions: 0 } },
      { owner: "alice", action: "pr.approval", target: "https://github.com/acme/site/pull/42", detail: { decision: "comment", approved: false, autoApprove: true, validationStatus: "pending", reasons: ["Validation has not passed yet."] } },
      { owner: "bob", action: "session.create", target: bobRunning, detail: { repository: "https://github.com/acme/site.git" } },
    ];
    for (const row of auditRows) {
      await db`INSERT INTO harness_audit_log (owner_id, action, target, detail)
        VALUES (${row.owner}, ${row.action}, ${row.target}, ${db.json(row.detail)})`;
    }
  } finally {
    await db.close();
  }
}

const dashboardV1 = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#f5f4ed;color:#1f1e1b;font-family:system-ui,sans-serif}h1{margin:0 0 8px;font-size:26px}p{margin:0;color:#63615a}</style></head><body><h1>Painel de login v1</h1><p>Versão inicial com taxa de sucesso de 81%.</p></body></html>`;
const dashboardV2 = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>body{margin:0;padding:22px;background:#f5f4ed;color:#1f1e1b;font-family:system-ui,sans-serif}h1{margin:0 0 6px;font-size:26px}p{margin:0 0 14px;color:#63615a;font-size:14px}button{min-height:38px;padding:8px 14px;border:1px solid #b8502d;border-radius:9px;background:#b8502d;color:#fff;font-weight:650;cursor:pointer}#details{margin-top:12px;padding:12px;border:1px solid #e6e3d8;border-radius:12px;background:#fbfaf6;font-size:13px}</style></head><body><h1>Painel de login v2</h1><p>Métricas da correção: 93% de sucesso e 128 ms de latência.</p><button id="toggle" type="button">Ver detalhes</button><div id="details" hidden>Cache de sessão invalidado no logout.</div><script>document.getElementById("toggle").onclick=function(){var d=document.getElementById("details");d.hidden=!d.hidden;this.textContent=d.hidden?"Ver detalhes":"Ocultar detalhes";};</script></body></html>`;
const cspProbe = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>CSP probe</title></head><body><h1>CSP probe</h1><p id="result">pending</p><script>
document.documentElement.dataset.inline = "ran";
fetch("https://example.com/qa-leak").then(function(){document.getElementById("result").textContent="network-allowed";}).catch(function(){document.getElementById("result").textContent="network-blocked";});
</script></body></html>`;

/** Publishes the artifact showcase through the manager's HMAC endpoint (same path the MCP tool uses). */
export async function publishSeedArtifacts(options: { baseUrl: string; secret: string; sessionId: string }): Promise<void> {
  const token = callbackToken(options.secret, options.sessionId);
  const publish = async (artifact: Record<string, unknown>) => {
    const response = await fetch(`${options.baseUrl}/internal/sessions/${options.sessionId}/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(artifact),
    });
    if (response.status !== 201) throw new Error(`seed artifact ${String(artifact.slug)} failed with HTTP ${response.status}: ${await response.text()}`);
  };
  await publish({ slug: "dashboard-login", title: "Painel de login", kind: "html", content: dashboardV1, description: "Dashboard interativo com métricas da correção de sessão", summary: "Primeira versão do painel" });
  await publish({ slug: "dashboard-login", title: "Painel de login", kind: "html", content: dashboardV2, description: "Dashboard interativo com métricas da correção de sessão", summary: "Adiciona detalhes expansíveis" });
  await publish({ slug: "spec-login", title: "Especificação de login", kind: "markdown", content: "# Especificação de login\n\n- Cookie de sessão renovado\n- Cache invalidado no logout\n\n| Campo | Estado |\n| --- | --- |\n| Testes | Passaram |\n| Revisão | Aprovada |", description: "Critérios de aceite", summary: "Spec revisada" });
  await publish({ slug: "arquitetura-auth", title: "Arquitetura de autenticação", kind: "mermaid", content: "flowchart TD\n  Browser[Browser] --> Edge[Edge TLS]\n  Edge --> API[API de sessão]\n  API --> DB[(PostgreSQL)]", description: "Fluxo do browser ao banco", summary: "Fluxograma de autenticação" });
  await publish({ slug: "latencia-ci", title: "Latência de CI (7 dias)", kind: "chart", content: JSON.stringify({ type: "bar", labels: ["Seg", "Ter", "Qua", "Qui", "Sex"], values: [42, 38, 51, 44, 36] }), description: "Segundos médios por dia", summary: "Barras de latência diária" });
  await publish({ slug: "csp-probe", title: "CSP probe", kind: "html", content: cspProbe, description: "Probe de rede externa no sandbox", summary: "Testa CSP connect-src none" });
}
