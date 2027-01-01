import { applyPlacement, type Placement } from "./placement";
import { parseRunnerConfig, type RunnerConfig } from "./runner-config";
import type { Executor } from "./sessions";
import { conversationId } from "./opencode";
import { parseOpenCodeVersion } from "./opencode-doctor";
import { SKILL_CLONE_SCRIPT } from "./skill-sources";
import { parseListeningPorts } from "./ports";
import { CONFIG_DIR, GLOBAL_INSTRUCTIONS_FILE, HOOK_PLUGIN_FILE } from "./opencode-config";
import { captureCheckpointScript, CheckpointConflict, isBaseHead, isCommitId, parseCheckpointOutput, restoreCheckpointScript, turnDiffScript, type Checkpoint } from "./checkpoints";
import { ATTACHMENT_DIR, buildAttachmentWriteScript, type AttachmentKind } from "./attachments";
import { redactSecrets } from "./utils/secret-redactor";
import { VSCODE_PORT, vscodeLaunchScript, vscodeStopScript } from "./vscode";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { POD_HOOK_GUARD_DIR, hookGuardEnv } from "./hook-guard";
import { isValidationRunResult, parseValidationPodLogs, type ValidationRunResult } from "./validation";
import { buildEgressNetworkPolicy, defaultHostLookup, egressPolicyName, resolveEgressRules, type EgressRule, type EgressSyncStatus, type HostLookup } from "./environment-settings";

type ContainerState = {
  waiting?: { reason?: string; message?: string };
  terminated?: { reason?: string; message?: string; exitCode?: number };
};
type ContainerStatus = { state?: ContainerState; lastState?: ContainerState; restartCount?: number };
type Resource = {
  metadata: {
    uid: string;
    labels?: Record<string, string>;
    deletionTimestamp?: string;
    creationTimestamp?: string;
  };
  status?: {
    phase?: string;
    conditions?: { type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }[];
    initContainerStatuses?: ContainerStatus[];
    containerStatuses?: ContainerStatus[];
  };
};

const ownerLabel = "harness-remote/session";
const volumeMounts = [{ name: "session", mountPath: "/session" }];
const authMount = { name: "auth", mountPath: "/run/harness-auth" };
const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const validationScript = "/opt/harness/deploy/validate-workspace.ts";
const sanitizedRunnerPath = "/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin";
const baselineInitCommand = [
  `if [ ! -f /session/.harness/baseline.json ] && [ -f ${validationScript} ] && [ -d /session/workspace ]; then`,
  "  mkdir -p /session/.harness;",
  `  (cd /session/workspace && env -i PATH=${sanitizedRunnerPath} HOME=/session/home CI=true HARNESS_VALIDATION_MODE=baseline HARNESS_VALIDATION_OUTPUT=/session/.harness/baseline.json bun ${validationScript} >/session/.harness/baseline.log 2>&1) || true;`,
  "fi",
].join(" ");
const podHookGuardEnv = Object.entries(hookGuardEnv({}, POD_HOOK_GUARD_DIR)).map(([name, value]) => ({ name, value }));

const CONVERSATION_ENVIRONMENT_SCRIPT = `
const { readFileSync } = require("node:fs");
const inherited = Object.fromEntries(readFileSync("/proc/self/environ", "utf8").split("\\0").filter(Boolean)
  .map(entry => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)])
  .filter(([name]) => !["PWD", "OLDPWD", "SHLVL", "_"].includes(name)));
const variables = { ...inherited, ...await Bun.stdin.json() };
const password = readFileSync("/run/harness-auth/server-password", "utf8").trim();
// Bun sends even loopback requests through a configured proxy; this one carries credentials.
for (const name of Object.keys(process.env)) if (/_proxy$/i.test(name)) delete process.env[name];
const response = await fetch(process.argv.at(-1), {
  method: "PUT",
  headers: { Authorization: "Basic " + btoa("opencode:" + password), "Content-Type": "application/json" },
  body: JSON.stringify({ variables }),
  signal: AbortSignal.timeout(10000),
});
console.log(response.status);
`;

/** What the publishing pod answers when the branch has nothing new. */
export const NO_COMMITS_MESSAGE = "Commit the session changes before opening a pull request.";

export type WorkspaceDiffFile = {
  path: string;
  additions: number;
  deletions: number;
  diff: string;
  status?: "added" | "modified" | "deleted" | "renamed";
};
export type WorkspaceDiff = {
  branch: string;
  status: string;
  stat: string;
  files: WorkspaceDiffFile[];
  untracked: { path: string; content: string }[];
};

/**
 * `diff --git a/<path> b/<path>` repeats the same path unless the file was renamed, so a path with spaces is
 * recovered from the length of the line. A rename is corrected by its `rename to` line.
 */
function diffHeaderPath(line: string): string {
  const paths = line.slice("diff --git ".length);
  const half = (paths.length - 1) / 2;
  const left = paths.slice(0, half);
  const right = paths.slice(half + 1);
  if (left.startsWith("a/") && right.startsWith("b/") && left.slice(2) === right.slice(2)) return right.slice(2);
  return / "?b\/(.+?)"?$/.exec(paths)?.[1] ?? "workspace";
}

/** Prints the sections read by parseWorkspaceDiff. `core.quotePath=false` keeps accented file names readable. */
export function workspaceDiffScript(root = "/session/workspace"): string {
  return [
    `set -eu; cd ${shellQuote(root)}`,
    "g() { git -c core.quotePath=false \"$@\"; }",
    "printf '%s\\n' '---BRANCH---'; g branch --show-current",
    "printf '%s\\n' '---STATUS---'; g status --short --branch",
    "printf '%s\\n' '---STAT---'; if g rev-parse --verify HEAD >/dev/null 2>&1; then g diff --stat HEAD -- . || true; else g diff --stat -- . || true; fi",
    "printf '%s\\n' '---DIFF---'; if g rev-parse --verify HEAD >/dev/null 2>&1; then g diff HEAD -- . | head -c 200000 || true; else g diff -- . | head -c 200000 || true; fi",
    "printf '%s\\n' '---UNTRACKED---'; g ls-files --others --exclude-standard | while IFS= read -r file; do [ -f \"$file\" ] || continue; size=$(wc -c < \"$file\" | tr -d ' '); [ \"$size\" -le 65536 ] || continue; grep -Iq . \"$file\" || continue; printf '__FILE__%s\\n' \"$file\"; cat \"$file\"; printf '\\n__ENDFILE__\\n'; done",
  ].join("\n");
}

export function parseWorkspaceDiff(output: string): WorkspaceDiff {
  const lines = output.split("\n");
  const sections = new Map<string, string[]>();
  let current = "branch";
  sections.set(current, []);
  for (const line of lines) {
    if (line === "---BRANCH---" || line === "---STATUS---" || line === "---STAT---" || line === "---DIFF---" || line === "---UNTRACKED---") {
      current = line.slice(3, -3).toLowerCase();
      sections.set(current, []);
      continue;
    }
    sections.get(current)?.push(line);
  }
  const section = (name: string) => (sections.get(name) ?? []).join("\n").trim();
  const diffText = section("diff");
  const files: WorkspaceDiffFile[] = [];
  let file: WorkspaceDiffFile | undefined;
  let inHunk = false;
  for (const line of diffText ? diffText.split("\n") : []) {
    if (line.startsWith("diff --git ")) {
      file = { path: diffHeaderPath(line), additions: 0, deletions: 0, diff: line, status: "modified" };
      inHunk = false;
      files.push(file);
      continue;
    }
    if (!file) continue;
    file.diff += `\n${line}`;
    if (line.startsWith("@@")) inHunk = true;
    else if (inHunk) {
      if (line.startsWith("+")) file.additions += 1;
      else if (line.startsWith("-")) file.deletions += 1;
    } else if (line.startsWith("new file mode ")) file.status = "added";
    else if (line.startsWith("deleted file mode ")) file.status = "deleted";
    else if (line.startsWith("rename to ")) {
      file.status = "renamed";
      file.path = line.slice("rename to ".length);
    }
  }
  const untrackedText = section("untracked");
  const untracked: { path: string; content: string }[] = [];
  if (untrackedText) {
    for (const match of untrackedText.matchAll(/__FILE__(.+)\n([\s\S]*?)(?:\n__ENDFILE__|$)/g)) {
      untracked.push({ path: match[1]!.trim(), content: match[2] ?? "" });
    }
  }
  return {
    branch: section("branch").split("\n")[0]?.trim() ?? "",
    status: section("status"),
    stat: section("stat"),
    files,
    untracked,
  };
}

export class Kubernetes implements Executor {
  private readonly previewForwards = new Map<string, { process: ReturnType<typeof Bun.spawn>; localPort: number; uid: string; lastUsed: number; connections: number }>();
  private readonly previewStarting = new Map<string, Promise<{ host: string; port: number }>>();
  /** Executor password per `id:uid`; a replaced pod has a new uid, so a stale entry is never reused. */
  private readonly executorPasswords = new Map<string, string>();
  private readonly executorProxyPasswords = new Map<string, string>();
  private readonly executorPasswordInFlight = new Map<string, Promise<string>>();
  private readonly executorProxyPasswordInFlight = new Map<string, Promise<string>>();
  /** `callback` lets the in-pod agent tool ask this manager for a pull request (see deploy/harness-mcp.ts). */
  constructor(private readonly namespace: string, private readonly sshHost?: string, private readonly callback?: { url: string; token: (id: string) => string }, private readonly placement: Placement = { hardened: true }, private readonly runner: RunnerConfig = parseRunnerConfig(process.env)) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(namespace)) throw new Error("Invalid Kubernetes namespace");
    if (sshHost && !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(sshHost)) throw new Error("Invalid SSH host alias");
    const timer = setInterval(() => {
      for (const [key, forward] of this.previewForwards) {
        if (forward.process.exitCode !== null || (forward.connections === 0 && Date.now() - forward.lastUsed > 10 * 60_000)) {
          this.previewForwards.delete(key);
          if (forward.process.exitCode === null) forward.process.kill();
        }
      }
    }, 60_000);
    timer.unref?.();
  }

  private place<T extends Parameters<typeof applyPlacement>[0]>(spec: T): T {
    return applyPlacement(spec, this.placement);
  }

  private async kubectl(args: string[], body?: object | string, signal?: AbortSignal) {
    // No --request-timeout flag here: placed before/after the subcommand it
    // breaks in-cluster discovery in some kubectl builds (falls back to
    // localhost:8080). The spawn AbortSignal below bounds every call instead.
    const command = ["kubectl", "-n", this.namespace, ...args];
    const timeout = AbortSignal.timeout(20_000);
    const process = Bun.spawn(this.sshHost
      ? ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", this.sshHost, command.map(shellQuote).join(" ")]
      : command, {
      stdin: body === undefined ? "ignore" : new Blob([typeof body === "string" ? body : JSON.stringify(body)]),
      stdout: "pipe",
      stderr: "ignore",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const reader = process.stdout.getReader();
    const decoder = new TextDecoder();
    let output = "";
    let bytes = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4 * 1024 * 1024) throw new Error("Kubernetes response too large");
        output += decoder.decode(value, { stream: true });
      }
      output += decoder.decode();
    } catch (error) {
      process.kill();
      throw error;
    } finally {
      reader.releaseLock();
    }
    const code = await process.exited;
    if (code !== 0) throw new Error(`kubectl ${args[0]} failed`);
    return output.trim();
  }

  private name(id: string) {
    return `session-${id}`;
  }

  private metadata(id: string) {
    return { name: this.name(id), namespace: this.namespace, labels: { [ownerLabel]: id } };
  }

  private async get(kind: "pod" | "pvc", id: string) {
    const output = await this.kubectl(["get", kind, this.name(id), "--ignore-not-found", "-o", "json"]);
    if (!output) return undefined;
    const resource: Resource = JSON.parse(output);
    if (resource.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes ownership mismatch");
    return resource;
  }

  private async ensureAuthSecret(id: string) {
    const name = `${this.name(id)}-auth`;
    const output = await this.kubectl(["get", "secret", name, "--ignore-not-found", "-o", "json"]);
    if (output) {
      const existing: Resource = JSON.parse(output);
      if (existing.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes session credential ownership mismatch");
      return name;
    }
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { ...this.metadata(id), name },
      type: "Opaque",
      stringData: {
        "server-password": randomBytes(32).toString("base64url"),
        "proxy-password": randomBytes(32).toString("base64url"),
      },
    });
    return name;
  }

  async ensureVolume(id: string) {
    const existing = await this.get("pvc", id);
    if (existing?.metadata.deletionTimestamp) throw new Error("Session PVC is being deleted");
    if (existing) return;
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: this.metadata(id),
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: this.runner.storageClass,
        resources: { requests: { storage: this.runner.storageSize } },
      },
    });
  }

  async getPod(id: string) {
    const pod = await this.get("pod", id);
    if (!pod) return undefined;
    const statuses = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
    const waiting = statuses.flatMap(status => [
      ...(status.state?.waiting ? [status.state.waiting] : []),
      ...(status.lastState?.waiting ? [status.lastState.waiting] : []),
    ]);
    const benign = /^(?:ContainerCreating|PodInitializing)$/i;
    const failing = waiting.find(item => item.reason && !benign.test(item.reason)) ?? waiting[0];
    const scheduling = pod.status?.conditions?.find(condition =>
      condition.type === "PodScheduled" && condition.status !== "True");
    const readyCondition = pod.status?.conditions?.find(condition => condition.type === "Ready");
    return {
      uid: pod.metadata.uid,
      ready: readyCondition?.status === "True",
      // When the pod last stopped being Ready: a long-lived pod whose container restarts is not a slow start.
      notReadySince: readyCondition && readyCondition.status !== "True" ? readyCondition.lastTransitionTime : undefined,
      restartCount: Math.max(0, ...(pod.status?.containerStatuses ?? []).map(status => status.restartCount ?? 0)),
      terminating: Boolean(pod.metadata.deletionTimestamp),
      createdAt: pod.metadata.creationTimestamp,
      deletionTimestamp: pod.metadata.deletionTimestamp,
      phase: pod.status?.phase,
      waitingReason: failing?.reason,
      waitingMessage: failing?.message,
      schedulingReason: scheduling?.reason,
      schedulingMessage: scheduling?.message,
    };
  }

  async createPod(id: string, provider?: { env: Record<string, string> }) {
    const gitTokenKey = provider?.env.HARNESS_REPOSITORY_URL?.startsWith("https://github.com/")
      ? "HARNESS_GITHUB_TOKEN" : provider?.env.HARNESS_REPOSITORY_URL ? "HARNESS_GITLAB_TOKEN" : undefined;
    const [authSecret, providerSecret, workspaceSecret] = await Promise.all([
      this.ensureAuthSecret(id),
      this.ensureProviderSecret(id, provider),
      this.ensureWorkspaceSecret(id, provider, gitTokenKey),
    ]);
    const workspaceEnv: object[] = [
      { name: "HARNESS_WORK_BRANCH", value: provider?.env.HARNESS_WORK_BRANCH ?? `harness/${id.slice(0, 8)}` },
      { name: "HARNESS_REPOSITORY_URL", value: provider?.env.HARNESS_REPOSITORY_URL ?? "" },
      { name: "HARNESS_DEFAULT_BRANCH", value: provider?.env.HARNESS_DEFAULT_BRANCH ?? "" },
      ...(workspaceSecret && gitTokenKey ? [{ name: gitTokenKey, valueFrom: { secretKeyRef: { name: workspaceSecret, key: gitTokenKey, optional: true } } }] : []),
      ...(workspaceSecret && provider?.env.HARNESS_GLOBAL_INSTRUCTIONS ? [{ name: "HARNESS_GLOBAL_INSTRUCTIONS", valueFrom: { secretKeyRef: { name: workspaceSecret, key: "HARNESS_GLOBAL_INSTRUCTIONS", optional: true } } }] : []),
      ...(workspaceSecret && provider?.env.HARNESS_HOOK_PLUGIN_CONTENT ? [{ name: "HARNESS_HOOK_PLUGIN_CONTENT", valueFrom: { secretKeyRef: { name: workspaceSecret, key: "HARNESS_HOOK_PLUGIN_CONTENT", optional: true } } }] : []),
    ];
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1",
      kind: "Pod",
      metadata: this.metadata(id),
      spec: this.place({
        imagePullSecrets: this.runner.imagePullSecrets,
        automountServiceAccountToken: false,
        initContainers: [...(provider?.env.HARNESS_SKILL_REPOS ? [{
          name: "skills",
          image: this.runner.image,
          imagePullPolicy: "IfNotPresent",
          command: ["/bin/sh", "-c"],
          args: [SKILL_CLONE_SCRIPT],
          env: [{ name: "HARNESS_SKILL_REPOS", value: provider.env.HARNESS_SKILL_REPOS }],
          resources: { requests: { cpu: "25m", memory: "64Mi" }, limits: { cpu: "500m", memory: "512Mi" } },
          volumeMounts,
        }] : []), {
          name: "workspace",
          // Reuse the runner image (already pulled for the main containers):
          // it ships git+curl, so fresh PVCs skip the per-session apk download.
          image: this.runner.image,
          imagePullPolicy: "IfNotPresent",
          command: ["/bin/sh", "-ec"],
          args: ["mkdir -p " + CONFIG_DIR + "/plugins; if [ -n \"${HARNESS_GLOBAL_INSTRUCTIONS:-}\" ]; then printf '%s' \"$HARNESS_GLOBAL_INSTRUCTIONS\" > " + GLOBAL_INSTRUCTIONS_FILE + "; else rm -f " + GLOBAL_INSTRUCTIONS_FILE + "; fi; if [ -n \"${HARNESS_HOOK_PLUGIN_CONTENT:-}\" ]; then printf '%s' \"$HARNESS_HOOK_PLUGIN_CONTENT\" > " + HOOK_PLUGIN_FILE + "; else rm -f " + HOOK_PLUGIN_FILE + "; fi; if [ ! -e /session/workspace/.git ]; then if [ -n \"${HARNESS_REPOSITORY_URL:-}\" ]; then printf '%s\\n' '#!/bin/sh' 'case \"$1\" in *Username*) case \"$HARNESS_REPOSITORY_URL\" in https://github.com/*) printf \"%s\\n\" x-access-token ;; *) printf \"%s\\n\" oauth2 ;; esac ;; *) case \"$HARNESS_REPOSITORY_URL\" in https://github.com/*) printf \"%s\\n\" \"$HARNESS_GITHUB_TOKEN\" ;; *) printf \"%s\\n\" \"$HARNESS_GITLAB_TOKEN\" ;; esac ;; esac' > /session/home/github-askpass; chmod 700 /session/home/github-askpass; export HOME=/session/home GIT_TERMINAL_PROMPT=0; git config --global core.askPass /session/home/github-askpass; if [ ! -d /session/repository/.git ]; then git clone --no-checkout --depth 1 --branch \"$HARNESS_DEFAULT_BRANCH\" \"$HARNESS_REPOSITORY_URL\" /session/repository; fi; git -C /session/repository worktree add --no-track -b \"$HARNESS_WORK_BRANCH\" /session/workspace \"refs/remotes/origin/$HARNESS_DEFAULT_BRANCH\"; else mkdir -p /session/workspace; git init /session/workspace; git -C /session/workspace checkout -b \"$HARNESS_WORK_BRANCH\"; fi; elif [ -n \"${HARNESS_REPOSITORY_URL:-}\" ] && [ -n \"${HARNESS_DEFAULT_BRANCH:-}\" ]; then export HOME=/session/home GIT_TERMINAL_PROMPT=0; git config --global core.askPass /session/home/github-askpass; git -C /session/workspace fetch --quiet --depth=1 origin \"$HARNESS_DEFAULT_BRANCH:refs/remotes/origin/$HARNESS_DEFAULT_BRANCH\" || true; git -C /session/workspace fetch --quiet origin \"$HARNESS_WORK_BRANCH:refs/remotes/origin/$HARNESS_WORK_BRANCH\" || true; fi; if [ -e /session/workspace/.git ]; then common=$(git -C /session/workspace rev-parse --git-common-dir 2>/dev/null || true); case \"$common\" in \"\") ;; /*) ;; *) common=\"/session/workspace/$common\" ;; esac; if [ -n \"$common\" ]; then mkdir -p \"$common/info\"; grep -qxF \".harness/\" \"$common/info/exclude\" 2>/dev/null || printf '%s\\n' \".harness/\" >> \"$common/info/exclude\"; fi; mkdir -p /session/workspace/.harness/artifacts; fi; " + baselineInitCommand],
          env: workspaceEnv,
          resources: this.runner.agentResources,
          volumeMounts,
        }],
        containers: [{
          name: "opencode",
          image: this.runner.image,
          imagePullPolicy: "IfNotPresent",
          workingDir: "/session/workspace",
          command: ["/bin/sh", "-ec"],
          args: [
            'OPENCODE_PASSWORD=$(cat /run/harness-auth/server-password); export OPENCODE_PASSWORD; exec opencode serve --hostname 127.0.0.1 --port 4096',
          ],
          env: [
            { name: "HARNESS_POD_UID", valueFrom: { fieldRef: { fieldPath: "metadata.uid" } } },
            ...(this.callback ? [
              // The token only authorizes "open a PR for this session": it is derived per session and carries no Git access.
              { name: "HARNESS_SESSION_ID", value: id },
              { name: "HARNESS_CALLBACK_URL", value: this.callback.url },
              { name: "HARNESS_CALLBACK_TOKEN", value: this.callback.token(id) },
              { name: "HARNESS_WORK_BRANCH", value: provider?.env.HARNESS_WORK_BRANCH ?? `harness/${id.slice(0, 8)}` },
              { name: "HARNESS_DEFAULT_BRANCH", value: provider?.env.HARNESS_DEFAULT_BRANCH ?? "" },
            ] : []),
            { name: "HOME", value: "/session/home" },
            { name: "XDG_DATA_HOME", value: "/session/home/.local/share" },
            { name: "XDG_STATE_HOME", value: "/session/home/.local/state" },
            { name: "XDG_CONFIG_HOME", value: "/session/home/.config" },
            { name: "XDG_CACHE_HOME", value: "/session/home/.cache" },
            ...podHookGuardEnv,
          ],
          ...(providerSecret ? { envFrom: [{ secretRef: { name: providerSecret } }] } : {}),
          readinessProbe: {
            exec: { command: ["/bin/sh", "-c", "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4096/api/info | grep -q '401'"] },
            periodSeconds: 1,
          },
          resources: this.runner.agentResources,
          volumeMounts: [...volumeMounts, authMount],
        }, {
          name: "conversation-proxy",
          image: this.runner.image,
          imagePullPolicy: "IfNotPresent",
          command: ["/bin/sh", "-ec"],
          args: [
            `while [ ! -s /run/harness-auth/server-password ] || [ ! -s /run/harness-auth/proxy-password ]; do sleep 0.2; done; export HARNESS_OPENCODE_UPSTREAM=http://127.0.0.1:4096; export HARNESS_OPENCODE_UPSTREAM_PASSWORD="$(cat /run/harness-auth/server-password)"; export HARNESS_OPENCODE_SESSION=${conversationId(id)}; export HARNESS_PROXY_PASSWORD="$(cat /run/harness-auth/proxy-password)"; exec bun /opt/harness/prototypes/opencode/conversation-proxy.ts`,
          ],
          readinessProbe: {
            exec: { command: ["/bin/sh", "-c", "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:14100/api/info | grep -q '401'"] },
            periodSeconds: 1,
          },
          resources: { requests: { cpu: "25m", memory: "64Mi" }, limits: { cpu: "250m", memory: "256Mi" } },
          volumeMounts: [authMount],
        }],
        volumes: [
          { name: "session", persistentVolumeClaim: { claimName: this.name(id) } },
          { name: "auth", secret: { secretName: authSecret, defaultMode: 256 } },
        ],
      }),
    });
  }

  private async ensureProviderSecret(id: string, provider?: { env: Record<string, string> }) {
    const name = `${this.name(id)}-provider`;
    const output = await this.kubectl(["get", "secret", name, "--ignore-not-found", "-o", "json"]);
    const workspaceKeys = new Set(["HARNESS_GITHUB_TOKEN", "HARNESS_GITLAB_TOKEN", "HARNESS_REPOSITORY_URL", "HARNESS_DEFAULT_BRANCH", "HARNESS_WORK_BRANCH", "HARNESS_GLOBAL_INSTRUCTIONS", "HARNESS_HOOK_PLUGIN_CONTENT", "HARNESS_SKILL_REPOS"]);
    const runtimeEnv = Object.fromEntries(Object.entries(provider?.env ?? {}).filter(([key]) => !workspaceKeys.has(key)));
    if (!Object.keys(runtimeEnv).length) {
      if (output) await this.deleteOwnedResource("secrets", id, name);
      return undefined;
    }
    if (!output) {
      await this.kubectl(["create", "-f", "-"], {
        apiVersion: "v1", kind: "Secret", metadata: { ...this.metadata(id), name }, type: "Opaque", stringData: runtimeEnv,
      });
      return name;
    }
    const existing = JSON.parse(output) as Resource & { metadata: Resource["metadata"] & { resourceVersion?: string } };
    if (existing.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes provider secret ownership mismatch");
    await this.kubectl(["replace", "-f", "-"], {
      apiVersion: "v1", kind: "Secret",
      metadata: { ...this.metadata(id), name, resourceVersion: existing.metadata.resourceVersion },
      type: "Opaque",
      data: Object.fromEntries(Object.entries(runtimeEnv).map(([key, value]) => [key, Buffer.from(value).toString("base64") ])),
    });
    return name;
  }

  private async ensureWorkspaceSecret(id: string, provider: { env: Record<string, string> } | undefined, tokenKey: string | undefined) {
    const name = `${this.name(id)}-workspace`;
    const output = await this.kubectl(["get", "secret", name, "--ignore-not-found", "-o", "json"]);
    const workspaceEnv = Object.fromEntries([
      ...(tokenKey && provider?.env[tokenKey] ? [[tokenKey, provider.env[tokenKey]] as const] : []),
      ...(provider?.env.HARNESS_GLOBAL_INSTRUCTIONS ? [["HARNESS_GLOBAL_INSTRUCTIONS", provider.env.HARNESS_GLOBAL_INSTRUCTIONS] as const] : []),
      ...(provider?.env.HARNESS_HOOK_PLUGIN_CONTENT ? [["HARNESS_HOOK_PLUGIN_CONTENT", provider.env.HARNESS_HOOK_PLUGIN_CONTENT] as const] : []),
    ]);
    if (!Object.keys(workspaceEnv).length) {
      if (output) await this.deleteOwnedResource("secrets", id, name);
      return undefined;
    }
    if (!output) {
      await this.kubectl(["create", "-f", "-"], {
        apiVersion: "v1", kind: "Secret", metadata: { ...this.metadata(id), name }, type: "Opaque", stringData: workspaceEnv,
      });
      return name;
    }
    const existing = JSON.parse(output) as Resource & { metadata: Resource["metadata"] & { resourceVersion?: string } };
    if (existing.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes workspace credential ownership mismatch");
    await this.kubectl(["replace", "-f", "-"], {
      apiVersion: "v1", kind: "Secret", metadata: { ...this.metadata(id), name, resourceVersion: existing.metadata.resourceVersion },
      type: "Opaque", data: Object.fromEntries(Object.entries(workspaceEnv).map(([key, value]) => [key, Buffer.from(value).toString("base64")])),
    });
    return name;
  }

  async stopPod(id: string) {
    const starts = [...this.previewStarting.entries()]
      .filter(([key]) => key.startsWith(`${id}:`)).map(([, pending]) => pending.catch(() => undefined));
    await Promise.all(starts);
    for (const [key, forward] of this.previewForwards) {
      if (!key.startsWith(`${id}:`)) continue;
      this.previewForwards.delete(key);
      if (forward.process.exitCode === null) forward.process.kill();
    }
    await this.deletePod(this.name(id), id);
  }

  async forceStopPod(id: string) {
    const output = await this.kubectl(["get", "pod", this.name(id), "--ignore-not-found", "-o", "json"]).catch(() => "");
    if (!output) return;
    const pod: Resource = JSON.parse(output);
    if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes session pod ownership mismatch");
    await this.kubectl(["delete", "pod", this.name(id), "--force", "--grace-period=0", "--ignore-not-found"]);
  }

  private async freeLocalPort() {
    const server = createServer();
    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") { reject(new Error("Could not reserve a local preview port")); return; }
        resolve(address.port);
      });
    });
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
  }

  private waitForForwardPort(process: ReturnType<typeof Bun.spawn>) {
    return new Promise<number>((resolve, reject) => {
      let settled = false;
      let output = "";
      const finish = (failure?: Error, value?: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (failure) reject(failure);
        else resolve(value!);
      };
      const timeout = setTimeout(() => finish(new Error("Timed out while opening the session port-forward.")), 10_000);
      const observe = async (stream: ReadableStream<Uint8Array>) => {
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            output = (output + decoder.decode(value, { stream: true })).slice(-4096);
            const match = /Forwarding from 127\.0\.0\.1:(\d+)\s*->/i.exec(output);
            if (match) finish(undefined, Number(match[1]));
          }
        } catch (failure) {
          finish(failure instanceof Error ? failure : new Error("Could not read port-forward output."));
        } finally { reader.releaseLock(); }
      };
      const stdout = process.stdout;
      const stderr = process.stderr;
      if (stdout instanceof ReadableStream) void observe(stdout);
      if (stderr instanceof ReadableStream) void observe(stderr);
      if (!(stdout instanceof ReadableStream) && !(stderr instanceof ReadableStream)) {
        finish(new Error("kubectl port-forward output is unavailable."));
      }
      void process.exited.then(() => finish(new Error("kubectl port-forward exited before opening the port.")));
    });
  }

  async previewTarget(id: string, uid: string, remotePort: number) {
    const key = `${id}:${remotePort}`;
    const starting = this.previewStarting.get(key);
    if (starting) return starting;
    for (const [entryKey, forward] of this.previewForwards) {
      if (!entryKey.startsWith(`${id}:`)) continue;
      if (forward.process.exitCode !== null || (forward.connections === 0 && Date.now() - forward.lastUsed > 10 * 60_000)) {
        this.previewForwards.delete(entryKey);
        if (forward.process.exitCode === null) forward.process.kill();
      }
    }
    const existing = this.previewForwards.get(key);
    if (existing && existing.uid === uid && existing.process.exitCode === null) {
      existing.lastUsed = Date.now();
      return { host: "127.0.0.1", port: existing.localPort };
    }
    if (existing) { this.previewForwards.delete(key); if (existing.process.exitCode === null) existing.process.kill(); }
    const inUse = new Set([...this.previewForwards.keys(), ...this.previewStarting.keys()]
      .filter(item => item.startsWith(`${id}:`)));
    if (inUse.size >= 4) {
      throw new Error("A sessão já está usando quatro portas de prévia. Aguarde uma prévia inativa expirar (até 10 minutos).");
    }
    const launch = this.startPreviewTarget(id, uid, remotePort, key);
    this.previewStarting.set(key, launch);
    try { return await launch; }
    finally { if (this.previewStarting.get(key) === launch) this.previewStarting.delete(key); }
  }

  retainPreview(id: string, remotePort: number) {
    const forward = this.previewForwards.get(`${id}:${remotePort}`);
    if (!forward || forward.process.exitCode !== null) return () => {};
    forward.connections++;
    forward.lastUsed = Date.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      forward.connections = Math.max(0, forward.connections - 1);
      forward.lastUsed = Date.now();
    };
  }

  private async startPreviewTarget(id: string, uid: string, remotePort: number, key: string) {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("A sessão não está pronta para abrir a prévia.");
    const reservedLocalPort = this.sshHost ? await this.freeLocalPort() : undefined;
    const args = ["kubectl", "-n", this.namespace, "port-forward", `pod/${this.name(id)}`, "--address=127.0.0.1",
      this.sshHost ? `${reservedLocalPort}:${remotePort}` : `:${remotePort}`];
    const process = Bun.spawn(this.sshHost
      ? ["ssh", "-T", "-L", `127.0.0.1:${reservedLocalPort}:127.0.0.1:${reservedLocalPort}`, "-o", "ExitOnForwardFailure=yes", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", this.sshHost,
        args.map(shellQuote).join(" ")]
      : args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const reportedPort = await this.waitForForwardPort(process).catch(failure => {
      if (process.exitCode === null) process.kill();
      throw failure;
    });
    const localPort = reservedLocalPort ?? reportedPort;
    const forward = { process, localPort, uid, lastUsed: Date.now(), connections: 0 };
    this.previewForwards.set(key, forward);
    const deadline = Date.now() + 10_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (process.exitCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${localPort}/`, { signal: AbortSignal.timeout(500) });
        await response.body?.cancel();
        ready = true;
        break;
      } catch { await Bun.sleep(200); }
    }
    if (!ready || process.exitCode !== null) {
      this.previewForwards.delete(key);
      if (process.exitCode === null) process.kill();
      throw new Error("Nenhum servidor HTTP respondeu nessa porta. Inicie o frontend no terminal e tente novamente.");
    }
    const current = await this.getPod(id);
    if (!current?.ready || current.terminating || current.uid !== uid) {
      this.previewForwards.delete(key);
      process.kill();
      throw new Error("A sessão mudou durante a abertura da prévia.");
    }
    return { host: "127.0.0.1", port: localPort };
  }

  private async deletePod(name: string, id: string) {
    const output = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]);
    if (!output) return;
    const pod: Resource = JSON.parse(output);
    if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes session pod ownership mismatch");
    if (!pod) return;
    await this.kubectl(["delete", "--raw", `/api/v1/namespaces/${this.namespace}/pods/${name}`, "-f", "-"], {
      apiVersion: "v1",
      kind: "DeleteOptions",
      preconditions: { uid: pod.metadata.uid },
    });
  }

  async pushBranch(id: string, provider: { env: Record<string, string> }, options?: { forceWithLease?: boolean }) {
    const env = provider.env;
    const repositoryUrl = env.HARNESS_REPOSITORY_URL;
    const branch = env.HARNESS_WORK_BRANCH;
    const defaultBranch = env.HARNESS_DEFAULT_BRANCH;
    const tokenKey = repositoryUrl?.startsWith("https://github.com/") ? "HARNESS_GITHUB_TOKEN" : "HARNESS_GITLAB_TOKEN";
    const token = env[tokenKey];
    if (!repositoryUrl || !branch || !defaultBranch || !token) throw new Error("Git credentials or branch metadata are unavailable for publishing this session.");
    if (!/^harness\/[0-9a-f]{8}$/.test(branch) || !/^[A-Za-z0-9._/-]{1,200}$/.test(defaultBranch)) {
      throw new Error("Git branch metadata is invalid.");
    }
    const workspaceSecret = await this.ensureWorkspaceSecret(id, provider, tokenKey);
    if (!workspaceSecret) throw new Error("Git credentials are unavailable for publishing this session.");
    const name = `${this.name(id)}-push`;
    const existing = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]);
    if (existing) {
      const pod: Resource = JSON.parse(existing);
      if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes push pod ownership mismatch");
      await this.deletePod(name, id);
      throw new Error("A previous branch publishing task is still being cleaned up.");
    }
    const script = [
      "set -eu; cd /session/workspace; git rev-parse --is-inside-work-tree >/dev/null || { echo 'Workspace Git repository is missing.' >&2; exit 40; }",
      'test "$(git branch --show-current)" = "$HARNESS_WORK_BRANCH" || { echo "The workspace is not on the session branch." >&2; exit 41; }',
      'test -z "$(git status --porcelain --untracked-files=all)" || { echo "Commit or remove local and untracked changes before opening a pull request; the workspace will be retained." >&2; exit 43; }',
      'git rev-parse "origin/$HARNESS_DEFAULT_BRANCH^{commit}" >/dev/null 2>&1 || git fetch --depth=1 origin "$HARNESS_DEFAULT_BRANCH"',
      'test "$(git rev-list --count "origin/$HARNESS_DEFAULT_BRANCH..HEAD")" -gt 0 || { echo "' + NO_COMMITS_MESSAGE + '" >&2; exit 42; }',
      options?.forceWithLease
        ? 'git fetch --quiet origin "$HARNESS_WORK_BRANCH:refs/remotes/origin/$HARNESS_WORK_BRANCH" 2>/dev/null || true; git push --force-with-lease origin "HEAD:refs/heads/$HARNESS_WORK_BRANCH"'
        : 'git push --set-upstream origin "HEAD:refs/heads/$HARNESS_WORK_BRANCH"',
    ].join("\n");
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1", kind: "Pod",
      metadata: { name, namespace: this.namespace, labels: { [ownerLabel]: id, "harness-remote/task": "push" } },
      spec: this.place({
        imagePullSecrets: this.runner.imagePullSecrets,
        automountServiceAccountToken: false,
        restartPolicy: "Never",
        containers: [{
          name: "push", image: this.runner.image, imagePullPolicy: "IfNotPresent", workingDir: "/session/workspace",
          command: ["/bin/sh", "-ec"], args: [script],
          env: [
            { name: "HOME", value: "/session/home" },
            { name: "GIT_TERMINAL_PROMPT", value: "0" },
            { name: "HARNESS_REPOSITORY_URL", value: repositoryUrl },
            { name: "HARNESS_DEFAULT_BRANCH", value: defaultBranch },
            { name: "HARNESS_WORK_BRANCH", value: branch },
            ...podHookGuardEnv,
            { name: tokenKey, valueFrom: { secretKeyRef: { name: workspaceSecret, key: tokenKey } } },
          ],
          volumeMounts: [{ name: "session", mountPath: "/session" }],
          resources: { requests: { cpu: "25m", memory: "64Mi" }, limits: { cpu: "250m", memory: "256Mi" } },
        }],
        volumes: [{ name: "session", persistentVolumeClaim: { claimName: this.name(id) } }],
      }),
    });
    try {
      const deadline = Date.now() + 120_000;
      for (;;) {
        const output = await this.kubectl(["get", "pod", name, "-o", "json"]);
        const pod = JSON.parse(output) as Resource & { status?: { phase?: string } };
        if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes push pod ownership mismatch");
        if (pod.status?.phase === "Succeeded") return;
        if (pod.status?.phase === "Failed") {
          const logs = await this.kubectl(["logs", name, "-c", "push"]).catch(() => "");
          throw new Error(redactSecrets(logs.slice(-4000)) || "Git could not publish the session branch.");
        }
        if (Date.now() >= deadline) throw new Error("Timed out while publishing the session branch.");
        await Bun.sleep(750);
      }
    } finally {
      await this.deletePod(name, id).catch(() => {});
      const cleanupDeadline = Date.now() + 30_000;
      while (Date.now() < cleanupDeadline) {
        const output = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]).catch(() => "pending");
        if (!output) break;
        await Bun.sleep(500);
      }
    }
  }

  async validateWorkspace(id: string): Promise<{ validation: ValidationRunResult; baseline?: ValidationRunResult }> {
    const name = `${this.name(id)}-validate`;
    const existing = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]);
    if (existing) {
      const pod: Resource = JSON.parse(existing);
      if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes validation pod ownership mismatch");
      await this.deletePod(name, id);
      throw new Error("A previous validation task is still being cleaned up.");
    }
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1", kind: "Pod",
      metadata: { name, namespace: this.namespace, labels: { [ownerLabel]: id, "harness-remote/task": "validate" } },
      spec: this.place({
        imagePullSecrets: this.runner.imagePullSecrets,
        automountServiceAccountToken: false,
        restartPolicy: "Never",
        containers: [{
          name: "validate", image: this.runner.image, imagePullPolicy: "IfNotPresent", workingDir: "/session/workspace",
          command: ["bun", validationScript],
          env: [
            { name: "HOME", value: "/session/home" },
            { name: "CI", value: "true" },
            { name: "PATH", value: sanitizedRunnerPath },
            { name: "HARNESS_VALIDATION_MODE", value: "validation" },
            { name: "HARNESS_VALIDATION_DIR", value: "/session/workspace" },
          ],
          volumeMounts: [{ name: "session", mountPath: "/session" }],
          resources: this.runner.validationResources,
        }],
        volumes: [{ name: "session", persistentVolumeClaim: { claimName: this.name(id) } }],
      }),
    });
    try {
      const deadline = Date.now() + 15 * 60_000;
      for (;;) {
        const output = await this.kubectl(["get", "pod", name, "-o", "json"]);
        const pod = JSON.parse(output) as Resource & { status?: { phase?: string } };
        if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes validation pod ownership mismatch");
        if (pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed") {
          const logs = await this.kubectl(["logs", name, "-c", "validate"]).catch(() => "");
          const parsed = parseValidationPodLogs(logs);
          if (parsed.validation) {
            return { validation: parsed.validation, ...(parsed.baseline ? { baseline: parsed.baseline } : {}) };
          }
          if (pod.status.phase === "Failed") throw new Error(logs.slice(-2000) || "Validation pod failed.");
          throw new Error("Validation pod finished without a structured result.");
        }
        if (Date.now() >= deadline) throw new Error("Timed out while validating the session workspace.");
        await Bun.sleep(750);
      }
    } finally {
      await this.deletePod(name, id).catch(() => {});
      const cleanupDeadline = Date.now() + 30_000;
      while (Date.now() < cleanupDeadline) {
        const output = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]).catch(() => "pending");
        if (!output) break;
        await Bun.sleep(500);
      }
    }
  }

  async readBaseline(id: string, uid: string): Promise<ValidationRunResult | undefined> {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const output = await this.kubectl(["exec", this.name(id), "-c", "opencode", "--", "cat", "/session/.harness/baseline.json"]).catch(() => "");
    if (!output) return undefined;
    try {
      const parsed: unknown = JSON.parse(output);
      return isValidationRunResult(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async checkWorkspaceForArchive(id: string, provider: { env: Record<string, string> }) {
    const env = provider.env;
    const repositoryUrl = env.HARNESS_REPOSITORY_URL;
    const branch = env.HARNESS_WORK_BRANCH;
    const defaultBranch = env.HARNESS_DEFAULT_BRANCH;
    const tokenKey = repositoryUrl?.startsWith("https://github.com/") ? "HARNESS_GITHUB_TOKEN" : "HARNESS_GITLAB_TOKEN";
    const token = env[tokenKey];
    if (!repositoryUrl || !branch || !defaultBranch || !token ||
        !/^harness\/[0-9a-f]{8}$/.test(branch) || !/^[A-Za-z0-9._/-]{1,200}$/.test(defaultBranch)) {
      throw new Error("Git credentials or branch metadata are unavailable.");
    }
    const workspaceSecret = await this.ensureWorkspaceSecret(id, provider, tokenKey);
    if (!workspaceSecret) throw new Error("Git credentials are unavailable.");
    const name = `${this.name(id)}-archive-check`;
    const existing = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]);
    if (existing) {
      const pod: Resource = JSON.parse(existing);
      if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes archive check pod ownership mismatch");
      await this.deletePod(name, id);
      throw new Error("A previous workspace safety check is still being cleaned up.");
    }
    const script = [
      "set -eu; cd /session/workspace; git rev-parse --is-inside-work-tree >/dev/null || { echo 'Repository metadata is missing; workspace retained.' >&2; exit 40; }",
      'worktrees=$(git worktree list --porcelain)',
      'expected=$(printf "worktree /session/workspace"); if [ -f .git ]; then expected=$(printf "worktree /session/repository\nworktree /session/workspace"); fi',
      'paths=$(printf "%s\n" "$worktrees" | sed -n "/^worktree /p"); test "$paths" = "$expected" || { echo "Há outros worktrees registrados neste repositório. Revise-os antes de arquivar. O PVC foi preservado." >&2; exit 45; }',
      'test "$(git branch --show-current)" = "$HARNESS_WORK_BRANCH" || { echo "Workspace branch changed; workspace retained." >&2; exit 41; }',
      'test -z "$(git status --porcelain --untracked-files=all)" || { echo "Local or untracked changes remain in the workspace. Commit or remove them before archiving; the workspace was retained." >&2; exit 42; }',
      'export GIT_ASKPASS=/session/home/github-askpass GIT_TERMINAL_PROMPT=0',
      'if git ls-remote --exit-code --heads origin "$HARNESS_WORK_BRANCH" >/dev/null 2>&1; then git fetch --quiet origin "$HARNESS_WORK_BRANCH:refs/remotes/origin/$HARNESS_WORK_BRANCH"; baseline="origin/$HARNESS_WORK_BRANCH"; else git fetch --quiet --depth=1 origin "$HARNESS_DEFAULT_BRANCH:refs/remotes/origin/$HARNESS_DEFAULT_BRANCH"; baseline="origin/$HARNESS_DEFAULT_BRANCH"; fi',
      'ahead=$(git rev-list --count "$baseline..HEAD")',
      'test "$ahead" -eq 0 || { echo "The workspace contains commits not published to the remote branch. Push them before archiving; the workspace was retained." >&2; exit 44; }',
    ].join("\n");
    await this.kubectl(["create", "-f", "-"], {
      apiVersion: "v1", kind: "Pod",
      metadata: { name, namespace: this.namespace, labels: { [ownerLabel]: id, "harness-remote/task": "archive-check" } },
      spec: this.place({
        imagePullSecrets: this.runner.imagePullSecrets, automountServiceAccountToken: false, restartPolicy: "Never",
        containers: [{
          name: "archive-check", image: this.runner.image, imagePullPolicy: "IfNotPresent", workingDir: "/session/workspace",
          command: ["/bin/sh", "-ec"], args: [script],
          env: [
            { name: "HOME", value: "/session/home" },
            { name: "GIT_TERMINAL_PROMPT", value: "0" },
            { name: "HARNESS_REPOSITORY_URL", value: repositoryUrl },
            { name: "HARNESS_DEFAULT_BRANCH", value: defaultBranch },
            { name: "HARNESS_WORK_BRANCH", value: branch },
            { name: tokenKey, valueFrom: { secretKeyRef: { name: workspaceSecret, key: tokenKey } } },
          ],
          volumeMounts: [{ name: "session", mountPath: "/session" }],
          resources: { requests: { cpu: "25m", memory: "64Mi" }, limits: { cpu: "250m", memory: "256Mi" } },
        }],
        volumes: [{ name: "session", persistentVolumeClaim: { claimName: this.name(id) } }],
      }),
    });
    try {
      const deadline = Date.now() + 120_000;
      for (;;) {
        const output = await this.kubectl(["get", "pod", name, "-o", "json"]);
        const pod = JSON.parse(output) as Resource & { status?: { phase?: string } };
        if (pod.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes archive check pod ownership mismatch");
        if (pod.status?.phase === "Succeeded") return undefined;
        if (pod.status?.phase === "Failed") {
          const logs = await this.kubectl(["logs", name, "-c", "archive-check"]).catch(() => "");
          return redactSecrets(logs.slice(-2000)).trim() || "Não foi possível verificar a branch remota. O workspace foi mantido.";
        }
        if (Date.now() >= deadline) throw new Error("Timed out while checking the workspace.");
        await Bun.sleep(750);
      }
    } finally {
      await this.deletePod(name, id).catch(() => {});
      const cleanupDeadline = Date.now() + 30_000;
      while (Date.now() < cleanupDeadline) {
        const output = await this.kubectl(["get", "pod", name, "--ignore-not-found", "-o", "json"]).catch(() => "pending");
        if (!output) break;
        await Bun.sleep(500);
      }
    }
  }

  private async deleteOwnedResource(resource: "persistentvolumeclaims" | "secrets", id: string, name = this.name(id)) {
    const output = await this.kubectl(["get", resource === "persistentvolumeclaims" ? "pvc" : "secret", name, "--ignore-not-found", "-o", "json"]);
    if (!output) return true;
    const existing: Resource = JSON.parse(output);
    if (existing.metadata.labels?.[ownerLabel] !== id) throw new Error("Kubernetes ownership mismatch");
    await this.kubectl(["delete", "--raw", `/api/v1/namespaces/${this.namespace}/${resource}/${name}`, "-f", "-"], {
      apiVersion: "v1",
      kind: "DeleteOptions",
      preconditions: { uid: existing.metadata.uid },
    });
    return false;
  }

  async archiveSession(id: string) {
    const pod = await this.get("pod", id);
    if (pod) {
      if (!pod.metadata.deletionTimestamp) await this.stopPod(id);
      return false;
    }
    const deleted = await Promise.all([
      this.deleteOwnedResource("persistentvolumeclaims", id),
      this.deleteOwnedResource("secrets", id, `${this.name(id)}-auth`),
      this.deleteOwnedResource("secrets", id, `${this.name(id)}-provider`),
      this.deleteOwnedResource("secrets", id, `${this.name(id)}-workspace`),
    ]);
    return deleted.every(Boolean);
  }

  /** Runner image configured for new/recreated session pods (diagnostics only). */
  runnerImage() {
    return this.runner.image;
  }

  /** `opencode --version` inside a running pod; diagnostics never accepts free-form commands. */
  async openCodeVersion(id: string, uid: string) {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const output = await this.kubectl(["exec", this.name(id), "-c", "opencode", "--", "opencode", "--version"]);
    const version = parseOpenCodeVersion(output);
    if (!version) throw new Error("OpenCode version unavailable");
    return version;
  }

  private async executorPassword(id: string, uid: string): Promise<string> {
    const cacheKey = `${id}:${uid}`;
    const cached = this.executorPasswords.get(cacheKey);
    if (cached) return cached;
    let loading = this.executorPasswordInFlight.get(cacheKey);
    if (!loading) {
      loading = (async () => {
        const password = await this.kubectl(["exec", this.name(id), "-c", "opencode", "--", "cat", "/run/harness-auth/server-password"])
          .catch(async () => /server password\s+(\S+)/.exec(await this.kubectl(["logs", this.name(id), "-c", "opencode"]))?.[1]);
        if (!password) throw new Error("The executor credential is unavailable");
        const confirmed = await this.getPod(id);
        if (confirmed?.uid !== uid || !confirmed.ready || confirmed.terminating) {
          throw new Error("The session executor changed during authentication");
        }
        for (const key of this.executorPasswords.keys()) if (key.startsWith(`${id}:`)) this.executorPasswords.delete(key);
        if (this.executorPasswords.size >= 256) this.executorPasswords.delete(this.executorPasswords.keys().next().value as string);
        this.executorPasswords.set(cacheKey, password);
        return password;
      })().finally(() => {
        if (this.executorPasswordInFlight.get(cacheKey) === loading) this.executorPasswordInFlight.delete(cacheKey);
      });
      this.executorPasswordInFlight.set(cacheKey, loading);
    }
    return loading;
  }

  async openCode(id: string, uid: string, path: string, body?: object, method: "GET" | "POST" | "DELETE" = body === undefined ? "GET" : "POST", signal?: AbortSignal) {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const cacheKey = `${id}:${uid}`;
    const password = await this.executorPassword(id, uid);
    const authorization = Buffer.from(`opencode:${password}`).toString("base64");
    const script = [
      "set -eu; umask 077; read -r auth",
      'tmp=$(mktemp -d); trap \'rm -rf "$tmp"\' EXIT',
      'if [ "$2" = POST ]; then',
      '  cat > "$tmp/request"',
      '  curl -sS -m 10 -D "$tmp/headers" -o "$tmp/response" -H "Authorization: Basic $auth" -H "Content-Type: application/json" --data-binary @"$tmp/request" "$1" || true',
      'else',
      '  curl -sS -m 10 -D "$tmp/headers" -o "$tmp/response" -X "$2" -H "Authorization: Basic $auth" "$1" || true',
      'fi',
      'awk \'$1 ~ "^HTTP" && $2 ~ /^[0-9]+$/ { code=$2 } END { print code }\' "$tmp/headers"',
      'if [ -f "$tmp/response" ]; then cat "$tmp/response"; fi',
    ].join("\n");
    const output = await this.kubectl([
      "exec", "-i", this.name(id), "-c", "opencode", "--", "sh", "-c", script,
      "harness-opencode", `http://127.0.0.1:4096${path}`, method,
    ], authorization + "\n" + (body === undefined ? "" : JSON.stringify(body)), signal);
    const [statusText, ...lines] = output.split("\n");
    const status = Number(statusText);
    if (!Number.isInteger(status) || status < 200 || status > 599) throw new Error("OpenCode response unavailable");
    if (status === 401) this.executorPasswords.delete(cacheKey);
    return { status, body: lines.join("\n").trim() };
  }

  private async executorProxyPassword(id: string, uid: string) {
    const cacheKey = `${id}:${uid}`;
    const cached = this.executorProxyPasswords.get(cacheKey);
    if (cached) return cached;
    let loading = this.executorProxyPasswordInFlight.get(cacheKey);
    if (!loading) {
      loading = (async () => {
        const password = await this.kubectl(["exec", this.name(id), "-c", "opencode", "--", "cat", "/run/harness-auth/proxy-password"]);
        if (!password) throw new Error("The executor proxy credential is unavailable");
        const confirmed = await this.getPod(id);
        if (confirmed?.uid !== uid || !confirmed.ready || confirmed.terminating) {
          throw new Error("The session executor changed during authentication");
        }
        for (const key of this.executorProxyPasswords.keys()) if (key.startsWith(`${id}:`)) this.executorProxyPasswords.delete(key);
        if (this.executorProxyPasswords.size >= 256) this.executorProxyPasswords.delete(this.executorProxyPasswords.keys().next().value as string);
        this.executorProxyPasswords.set(cacheKey, password);
        return password;
      })().finally(() => {
        if (this.executorProxyPasswordInFlight.get(cacheKey) === loading) this.executorProxyPasswordInFlight.delete(cacheKey);
      });
      this.executorProxyPasswordInFlight.set(cacheKey, loading);
    }
    return loading;
  }

  /** Long-lived SSE `/api/event` stream from the pod's scoped conversation-proxy. */
  async openCodeEvents(id: string, uid: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const password = await this.executorProxyPassword(id, uid);
    const authorization = Buffer.from(`opencode:${password}`).toString("base64");
    const script = 'set -eu; umask 077; read -r auth; exec curl -sS -N -H "Authorization: Basic $auth" -H "Accept: text/event-stream" "$1"';
    const command = [
      "kubectl", "-n", this.namespace, "exec", "-i", this.name(id), "-c", "opencode", "--",
      "sh", "-c", script, "harness-events", "http://127.0.0.1:14100/api/event",
    ];
    const process = Bun.spawn(this.sshHost
      ? ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", this.sshHost, command.map(shellQuote).join(" ")]
      : command, {
      stdin: new Blob([authorization + "\n"]),
      stdout: "pipe",
      stderr: "ignore",
      signal,
    });
    const reader = process.stdout.getReader();
    let cancelled = false;
    const aborted = () => cancelled || Boolean(signal?.aborted);
    const closeQuietly = (controller: ReadableStreamDefaultController<Uint8Array>) => {
      if (cancelled) return;
      try { controller.close(); } catch {}
    };
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) {
            if (aborted()) return;
            if (value) controller.enqueue(value);
            return;
          }
          const code = await process.exited;
          if (aborted()) {
            closeQuietly(controller);
            return;
          }
          if (code === 0) controller.close();
          else controller.error(new Error("OpenCode event stream ended"));
        } catch (failure) {
          if (aborted()) {
            closeQuietly(controller);
            return;
          }
          controller.error(failure);
        }
      },
      async cancel() {
        cancelled = true;
        await reader.cancel().catch(() => {});
        process.kill();
      },
    });
  }

  private async assertPod(id: string, uid: string, action: string) {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    return pod;
  }

  private async confirmPod(id: string, uid: string, action: string) {
    const confirmed = await this.getPod(id);
    if (confirmed?.uid !== uid || !confirmed.ready || confirmed.terminating) {
      throw new Error(`The session executor changed during ${action}`);
    }
  }

  async captureCheckpoint(id: string, uid: string): Promise<Checkpoint> {
    await this.assertPod(id, uid, "checkpoint");
    const output = await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--", "sh", "-ec", captureCheckpointScript(), "harness-checkpoint", "/session/workspace",
    ]);
    await this.confirmPod(id, uid, "checkpoint");
    return parseCheckpointOutput(output);
  }

  async restoreCheckpoint(id: string, uid: string, checkpoint: string, baseHead: string): Promise<void> {
    if (!isCommitId(checkpoint) || !isBaseHead(baseHead)) throw new Error("Invalid checkpoint");
    await this.assertPod(id, uid, "rewind");
    const output = await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--", "sh", "-ec", restoreCheckpointScript(),
      "harness-rewind", "/session/workspace", checkpoint, baseHead,
    ]);
    await this.confirmPod(id, uid, "rewind");
    if (/^CONFLICT$/m.test(output.trim())) {
      throw new CheckpointConflict("Commits were made after this point; rewinding would lose them.");
    }
    if (!/^OK$/m.test(output)) throw new Error("The workspace did not confirm the rewind.");
  }

  async turnDiff(id: string, uid: string, from: string, to: string | null): Promise<WorkspaceDiff> {
    if (!isCommitId(from) || (to !== null && !isCommitId(to))) throw new Error("Invalid checkpoint");
    await this.assertPod(id, uid, "diff");
    const output = await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--", "sh", "-ec", turnDiffScript(),
      "harness-turn-diff", "/session/workspace", from, to ?? "",
    ]);
    await this.confirmPod(id, uid, "diff");
    return parseWorkspaceDiff(output);
  }

  async workspaceDiff(id: string, uid: string): Promise<WorkspaceDiff> {
    await this.assertPod(id, uid, "diff");
    const output = await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--", "sh", "-ec", workspaceDiffScript(), "harness-diff",
    ]);
    await this.confirmPod(id, uid, "diff");
    return parseWorkspaceDiff(output);
  }

  /** Saves a validated image attachment inside the workspace and returns its relative path. */
  async saveImageAttachment(id: string, uid: string, kind: AttachmentKind, base64: string): Promise<string> {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const relative = `${ATTACHMENT_DIR}/${randomUUID()}.${kind}`;
    await this.kubectl([
      "exec", "-i", this.name(id), "-c", "opencode", "--", "sh", "-ec", buildAttachmentWriteScript(relative), "harness-attach",
    ], base64);
    const confirmed = await this.getPod(id);
    if (confirmed?.uid !== uid || !confirmed.ready || confirmed.terminating) {
      throw new Error("The session executor changed while saving the image");
    }
    return relative;
  }

  /**
   * Adds variables to the shell commands of a running conversation. OpenCode replaces the whole environment, so the
   * script starts from the container's own (`/proc/self/environ`, which a workspace `.env` cannot change). Values
   * travel only through stdin.
   */
  async setConversationEnvironment(id: string, uid: string, variables: Record<string, string>): Promise<void> {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const output = await this.kubectl([
      "exec", "-i", this.name(id), "-c", "opencode", "--", "sh", "-c", 'cd / && exec bun -e "$1" "$2"', "harness-environment",
      CONVERSATION_ENVIRONMENT_SCRIPT, `http://127.0.0.1:4096/api/session/${conversationId(id)}/environment`,
    ], JSON.stringify(variables));
    if (output.trim() !== "204") throw new Error(`OpenCode refused the environment (HTTP ${output.trim().slice(0, 3) || "unknown"})`);
  }

  /** Ports the workspace is listening on, read from the pod's socket tables (shared by every container). */
  async listeningPorts(id: string, uid: string): Promise<number[]> {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const output = await this.kubectl(["exec", this.name(id), "-c", "opencode", "--", "sh", "-c", "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || true"]);
    return parseListeningPorts(output);
  }

  /** Optional code-server in the session pod on loopback, reached through a port-forward. */
  async ensureVsCode(id: string, uid: string) {
    const requirePod = async () => {
      const pod = await this.getPod(id);
      if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    };
    await requirePod();
    const output = await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--",
      "sh", "-ec", vscodeLaunchScript(), "harness-vscode", uid,
    ]);
    await requirePod();
    const status = output.trim().split("\n").pop();
    if (status === "NO_BINARY") throw new Error("code-server não está instalado na imagem do executor.");
    if (status === "TIMEOUT") throw new Error("code-server não respondeu a tempo no executor.");
    if (status !== "RUNNING" && status !== "STARTED") throw new Error("Não foi possível iniciar o code-server no executor.");
    const target = await this.previewTarget(id, uid, VSCODE_PORT);
    const confirmed = await this.getPod(id);
    if (!confirmed?.ready || confirmed.terminating || confirmed.uid !== uid) throw new Error("A sessão mudou ao abrir o VS Code.");
    return target;
  }

  async stopVsCode(id: string, uid?: string) {
    const forwardKey = `${id}:${VSCODE_PORT}`;
    const forward = this.previewForwards.get(forwardKey);
    if (forward && (!uid || forward.uid === uid)) {
      this.previewForwards.delete(forwardKey);
      if (forward.process.exitCode === null) forward.process.kill();
    }
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating) return;
    if (uid && pod.uid !== uid) return;
    await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--",
      "sh", "-ec", vscodeStopScript(), "harness-vscode-stop", pod.uid,
    ]).catch(() => {});
  }

  /** Sets the window size of a running terminal, which makes the kernel signal the TUI to redraw. */
  async resizeTerminal(id: string, uid: string, columns: number, rows: number, mode: "tui" | "shell" = "tui") {
    await this.kubectl([
      "exec", this.name(id), "-c", "opencode", "--", "sh", "-ec",
      'test "$HARNESS_POD_UID" = "$4"; stty -F "$(cat "/tmp/harness-tty-$3")" cols "$1" rows "$2"',
      "harness-resize", String(columns), String(rows), mode, uid,
    ]);
  }

  async terminal(id: string, uid: string, columns: number, rows: number, title = "Harness session", mode: "tui" | "shell" = "tui") {
    const pod = await this.getPod(id);
    if (!pod?.ready || pod.terminating || pod.uid !== uid) throw new Error("The session executor has changed");
    const managedId = conversationId(id);
    if (mode === "tui") {
      const existing = await this.openCode(id, uid, `/api/session/${managedId}`);
      if (existing.status === 404) {
        const created = await this.openCode(id, uid, "/api/session", { id: managedId, title });
        if (created.status !== 200 || JSON.parse(created.body).data?.id !== managedId) {
          throw new Error("OpenCode did not confirm the managed conversation");
        }
      } else if (existing.status !== 200) {
        throw new Error("OpenCode conversation is unavailable");
      }
    }
    const script = mode === "shell"
      ? 'test "$HARNESS_POD_UID" = "$3"; export TERM=xterm-256color; stty cols "$1" rows "$2"; tty > "/tmp/harness-tty-shell"; cd /session/workspace; if [ -x /bin/bash ]; then exec /bin/bash -l; else exec /bin/sh -l; fi'
      : 'test "$HARNESS_POD_UID" = "$4"; export TERM=xterm-256color; stty cols "$1" rows "$2"; tty > "/tmp/harness-tty-tui"; OPENCODE_PASSWORD=$(cat /run/harness-auth/proxy-password); export OPENCODE_PASSWORD; exec opencode --server http://127.0.0.1:14100 --session "$3"';
    const args = mode === "shell"
      ? ["harness-shell", String(columns), String(rows), uid]
      : ["harness-terminal", String(columns), String(rows), conversationId(id), uid];
    const exec = [
      "kubectl", "-n", this.namespace, "exec", "-it", this.name(id), "-c", "opencode", "--",
      "sh", "-ec", script, ...args,
    ].map(shellQuote).join(" ");
    const tty = ["script", "-qef", "-E", "never", "-c", exec, "/dev/null"];
    return Bun.spawn(this.sshHost
      ? ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5", this.sshHost, tty.map(shellQuote).join(" ")]
      : tty, {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
  }

  /** Reconciles the managed egress NetworkPolicy for an owner automatically (creates, replaces or deletes). */
  async syncEgressPolicy(
    ownerId: string,
    rules: EgressRule[],
    lookupHost: HostLookup = defaultHostLookup,
  ): Promise<EgressSyncStatus> {
    const policyName = egressPolicyName(ownerId);
    const resolved = await resolveEgressRules(rules, lookupHost);
    const syncedAt = new Date().toISOString();

    if (!resolved.cidrs.length) {
      await this.kubectl(["delete", "networkpolicy", policyName, "--ignore-not-found"]);
      return {
        applied: true,
        policyName,
        appliedCidrCount: 0,
        resolvedHostCount: resolved.resolvedHostCount,
        pendingHostnames: resolved.pendingHostnames,
        syncedAt,
      };
    }

    const existingRaw = await this.kubectl(["get", "networkpolicy", policyName, "--ignore-not-found", "-o", "json"]);
    const manifest = buildEgressNetworkPolicy(this.namespace, policyName, resolved.cidrs);

    if (!existingRaw) {
      await this.kubectl(["create", "-f", "-"], manifest);
    } else {
      const existing = JSON.parse(existingRaw) as Resource & { metadata: Resource["metadata"] & { resourceVersion?: string } };
      if (existing.metadata.labels?.["app.kubernetes.io/managed-by"] !== "harness-remote") {
        throw new Error(`NetworkPolicy "${policyName}" já existe e não é gerenciada pelo Harness Remote.`);
      }
      await this.kubectl(["replace", "-f", "-"], {
        ...manifest,
        metadata: {
          ...manifest.metadata,
          resourceVersion: existing.metadata.resourceVersion,
        },
      });
    }

    return {
      applied: true,
      policyName,
      appliedCidrCount: resolved.cidrs.length,
      resolvedHostCount: resolved.resolvedHostCount,
      pendingHostnames: resolved.pendingHostnames,
      syncedAt,
    };
  }
}
