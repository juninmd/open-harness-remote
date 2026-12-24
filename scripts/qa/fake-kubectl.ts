#!/usr/bin/env bun
// Fake kubectl for the real-stack suite. Persists pods under HARNESS_REAL_STACK_KUBE_DIR
// and proxies exec-based OpenCode HTTP/SSE calls to the mock OpenCode server.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (argv[0] === "-n") argv.splice(0, 2);

const KUBE_DIR = process.env.HARNESS_REAL_STACK_KUBE_DIR;
if (!KUBE_DIR) {
  process.stderr.write("HARNESS_REAL_STACK_KUBE_DIR is required\n");
  process.exit(1);
}
const PODS = join(KUBE_DIR, "pods");
const OPENCODE_PORT = process.env.HARNESS_REAL_STACK_OPENCODE_PORT ?? "4497";
const VALIDATION_PASS = process.env.HARNESS_REAL_STACK_VALIDATION_PASS !== "0";
mkdirSync(PODS, { recursive: true });

const podFile = (name: string) => join(PODS, `${name}.json`);

function readPod(name: string): any | undefined {
  const file = podFile(name);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8"));
}

function writePod(name: string, pod: unknown) {
  writeFileSync(podFile(name), JSON.stringify(pod, null, 2));
}

function podStatus(pod: any) {
  const task = pod.metadata?.labels?.["harness-remote/task"];
  if (task === "validate" || task === "push" || task === "archive-check") return { phase: "Succeeded" };
  return {
    phase: "Running",
    conditions: [
      { type: "Ready", status: "True", lastTransitionTime: pod.metadata?.creationTimestamp ?? new Date().toISOString() },
      { type: "PodScheduled", status: "True" },
    ],
    containerStatuses: [{ name: "opencode", ready: true, restartCount: 0, state: { running: { startedAt: pod.metadata?.creationTimestamp ?? new Date().toISOString() } } }],
    initContainerStatuses: [{ name: "workspace", ready: true, restartCount: 0, state: { terminated: { exitCode: 0 } } }],
  };
}

function validationResult(passed: boolean) {
  if (!passed) {
    return {
      passed: false, skipped: false,
      summary: "verify.md: 1 de 2 comandos falhou (bun test)",
      commands: ["bun run check", "bun test"],
      results: [
        { name: "verify_1", command: "bun run check", source: "verify", exitCode: 0, stdout: "ok", stderr: "", passed: true, reason: "", durationMs: 1200 },
        { name: "verify_2", command: "bun test", source: "verify", exitCode: 1, stdout: "2 fail", stderr: "AssertionError", passed: false, reason: "exit 1", durationMs: 2400 },
      ],
      durationMs: 3600, ranAt: new Date().toISOString(), source: "verify.md",
      checklist: ["Gate de validação segue verify.md"],
    };
  }
  return {
    passed: true, skipped: false,
    summary: "verify.md: 2 comandos aprovados",
    commands: ["bun run check", "bun test"],
    results: [
      { name: "verify_1", command: "bun run check", source: "verify", exitCode: 0, stdout: "ok", stderr: "", passed: true, reason: "", durationMs: 1200 },
      { name: "verify_2", command: "bun test", source: "verify", exitCode: 0, stdout: "802 pass", stderr: "", passed: true, reason: "", durationMs: 2400 },
    ],
    durationMs: 3600, ranAt: new Date().toISOString(), source: "verify.md",
    checklist: ["Gate de validação segue verify.md"],
  };
}

function output(text: string) {
  if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

const [cmd, ...rest] = argv;

if (cmd === "get") {
  const kind = rest[0]!;
  const name = rest[1]!;
  if (kind === "pod") {
    const pod = readPod(name);
    if (!pod) {
      if (rest.includes("--ignore-not-found")) process.exit(0);
      process.stderr.write(`pods "${name}" not found\n`);
      process.exit(1);
    }
    output(JSON.stringify({ ...pod, status: podStatus(pod) }));
    process.exit(0);
  }
  const file = join(KUBE_DIR, `${kind}-${name}.json`);
  if (existsSync(file)) output(readFileSync(file, "utf8"));
  process.exit(0);
}

if (cmd === "create" || cmd === "replace") {
  const stdin = await Bun.stdin.text();
  const resource = JSON.parse(stdin || "{}");
  if (resource.kind === "Pod") {
    const name = resource.metadata?.name ?? `pod-${Date.now()}`;
    const labels = resource.metadata?.labels ?? {};
    const sessionId = labels["harness-remote/session"] ?? name.replace(/^session-/, "");
    const uid = `uid-${name}`;
    writePod(name, {
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name,
        namespace: "harness-qa",
        uid,
        labels: { ...labels, "harness-remote/session": sessionId },
        creationTimestamp: new Date().toISOString(),
      },
      spec: { containers: resource.spec?.containers?.map((container: any) => ({ name: container.name })) ?? [] },
    });
  }
  output(JSON.stringify(resource.metadata?.name ?? "ok"));
  process.exit(0);
}

if (cmd === "delete") {
  const raw = rest.includes("--raw");
  if (raw) {
    const path = rest[rest.indexOf("--raw") + 1] ?? "";
    const match = /\/pods\/([^/]+)$/.exec(path);
    if (match) rmSync(podFile(match[1]!), { force: true });
  } else if (rest[0] === "pod" && rest[1]) {
    rmSync(podFile(rest[1]), { force: true });
  }
  await Bun.stdin.text().catch(() => "");
  process.exit(0);
}

if (cmd === "logs") {
  const name = rest[0]!;
  const pod = readPod(name);
  const task = pod?.metadata?.labels?.["harness-remote/task"];
  if (task === "validate") {
    const baseline = validationResult(true);
    const validation = validationResult(VALIDATION_PASS);
    output([
      `__HARNESS_BASELINE_RESULT__${JSON.stringify(baseline)}`,
      `__HARNESS_VALIDATION_RESULT__${JSON.stringify(validation)}`,
    ].join("\n"));
    process.exit(0);
  }
  output("");
  process.exit(0);
}

if (cmd === "exec") {
  const joined = rest.join(" ");
  if (joined.includes("/run/harness-auth/server-password")) {
    output("stub-server-credential");
    process.exit(0);
  }
  if (joined.includes("/run/harness-auth/proxy-password")) {
    output("stub-proxy-credential");
    process.exit(0);
  }
  if (joined.includes("opencode") && joined.includes("--version")) {
    output("2.4.5");
    process.exit(0);
  }
  if (joined.includes("/proc/net/tcp")) {
    output("");
    process.exit(0);
  }
  if (joined.includes("/session/.harness/baseline.json")) {
    output(JSON.stringify(validationResult(true)));
    process.exit(0);
  }

  const opencodeIdx = rest.indexOf("harness-opencode");
  if (opencodeIdx >= 0) {
    const url = rest[opencodeIdx + 1]!;
    const method = rest[opencodeIdx + 2] ?? "GET";
    const stdin = await Bun.stdin.text();
    const firstBreak = stdin.indexOf("\n");
    const auth = firstBreak >= 0 ? stdin.slice(0, firstBreak) : stdin;
    const body = firstBreak >= 0 ? stdin.slice(firstBreak + 1).trim() : "";
    const path = new URL(url).pathname + new URL(url).search;
    try {
      const response = await fetch(`http://127.0.0.1:${OPENCODE_PORT}${path}`, {
        method,
        headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
        ...(method === "POST" && body ? { body } : {}),
      });
      process.stdout.write(`${response.status}\n${await response.text()}`);
    } catch {
      process.stdout.write("502\n");
    }
    process.exit(0);
  }

  if (joined.includes("harness-events")) {
    await Bun.stdin.text();
    try {
      const response = await fetch(`http://127.0.0.1:${OPENCODE_PORT}/api/event`, { headers: { Accept: "text/event-stream" } });
      if (response.body) {
        for await (const chunk of response.body) process.stdout.write(chunk);
      }
    } catch {
      process.exit(1);
    }
    process.exit(0);
  }

  if (joined.includes("harness-diff") || joined.includes("harness-turn-diff")) {
    output([
      "---BRANCH---",
      "harness/11111111",
      "---STATUS---",
      "## harness/11111111",
      "---STAT---",
      " src/session.ts | 2 +-",
      "---DIFF---",
      "diff --git a/src/session.ts b/src/session.ts",
      "index 1111111..2222222 100644",
      "--- a/src/session.ts",
      "+++ b/src/session.ts",
      "@@ -1,2 +1,3 @@",
      " const session = load();",
      "+if (!session) return refresh();",
      " export { session };",
      "---UNTRACKED---",
    ].join("\n"));
    process.exit(0);
  }
  if (joined.includes("harness-checkpoint")) {
    output(`CHECKPOINT ${"a".repeat(64)}\nHEAD ${"b".repeat(64)}`);
    process.exit(0);
  }
  if (joined.includes("harness-rewind")) {
    output("OK");
    process.exit(0);
  }
  if (joined.includes("harness-attach")) {
    await Bun.stdin.text().catch(() => {});
    process.exit(0);
  }
  output("");
  process.exit(0);
}

if (cmd === "port-forward") {
  process.stderr.write("port-forward not used in real-stack stub\n");
  process.exit(1);
}

output("");
process.exit(0);
