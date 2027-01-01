import { describe, expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { OpenCode } from "../src/server/opencode";
import { DelegationProcessor } from "../src/server/delegation-processor";
import type { Session } from "../src/server/sessions";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const MANAGED_ID = `ses_harness${SESSION_ID.replaceAll("-", "")}`;

describe("session startup optimizations & bug fixes", () => {
  test("createPod provisions secrets concurrently, sets IfNotPresent on initContainers, uses 1s readiness probes, and guards baseline/fetch on resume", async () => {
    const created: any[] = [];
    let inFlightSecretGets = 0;
    let maxConcurrentSecretGets = 0;
    const kube = new Kubernetes("harness-test") as any;
    kube.kubectl = async (args: string[], body?: any) => {
      if (args[0] === "get" && args[1] === "secret") {
        inFlightSecretGets++;
        maxConcurrentSecretGets = Math.max(maxConcurrentSecretGets, inFlightSecretGets);
        await Bun.sleep(15);
        inFlightSecretGets--;
        return "";
      }
      if (args[0] === "create" && body) created.push(body);
      return "";
    };

    await kube.createPod(SESSION_ID, {
      env: {
        HARNESS_REPOSITORY_URL: "https://github.com/acme/app.git",
        HARNESS_GITHUB_TOKEN: "ghp_secret",
        HARNESS_DEFAULT_BRANCH: "main",
        HARNESS_WORK_BRANCH: "harness/11111111",
        HARNESS_SKILL_REPOS: "acme__skills https://github.com/acme/skills.git",
        OPENCODE_API_KEY: "key-1",
      },
    });

    expect(maxConcurrentSecretGets).toBe(3);
    const pod = created.find(item => item.kind === "Pod");
    expect(pod).toBeDefined();

    for (const init of pod.spec.initContainers) {
      expect(init.imagePullPolicy).toBe("IfNotPresent");
    }
    for (const container of pod.spec.containers) {
      expect(container.readinessProbe.periodSeconds).toBe(1);
    }

    const workspace = pod.spec.initContainers.find((c: any) => c.name === "workspace");
    const script = String(workspace.args[0]);
    // Fresh clone must not immediately run redundant git fetch; resume uses elif.
    expect(script).toContain('elif [ -n "${HARNESS_REPOSITORY_URL:-}" ]');
    // Baseline check must not overwrite an existing pre-agent baseline on resume.
    expect(script).toContain("[ ! -f /session/.harness/baseline.json ]");
  });

  test("Kubernetes.openCode deduplicates concurrent server-password reads on initial burst", async () => {
    const kube = new Kubernetes("harness-test") as any;
    let passwordReads = 0;
    kube.getPod = async () => ({ uid: "pod-1", ready: true, terminating: false });
    kube.kubectl = async (args: string[]) => {
      if (args[0] === "exec" && args.includes("/run/harness-auth/server-password")) {
        passwordReads++;
        await Bun.sleep(20);
        return "pw-123";
      }
      return '200\n{"data":[]}';
    };

    const results = await Promise.all([
      kube.openCode(SESSION_ID, "pod-1", "/api/session/active"),
      kube.openCode(SESSION_ID, "pod-1", "/api/session/x/permission"),
      kube.openCode(SESSION_ID, "pod-1", "/api/session/x/form"),
      kube.openCode(SESSION_ID, "pod-1", "/api/experimental/session/x/export"),
    ]);

    expect(results.every(r => r.status === 200)).toBe(true);
    expect(passwordReads).toBe(1);
  });

  test("OpenCode.handle deduplicates concurrent conversation creation and caches confirmed conversations per pod UID", async () => {
    const session: Session = {
      id: SESSION_ID,
      title: "Fast start",
      state: "running",
      pod_uid: "pod-1",
      last_error: null,
    };
    const root = `/api/session/${MANAGED_ID}`;
    let created = false;
    let rootChecks = 0;
    let createCalls = 0;

    const openCode = new OpenCode(async (_id, _uid, path) => {
      if (path === root) {
        rootChecks++;
        await Bun.sleep(15);
        return { status: created ? 200 : 404, body: created ? JSON.stringify({ data: { id: MANAGED_ID, title: "Fast start" } }) : "{}" };
      }
      if (path === "/api/session") {
        createCalls++;
        await Bun.sleep(15);
        created = true;
        return { status: 200, body: JSON.stringify({ data: { id: MANAGED_ID, title: "Fast start" } }) };
      }
      return { status: 200, body: '{"data":[]}' };
    });

    await Promise.all([
      openCode.handle(session, "history"),
      openCode.handle(session, "permissions"),
      openCode.handle(session, "questions"),
      openCode.handle(session, "status"),
    ]);
    expect(rootChecks).toBe(1);
    expect(createCalls).toBe(1);

    // Subsequent calls on the same pod UID skip the redundant GET /api/session/:id check.
    await openCode.handle(session, "status");
    await openCode.handle(session, "permissions");
    expect(rootChecks).toBe(1);

    // Replacing the pod (new pod_uid) re-checks the conversation.
    await openCode.handle({ ...session, pod_uid: "pod-2" }, "status");
    expect(rootChecks).toBe(2);
  });

  test("OpenCode.handle info returns the title from a newly created conversation", async () => {
    const session: Session = {
      id: SESSION_ID,
      title: "Created title",
      state: "running",
      pod_uid: "pod-1",
      last_error: null,
    };
    const root = `/api/session/${MANAGED_ID}`;
    const openCode = new OpenCode(async (_id, _uid, path) => {
      if (path === root) return { status: 404, body: '{"error":"not found"}' };
      if (path === "/api/session") return { status: 200, body: JSON.stringify({ data: { id: MANAGED_ID, title: "Created title" } }) };
      return { status: 200, body: "{}" };
    });
    const res = await openCode.handle(session, "info");
    expect(await res.json()).toEqual({ data: { title: "Created title" } });
  });

  test("DelegationProcessor fails archived children and waits when a child has pending questions", async () => {
    const failed: { id: string; error: string }[] = [];
    const completed: string[] = [];
    const archivedChild: Session = {
      id: "22222222-2222-4333-8444-555555555555",
      title: "Archived child",
      state: "archived",
      pod_uid: null,
      last_error: null,
      parent_session_id: SESSION_ID,
      delegation_status: "running",
    };
    const askingChild: Session = {
      id: "33333333-2222-4333-8444-555555555555",
      title: "Asking child",
      state: "running",
      pod_uid: "pod-ask",
      last_error: null,
      parent_session_id: SESSION_ID,
      delegation_status: "running",
    };

    const processor = new DelegationProcessor({
      delegations: {
        pendingChildren: async () => [archivedChild, askingChild].filter(c => !failed.some(f => f.id === c.id)),
        pendingDeliveries: async () => [],
        markChildRunning: async () => {},
        completeChild: async id => { completed.push(id); },
        failChild: async (id, error) => { failed.push({ id, error }); },
        deliverResult: async () => "already",
      },
      prompt: async () => {},
      peek: async () => ({ working: false, permissionIds: [], questions: [{ id: "q1", text: "Continue?" }] }),
      history: async () => [],
      deliverPrompt: async () => {},
    });

    await processor.tick();
    await processor.tick();

    expect(failed).toEqual([
      { id: archivedChild.id, error: "A sessão delegada parou antes de concluir." },
    ]);
    expect(completed).toEqual([]);
  });
});
