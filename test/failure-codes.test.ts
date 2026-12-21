import { describe, expect, test } from "bun:test";
import { classifyFailure, podFailureHint } from "../src/server/failure-code";
import { Kubernetes } from "../src/server/kubernetes";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";
import { FAILURE_CODE_META, failureCodeMeta } from "../src/shared/failure-codes";

describe("classifyFailure", () => {
  test("classifies timeout, image, scheduling, credentials and provisioning failures", () => {
    expect(classifyFailure({ message: "", timedOut: true })).toBe("timeout");
    expect(classifyFailure({ message: "Back-off pulling image: ErrImagePull" })).toBe("image_pull");
    expect(classifyFailure({ message: "0/1 nodes available: FailedScheduling, unschedulable" })).toBe("unschedulable");
    expect(classifyFailure({ message: "kubectl create failed: Unauthorized" })).toBe("credential");
    expect(classifyFailure({ message: "CreateContainerConfigError: secret not found" })).toBe("credential");
    expect(classifyFailure({ message: "kubectl create failed" })).toBe("provisioning");
    expect(classifyFailure({ message: "The workspace contains local changes" })).toBe("workspace");
    expect(classifyFailure({ message: "something odd happened" })).toBe("unknown");
  });

  test("extracts only actionable hints from pod waiting/scheduling status", () => {
    expect(podFailureHint({ phase: "Pending", waitingReason: "ContainerCreating" })).toBeUndefined();
    expect(podFailureHint({ phase: "Pending", waitingReason: "ErrImagePull", waitingMessage: "not found" })).toEqual({
      code: "image_pull",
      message: "O pod do executor não iniciou: ErrImagePull: not found.",
    });
    expect(podFailureHint({ phase: "Pending", schedulingReason: "Unschedulable", schedulingMessage: "0/3 nodes available" })).toMatchObject({
      code: "unschedulable",
      message: expect.stringContaining("Unschedulable"),
    });
    expect(podFailureHint({ phase: "Failed" })).toMatchObject({ code: "unknown" });
  });

  test("shared labels cover every code for the UI", () => {
    for (const code of Object.keys(FAILURE_CODE_META)) expect(failureCodeMeta(code)?.label).toBeTruthy();
    expect(failureCodeMeta("timeout")?.label).toContain("Tempo");
    expect(failureCodeMeta(null)).toBeUndefined();
  });
});

test("Kubernetes.getPod surfaces image-pull and scheduling failures from pod status", async () => {
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async () => JSON.stringify({
    metadata: { uid: "pod-1", labels: { "harness-remote/session": "s1" }, creationTimestamp: new Date().toISOString() },
    status: {
      phase: "Pending",
      conditions: [{ type: "PodScheduled", status: "False", reason: "Unschedulable", message: "0/1 nodes available" }],
      containerStatuses: [{ state: { waiting: { reason: "ErrImagePull", message: "manifest unknown" } } }],
    },
  });
  expect(await kube.getPod("s1")).toMatchObject({
    uid: "pod-1",
    ready: false,
    phase: "Pending",
    waitingReason: "ErrImagePull",
    waitingMessage: "manifest unknown",
    schedulingReason: "Unschedulable",
    schedulingMessage: "0/1 nodes available",
  });
});

test("OpenCode history responses redact secrets before they reach the browser or transcript", async () => {
  const session: Session = {
    id: "b1e8c49f-9ca7-4d2d-889c-ebbf6e731abc",
    state: "running", title: "Example", pod_uid: "pod-a", last_error: null,
  };
  const managedId = "ses_harnessb1e8c49f9ca74d2d889cebbf6e731abc";
  const openCode = new OpenCode(async (_id, _uid, path) => {
    if (path === `/api/session/${managedId}`) return { status: 200, body: "{}" };
    return {
      status: 200,
      body: JSON.stringify({
        data: [{
          info: { role: "assistant" },
          parts: [{ type: "text", text: "leaked github_pat_" + "abcdefghijklmnopqrstuvwxyz0123456789" }],
        }],
      }),
    };
  });
  const response = await openCode.handle(session, "history");
  const payload = await response.json() as { data: { parts: { text: string }[] }[] };
  expect(payload.data[0]!.parts[0]!.text).toBe("leaked [REDACTED]");
  expect(JSON.stringify(payload)).not.toContain("github_pat_");
});
