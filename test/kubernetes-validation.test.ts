import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { BASELINE_RESULT_MARKER, VALIDATION_RESULT_MARKER, type ValidationRunResult } from "../src/server/validation";

const result = (over: Partial<ValidationRunResult> = {}): ValidationRunResult => ({
  passed: true,
  skipped: false,
  summary: "lint=passed",
  commands: ["bun run lint"],
  results: [],
  durationMs: 10,
  ranAt: new Date().toISOString(),
  ...over,
});

test("workspace init runs the sanitized baseline check before OpenCode starts", async () => {
  const created: any[] = [];
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async (args: string[], body?: any) => {
    if (args[0] === "create" && body) created.push(body);
    return "";
  };
  await kube.createPod(crypto.randomUUID(), { env: { HARNESS_REPOSITORY_URL: "https://github.com/acme/r.git", HARNESS_GITHUB_TOKEN: "secret", HARNESS_WORK_BRANCH: "harness/12345678", HARNESS_DEFAULT_BRANCH: "main" } });
  const pod = created.find(item => item.kind === "Pod");
  const workspace = pod.spec.initContainers.find((container: any) => container.name === "workspace");
  const script = String(workspace.args[0]);
  expect(script).toContain("/opt/harness/deploy/validate-workspace.ts");
  expect(script).toContain("HARNESS_VALIDATION_MODE=baseline");
  expect(script).toContain("/session/.harness/baseline.json");
  expect(script).toContain("env -i PATH=");
  // The baseline runs with a clean environment so the workspace token is never visible to it.
  expect(script).not.toContain("env -i PID");
  const opencode = pod.spec.containers.find((container: any) => container.name === "opencode");
  expect(opencode.env).toContainEqual({ name: "GIT_CONFIG_PARAMETERS", value: "'core.hooksPath=/opt/harness/git-hooks'" });
});

test("push pod runs through the pre-push guard without exposing the guard env to validation pods", async () => {
  const created: any[] = [];
  let pushed = false;
  let deleted = false;
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async (args: string[], body?: any) => {
    if (args[0] === "create" && body) {
      created.push(body);
      if (body.kind === "Pod" && body.metadata.name.endsWith("-push")) { pushed = true; deleted = false; }
      return "";
    }
    if (args[0] === "delete") { deleted = true; return ""; }
    if (args[0] === "get") {
      if (pushed && !deleted && args.includes("session-11111111-2222-4333-8444-555555555555-push")) {
        return JSON.stringify({ metadata: { labels: { "harness-remote/session": "11111111-2222-4333-8444-555555555555" } }, status: { phase: "Succeeded" } });
      }
      return "";
    }
    if (args[0] === "logs") return "";
    return "";
  };
  const provider = { env: { HARNESS_REPOSITORY_URL: "https://github.com/acme/r.git", HARNESS_DEFAULT_BRANCH: "main", HARNESS_WORK_BRANCH: "harness/12345678", HARNESS_GITHUB_TOKEN: "secret" } };
  await kube.pushBranch("11111111-2222-4333-8444-555555555555", provider);
  const pushPod = created.find(item => item.kind === "Pod" && item.metadata.name.endsWith("-push"));
  expect(pushPod.spec.containers[0].env).toContainEqual({ name: "GIT_CONFIG_PARAMETERS", value: "'core.hooksPath=/opt/harness/git-hooks'" });
});

test("validation pod has a clean environment, workspace PVC and no provider/Git secrets", async () => {
  const calls: string[][] = [];
  const created: any[] = [];
  let started = false;
  let deleted = false;
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async (args: string[], body?: any) => {
    calls.push(args);
    if (args[0] === "get" && args.includes("pod")) {
      if (started && !deleted && args.includes("session-s1-validate")) {
        return JSON.stringify({ metadata: { labels: { "harness-remote/session": "s1" } }, status: { phase: "Succeeded" } });
      }
      return "";
    }
    if (args[0] === "create" && body) {
      created.push(body);
      started = true;
      deleted = false;
      return "";
    }
    if (args[0] === "logs") {
      const validation = result({ summary: "lint=passed, test=passed" });
      return `noise\n${VALIDATION_RESULT_MARKER}${JSON.stringify(validation)}`;
    }
    if (args[0] === "delete") { deleted = true; return ""; }
    return "";
  };
  const outcome = await kube.validateWorkspace("s1");
  expect(outcome.validation).toMatchObject({ passed: true, summary: "lint=passed, test=passed" });
  const pod = created.find(item => item.kind === "Pod");
  expect(pod.metadata.name).toBe("session-s1-validate");
  const container = pod.spec.containers[0];
  expect(container.command).toEqual(["bun", "/opt/harness/deploy/validate-workspace.ts"]);
  expect(container.env).toContainEqual({ name: "HARNESS_VALIDATION_MODE", value: "validation" });
  expect(JSON.stringify(pod)).not.toContain("TOKEN");
  expect(JSON.stringify(pod)).not.toContain("SECRET");
});

test("validation log parsing keeps baseline and validation results", async () => {
  const kube = new Kubernetes("harness-test") as any;
  const validation = result();
  const baseline = result({ summary: "typecheck=passed", passed: true });
  let started = false;
  let deleted = false;
  kube.kubectl = async (args: string[]) => {
    if (args[0] === "get" && args.includes("pod")) {
      if (started && !deleted && args.includes("session-s1-validate")) {
        return JSON.stringify({ metadata: { labels: { "harness-remote/session": "s1" } }, status: { phase: "Succeeded" } });
      }
      return "";
    }
    if (args[0] === "create") {
      started = true;
      deleted = false;
      return "";
    }
    if (args[0] === "logs") return `${BASELINE_RESULT_MARKER}${JSON.stringify(baseline)}\n${VALIDATION_RESULT_MARKER}${JSON.stringify(validation)}`;
    if (args[0] === "delete") { deleted = true; return ""; }
    return "";
  };
  const outcome = await kube.validateWorkspace("s1");
  expect(outcome.baseline).toEqual(baseline);
  expect(outcome.validation).toEqual(validation);
});
