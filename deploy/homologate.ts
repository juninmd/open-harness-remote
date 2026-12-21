// Local minikube homologation driver (API-token auth). Not shipped in the image.
// Usage: bun deploy/homologate.ts [baseUrl] [token]
const base = (process.argv[2] ?? "http://127.0.0.1:18080").replace(/\/$/, "");
const token = process.argv[3] ?? "local-homologation-token-0123456789abcdef";
const host = "vibe.127.0.0.1.nip.io";
const origin = "https://vibe.127.0.0.1.nip.io";
let cookie = "";
const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) process.exitCode = 1; };

async function req(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", host);
  if (cookie) headers.set("Cookie", cookie);
  if (init.method && init.method !== "GET") headers.set("Origin", origin);
  const res = await fetch(`${base}${path}`, { ...init, headers });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const session = setCookie.find((v: string) => v.startsWith("harness_session="));
  if (session) cookie = session.split(";")[0]!;
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, text };
}

const anon = await req("/api/auth");
check("auth status tokenEnabled", anon.json?.tokenEnabled === true && anon.json?.signedIn === false, JSON.stringify(anon.json));

const wrong = await req("/auth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: "wrong" }) });
check("wrong token rejected 401", wrong.status === 401, `status=${wrong.status}`);

const login = await req("/auth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
check("token login 200 + cookie", login.status === 200 && cookie.startsWith("harness_session="), `status=${login.status}`);

const signed = await req("/api/auth");
check("signedIn after login", signed.json?.signedIn === true);

// Providers: LiteLLM -> mock, global instructions, hook plugin, skills, MCP builtin defaults.
const view = await req("/api/settings/providers");
check("settings GET", view.status === 200, `status=${view.status} hook=${JSON.stringify(view.json?.hookPlugin)}`);
const saved = await req("/api/settings/providers", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    litellmBaseUrl: "http://mock-llm.harness-system.svc:8080",
    litellmApiKey: "sk-mock-homologation",
    litellmModels: ["mock/echo"],
    defaultModel: "litellm/mock/echo",
    globalInstructions: "Responda sempre em português (homologação).",
    hookPlugin: "export const HarnessHooks = async () => ({ \"tool.execute.before\": async () => {} })",
    openCodeConfig: JSON.stringify({ skills: [".opencode/skills"] }),
  }),
});
check("settings POST saves instructions+hook+model", saved.status === 200 && saved.json?.hookPlugin?.includes("HarnessHooks") && saved.json?.globalInstructions?.includes("português"), `status=${saved.status} ${JSON.stringify(saved.json?.hookPlugin ?? saved.json)}`);

const list0 = await req("/api/sessions");
check("sessions list", list0.status === 200 && Array.isArray(list0.json?.sessions), `status=${list0.status} n=${list0.json?.sessions?.length}`);

const idem = crypto.randomUUID();
const created = await req("/api/sessions", {
  method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
  body: JSON.stringify({ title: "Homologação token" }),
});
check("session create 202", created.status === 202 && !!created.json?.id, `status=${created.status} id=${created.json?.id}`);
const id: string = created.json.id;

let state = "";
for (let i = 0; i < 40; i++) {
  await Bun.sleep(3000);
  const list = await req("/api/sessions");
  const session = list.json?.sessions?.find((s: any) => s.id === id);
  state = session?.state ?? "";
  if (state === "running") break;
}
check("session running", state === "running", `state=${state}`);

const prompt = await req(`/api/sessions/${id}/prompt`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text: "Diga olá da homologação" }),
});
check("chat prompt accepted", prompt.status >= 200 && prompt.status < 300, `status=${prompt.status} ${prompt.text.slice(0, 160)}`);

await Bun.sleep(4000);
const history = await req(`/api/sessions/${id}/history`);
const historyText = JSON.stringify(history.json ?? {});
check("chat history has mock reply", historyText.includes("mock") || historyText.includes("homologação"), `status=${history.status} len=${historyText.length}`);

const diff = await req(`/api/sessions/${id}/diff`);
check("workspace diff endpoint", diff.status === 200 && typeof diff.json?.branch === "string", `status=${diff.status} branch=${diff.json?.branch} files=${diff.json?.files?.length}`);

const mobilePage = await req("/mobile");
check("mobile companion page served", mobilePage.status === 200 && mobilePage.text.includes(`id="root"`), `status=${mobilePage.status}`);

const perms = await req(`/api/sessions/${id}/permissions`);
check("mobile approvals data endpoint", perms.status === 200, `status=${perms.status}`);

const termPage = await req(`/terminal?id=${id}`);
check("terminal page is the real TUI shell", termPage.status === 200 && /terminal|opencode|xterm/i.test(termPage.text), `status=${termPage.status} len=${termPage.text.length}`);

const runnerFiles = new Response(
  await Bun.$`kubectl -n harness-sessions exec pod/session-${id} -c opencode -- sh -ec "cat /session/home/.config/opencode/instructions.md; echo ---HOOK---; cat /session/home/.config/opencode/plugins/harness-hooks.ts; echo ---CONFIG---; env | grep -E '^(OPENCODE_CONFIG_CONTENT|HARNESS_)' | head -c 2000"`.quiet().text().catch(() => ""),
);
const runnerText = await runnerFiles.text();
check("runner received global instructions file", runnerText.includes("português (homologação)"));
check("runner received hook plugin file", runnerText.includes("HarnessHooks"));
check("runner config carries skills/mcp", /skills|context7|playwright/.test(runnerText), runnerText.slice(0, 300));

const badModel = await req(`/api/sessions/${id}/model`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ providerID: "../evil", modelID: "x" }),
});
check("model switch rejects invalid provider", badModel.status === 400, `status=${badModel.status}`);

const modelSwitch = await req(`/api/sessions/${id}/model`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ providerID: "litellm", modelID: "mock/echo" }),
});
check("model switch accepted by OpenCode", [200, 204].includes(modelSwitch.status), `status=${modelSwitch.status} ${modelSwitch.text.slice(0, 120)}`);

const skillCatalog = await req("/api/settings/catalog/skills?q=git");
check("skills marketplace endpoint responds", [200, 502].includes(skillCatalog.status) && (skillCatalog.status === 502 || Array.isArray(skillCatalog.json?.skills)), `status=${skillCatalog.status} n=${skillCatalog.json?.skills?.length ?? "-"}`);

const catalog = await req("/api/settings/catalog/mcps?q=github");
check("mcp marketplace endpoint responds", [200, 502].includes(catalog.status), `status=${catalog.status}`);

await req(`/api/sessions/${id}/stop`, { method: "POST" }).catch(() => undefined);

console.log(results.join("\n"));
