// MCP stdio server that gives the OpenCode agent four tools: create_pull_request, publish_artifact, request_secret and delegate_task.
// The agent never holds Git credentials; this asks the Harness manager, which stops the
// session, pushes the branch and opens the PR once the current turn has ended. Artifacts
// are validated and stored by the manager, never read back from the pod on page load.
// A requested secret is typed by the person in the web app and never passes through this process.
// A delegated task becomes a bounded child session whose result is delivered back to this conversation.
// No dependencies: it runs with the runner image's bun and speaks newline-delimited JSON-RPC.

import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, posix, resolve, sep } from "node:path";

type Json = Record<string, unknown>;
type Env = Record<string, string | undefined>;
type Git = (args: string[]) => Promise<{ code: number; out: string }>;
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ARTIFACT_KINDS = ["html", "svg", "markdown", "mermaid", "react", "code", "json", "chart"] as const;
const ARTIFACT_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const ARTIFACT_ROOT = ".harness/artifacts";

const TOOL = {
  name: "create_pull_request",
  description: [
    "Open a pull request (merge request) for the work done in this session.",
    "Call it once the work is committed on the session branch and you have nothing left to change.",
    "The workspace must be clean and have at least one commit beyond the default branch; otherwise the call fails and tells you what to fix.",
    "After a successful call, finish your reply with a short summary of the change: the session is stopped, the branch is pushed and the PR is opened automatically right after this turn ends.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: 256, description: "Pull request title: imperative, under 72 characters when possible." },
      body: { type: "string", maxLength: 8000, description: "Markdown description: what changed, why, and how it was verified." },
    },
    required: ["title"],
    additionalProperties: false,
  },
};

const ARTIFACT_TOOL = {
  name: "publish_artifact",
  description: [
    "Publish a versioned, sandboxed artifact for this session (HTML, SVG, Markdown, Mermaid, React/JSX, code, JSON or chart data).",
    "Pass the content inline or point to a file inside .harness/artifacts/ in the workspace (exactly one of content or filePath).",
    "Publishing the same slug again creates a new immutable version; previous versions stay available in the Artifacts panel.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$", description: "Stable identifier for this artifact in the session." },
      title: { type: "string", maxLength: 120, description: "Human title; defaults to the slug." },
      kind: { type: "string", enum: [...ARTIFACT_KINDS], description: "Artifact kind used by the sandboxed renderer." },
      content: { type: "string", description: "Inline artifact content, up to 512 KiB." },
      filePath: { type: "string", description: "Path relative to the workspace, confined to .harness/artifacts/ (use instead of content)." },
      language: { type: "string", maxLength: 40, description: "Optional code language for code/react artifacts." },
      description: { type: "string", maxLength: 1000, description: "Optional short description shown under the title." },
      summary: { type: "string", maxLength: 500, description: "Optional one-line version summary." },
    },
    required: ["slug", "kind"],
    additionalProperties: false,
  },
};

const SECRET_TOOL = {
  name: "request_secret",
  description: [
    "Ask the person for a credential this task needs (API key, token, password), by environment variable name.",
    "They type the value in a private form; never ask for a secret in the conversation and never pass a value here.",
    "The call returns at once. End your turn if you cannot continue without it: a message tells you when the variable is available to your shell commands or was declined.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$", description: "Environment variable that will hold the secret, such as STRIPE_API_KEY." },
      reason: { type: "string", maxLength: 500, description: "What it is for and which permissions it needs, in the person's language." },
    },
    required: ["name", "reason"],
    additionalProperties: false,
  },
};

const DELEGATE_TOOL = {
  name: "delegate_task",
  description: [
    "Delegate one bounded subtask to a child session in the same cluster and continue your own work.",
    "The child session starts with its own workspace and receives the task prompt; when it finishes (or fails), the result is delivered back to this conversation and shown in the Delegated panel.",
    "Depth and concurrency are limited by the manager capacity; the call returns at once with the child session id and title.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: 100, description: "Short child session title (defaults to the task preview)." },
      task: { type: "string", description: "Self-contained task for the child agent, up to 3000 characters." },
      inheritRepository: { type: "boolean", description: "Clone the parent's repository and branch base (default true)." },
    },
    required: ["task"],
    additionalProperties: false,
  },
};

const text = (value: string, isError = false): ToolResult => ({ content: [{ type: "text", text: value }], ...(isError ? { isError } : {}) });

export async function createPullRequest(args: Json, env: Env, git: Git, send: typeof fetch = fetch): Promise<ToolResult> {
  const title = typeof args.title === "string" ? args.title.trim() : "";
  const body = typeof args.body === "string" ? args.body : "";
  if (!title || title.length > 256 || body.length > 8000) return text("Provide a title (up to 256 characters) and a body (up to 8000 characters).", true);
  const { HARNESS_SESSION_ID: id, HARNESS_CALLBACK_URL: url, HARNESS_CALLBACK_TOKEN: token, HARNESS_WORK_BRANCH: branch, HARNESS_DEFAULT_BRANCH: base } = env;
  if (!id || !url || !token || !branch || !base) return text("Opening pull requests from the agent is not available in this environment.", true);

  const current = await git(["branch", "--show-current"]);
  if (current.out.trim() !== branch) return text(`The workspace is on "${current.out.trim() || "a detached HEAD"}" but the session branch is "${branch}". Switch to it and commit your work there.`, true);
  const dirty = await git(["status", "--porcelain", "--untracked-files=all"]);
  if (dirty.out.trim()) return text(`There are uncommitted changes. Commit them (or remove them) first:\n${dirty.out.trim().split("\n").slice(0, 20).join("\n")}`, true);
  const known = await git(["rev-parse", "--verify", "--quiet", `origin/${base}^{commit}`]);
  if (known.code === 0) {
    const ahead = await git(["rev-list", "--count", `origin/${base}..HEAD`]);
    if (ahead.code === 0 && Number(ahead.out.trim()) === 0) return text(`There are no commits beyond ${base}. Commit the session changes before opening a pull request.`, true);
  }

  let response: Response;
  try {
    response = await send(`${url.replace(/\/+$/, "")}/internal/sessions/${encodeURIComponent(id)}/pull-request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { return text("Could not reach the Harness manager. Try again in a moment.", true); }
  if (response.status === 202) {
    return text(`Pull request "${title}" queued. Do not run further tools: reply with a short summary of the change. After this turn ends the session is stopped, "${branch}" is pushed and the pull request against ${base} is opened automatically.`);
  }
  const detail = await response.json().then((value: Json) => typeof value.error === "string" ? value.error : "", () => "");
  return text(`The pull request was not queued (HTTP ${response.status})${detail ? `: ${detail}` : "."}`, true);
}

function optionalString(args: Json, key: string, max: number): { ok: true; value: string } | { ok: false } {
  const raw = args[key];
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string" || raw.length > max) return { ok: false };
  return { ok: true, value: raw.trim() };
}

async function readArtifactFile(filePath: string, workspace: string): Promise<{ ok: true; content: string } | { ok: false; error: string }> {
  if (!filePath || filePath.includes("\u0000") || filePath.includes("\\") || isAbsolute(filePath)) {
    return { ok: false, error: "filePath must be a relative path inside .harness/artifacts/." };
  }
  const normalized = posix.normalize(filePath);
  if (!normalized.startsWith(`${ARTIFACT_ROOT}/`) || normalized.split("/").includes("..")) {
    return { ok: false, error: "filePath must stay inside .harness/artifacts/." };
  }
  const root = resolve(workspace, ARTIFACT_ROOT);
  const target = resolve(workspace, normalized);
  if (!target.startsWith(root + sep)) return { ok: false, error: "filePath must stay inside .harness/artifacts/." };
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) return { ok: false, error: "Artifact path must be a regular file inside .harness/artifacts/." };
    if (info.size > MAX_ARTIFACT_BYTES) return { ok: false, error: "Artifact file exceeds 512 KiB." };
    const rootInfo = await lstat(root);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      return { ok: false, error: "Artifact directory must be a real directory inside the workspace." };
    }
    const realWorkspace = await realpath(workspace);
    const realRoot = await realpath(root);
    if (realRoot !== resolve(realWorkspace, ARTIFACT_ROOT)) {
      return { ok: false, error: "Artifact path escapes .harness/artifacts/." };
    }
    const realTarget = await realpath(target);
    if (!realTarget.startsWith(realRoot + sep)) return { ok: false, error: "Artifact path escapes .harness/artifacts/." };
    const realInfo = await stat(realTarget);
    if (!realInfo.isFile() || realInfo.size > MAX_ARTIFACT_BYTES) return { ok: false, error: "Artifact file exceeds 512 KiB." };
    const content = await readFile(realTarget, "utf8");
    if (content.includes("\u0000")) return { ok: false, error: "Artifact content contains invalid characters." };
    if (Buffer.byteLength(content, "utf8") > MAX_ARTIFACT_BYTES) return { ok: false, error: "Artifact content exceeds 512 KiB." };
    return { ok: true, content };
  } catch {
    return { ok: false, error: "Artifact file was not found inside .harness/artifacts/." };
  }
}

export async function publishArtifact(
  args: Json,
  env: Env,
  send: typeof fetch = fetch,
  workspace = process.cwd(),
): Promise<ToolResult> {
  const slug = typeof args.slug === "string" ? args.slug.trim() : "";
  const kind = typeof args.kind === "string" ? args.kind.trim() : "";
  if (!ARTIFACT_SLUG.test(slug)) return text("Provide a slug matching ^[a-z0-9][a-z0-9-]{0,63}$.", true);
  if (!(ARTIFACT_KINDS as readonly string[]).includes(kind)) return text(`Kind must be one of: ${ARTIFACT_KINDS.join(", ")}.`, true);
  const titleInput = optionalString(args, "title", 120);
  const language = optionalString(args, "language", 40);
  const description = optionalString(args, "description", 1000);
  const summary = optionalString(args, "summary", 500);
  if (!titleInput.ok || !language.ok || !description.ok || !summary.ok) return text("Artifact title, language, description or summary is invalid.", true);
  const title = titleInput.value || slug;

  const hasContent = args.content !== undefined && args.content !== null;
  const rawPath = args.filePath ?? args.path;
  const hasPath = rawPath !== undefined && rawPath !== null && rawPath !== "";
  if (hasContent === hasPath) return text("Provide exactly one of content or filePath.", true);
  let content = "";
  if (hasContent) {
    if (typeof args.content !== "string") return text("content must be a string.", true);
    content = args.content;
  } else {
    if (typeof rawPath !== "string") return text("filePath must be a string.", true);
    const file = await readArtifactFile(rawPath.trim(), workspace);
    if (!file.ok) return text(file.error, true);
    content = file.content;
  }
  if (content.includes("\u0000")) return text("Artifact content contains invalid characters.", true);
  if (Buffer.byteLength(content, "utf8") > MAX_ARTIFACT_BYTES) return text("Artifact content exceeds 512 KiB.", true);
  if (kind === "json" || kind === "chart") {
    try { JSON.parse(content); } catch { return text("Artifact content is not valid JSON.", true); }
  }

  const { HARNESS_SESSION_ID: id, HARNESS_CALLBACK_URL: url, HARNESS_CALLBACK_TOKEN: token } = env;
  if (!id || !url || !token) return text("Publishing artifacts from the agent is not available in this environment.", true);
  const payload: Json = { slug, kind, title, content };
  if (language.value) payload.language = language.value;
  if (description.value) payload.description = description.value;
  if (summary.value) payload.summary = summary.value;

  let response: Response;
  try {
    response = await send(`${url.replace(/\/+$/, "")}/internal/sessions/${encodeURIComponent(id)}/artifacts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { return text("Could not reach the Harness manager. Try again in a moment.", true); }
  if (response.ok) {
    const result = await response.json().catch(() => ({})) as Json;
    const version = typeof result.version === "number" ? result.version : 1;
    const publishedSlug = typeof result.slug === "string" ? result.slug : slug;
    return text(`Published artifact "${publishedSlug}" (${kind}, version ${version}). It is available in the session Artifacts panel.`);
  }
  const detail = await response.json().then((value: Json) => typeof value.error === "string" ? value.error : "", () => "");
  return text(`The artifact was not published (HTTP ${response.status})${detail ? `: ${detail}` : "."}`, true);
}

export async function requestSecret(args: Json, env: Env, send: typeof fetch = fetch): Promise<ToolResult> {
  const name = typeof args.name === "string" ? args.name.trim() : "";
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return text("Provide a valid environment variable name, such as STRIPE_API_KEY.", true);
  if (!reason || reason.length > 500) return text("Provide a reason (up to 500 characters) so the person knows what the secret is for.", true);
  const { HARNESS_SESSION_ID: id, HARNESS_CALLBACK_URL: url, HARNESS_CALLBACK_TOKEN: token } = env;
  if (!id || !url || !token) return text("Requesting secrets from the agent is not available in this environment. Ask the person to add the variable in Ambiente and resume the session.", true);
  let response: Response;
  try {
    response = await send(`${url.replace(/\/+$/, "")}/internal/sessions/${encodeURIComponent(id)}/secret-request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, reason }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { return text("Could not reach the Harness manager. Try again in a moment.", true); }
  if (response.status === 202) {
    return text(`The person was asked for ${name}. Continue with what does not need it, or end your turn now. You will receive a message once $${name} is available or was declined.`);
  }
  const detail = await response.json().then((value: Json) => typeof value.error === "string" ? value.error : "", () => "");
  return text(`The secret was not requested (HTTP ${response.status})${detail ? `: ${detail}` : "."}`, true);
}

export async function delegateTask(args: Json, env: Env, send: typeof fetch = fetch): Promise<ToolResult> {
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (!task || task.length > 3000) return text("Provide a task for the child session (up to 3000 characters).", true);
  const titleInput = optionalString(args, "title", 100);
  if (!titleInput.ok) return text("The child title must be a string of up to 100 characters.", true);
  if (args.inheritRepository !== undefined && typeof args.inheritRepository !== "boolean") {
    return text("inheritRepository must be a boolean.", true);
  }
  const { HARNESS_SESSION_ID: id, HARNESS_CALLBACK_URL: url, HARNESS_CALLBACK_TOKEN: token } = env;
  if (!id || !url || !token) return text("Delegating tasks from the agent is not available in this environment.", true);
  const payload: Json = { task };
  if (titleInput.value) payload.title = titleInput.value;
  if (typeof args.inheritRepository === "boolean") payload.inheritRepository = args.inheritRepository;
  let response: Response;
  try {
    response = await send(`${url.replace(/\/+$/, "")}/internal/sessions/${encodeURIComponent(id)}/delegate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch { return text("Could not reach the Harness manager. Try again in a moment.", true); }
  if (response.status === 202) {
    const child = await response.json().catch(() => ({})) as Json;
    const childId = typeof child.id === "string" ? child.id : "";
    const childTitle = typeof child.title === "string" ? child.title : titleInput.value || "Subtarefa";
    return text(`Delegated "${childTitle}" to child session ${childId}. Continue your own work; the result will be delivered to this conversation when the child finishes.`);
  }
  const detail = await response.json().then((value: Json) => typeof value.error === "string" ? value.error : "", () => "");
  return text(`The task was not delegated (HTTP ${response.status})${detail ? `: ${detail}` : "."}`, true);
}

const gitInWorkspace: Git = async args => {
  const child = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, out };
};

export async function handle(message: Json, env: Env, git: Git, send: typeof fetch = fetch, workspace = process.cwd()): Promise<Json | undefined> {
  const { id, method, params } = message as { id?: string | number; method?: string; params?: Json };
  if (id === undefined) return undefined; // notifications need no reply
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const failure = (code: number, error: string) => ({ jsonrpc: "2.0", id, error: { code, message: error } });
  if (method === "initialize") {
    return reply({ protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "harness", version: "1.0.0" } });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: [TOOL, ARTIFACT_TOOL, SECRET_TOOL, DELEGATE_TOOL] });
  if (method === "tools/call") {
    const name = params?.name;
    if (name !== TOOL.name && name !== ARTIFACT_TOOL.name && name !== SECRET_TOOL.name && name !== DELEGATE_TOOL.name) return failure(-32602, `Unknown tool: ${String(name)}`);
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments as Json : {};
    if (name === SECRET_TOOL.name) return reply(await requestSecret(args, env, send));
    if (name === DELEGATE_TOOL.name) return reply(await delegateTask(args, env, send));
    return reply(name === TOOL.name ? await createPullRequest(args, env, git, send) : await publishArtifact(args, env, send, workspace));
  }
  return failure(-32601, `Method not found: ${String(method)}`);
}

if (import.meta.main) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream() as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: Json;
      try { message = JSON.parse(line) as Json; } catch { continue; }
      const reply = await handle(message, process.env, gitInWorkspace);
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  }
}
