// MCP stdio server that gives the OpenCode agent one tool: create_pull_request.
// The agent never holds Git credentials; this asks the Harness manager, which stops the
// session, pushes the branch and opens the PR once the current turn has ended.
// No dependencies: it runs with the runner image's bun and speaks newline-delimited JSON-RPC.

type Json = Record<string, unknown>;
type Env = Record<string, string | undefined>;
type Git = (args: string[]) => Promise<{ code: number; out: string }>;
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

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

const gitInWorkspace: Git = async args => {
  const child = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, out };
};

export async function handle(message: Json, env: Env, git: Git, send: typeof fetch = fetch): Promise<Json | undefined> {
  const { id, method, params } = message as { id?: string | number; method?: string; params?: Json };
  if (id === undefined) return undefined; // notifications need no reply
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const failure = (code: number, error: string) => ({ jsonrpc: "2.0", id, error: { code, message: error } });
  if (method === "initialize") {
    return reply({ protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "harness", version: "1.0.0" } });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: [TOOL] });
  if (method === "tools/call") {
    if (params?.name !== TOOL.name) return failure(-32602, `Unknown tool: ${String(params?.name)}`);
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments as Json : {};
    return reply(await createPullRequest(args, env, git, send));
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
