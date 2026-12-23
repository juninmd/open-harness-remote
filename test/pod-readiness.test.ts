import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { EXECUTOR_START_TIMEOUT_MS, lostReadiness, notReadyForMs } from "../src/server/sessions";

test("reads when a pod last stopped being Ready", async () => {
  const kube = new Kubernetes("harness-test") as any;
  const status = (ready: string, at: string) => JSON.stringify({
    metadata: { uid: "u1", labels: { "harness-remote/session": "s1" }, creationTimestamp: "2026-12-23T10:00:00Z" },
    status: { phase: "Running", conditions: [{ type: "Ready", status: ready, lastTransitionTime: at }] },
  });
  kube.kubectl = async () => status("False", "2026-12-23T13:00:00Z");
  expect(await kube.getPod("s1")).toMatchObject({ ready: false, createdAt: "2026-12-23T10:00:00Z", notReadySince: "2026-12-23T13:00:00Z" });
  kube.kubectl = async () => status("True", "2026-12-23T10:01:00Z");
  expect(await kube.getPod("s1")).toMatchObject({ ready: true, notReadySince: undefined, restartCount: 0 });
  // Pending and unscheduled: no Ready condition yet, so the clock starts at creation.
  kube.kubectl = async () => JSON.stringify({
    metadata: { uid: "u1", labels: { "harness-remote/session": "s1" }, creationTimestamp: "2026-12-23T10:00:00Z" },
    status: { phase: "Pending", conditions: [{ type: "PodScheduled", status: "False" }], containerStatuses: [{ restartCount: 2 }, { restartCount: 7 }] },
  });
  expect(await kube.getPod("s1")).toMatchObject({ ready: false, notReadySince: undefined, restartCount: 7 });
});

test("times an unavailable executor from its last Ready loss, not from pod creation", () => {
  const now = Date.parse("2026-12-23T13:00:30Z");
  const hoursOld = "2026-12-23T10:00:00Z";
  expect(notReadyForMs({ createdAt: hoursOld, notReadySince: "2026-12-23T13:00:00Z" }, now)).toBe(30_000);
  // A pod that never became Ready still times out from creation (slow image pull, failing probe).
  expect(notReadyForMs({ createdAt: hoursOld }, now)).toBeGreaterThan(EXECUTOR_START_TIMEOUT_MS);
  expect(notReadyForMs({}, now)).toBe(0);
});

test("never counts from the future and tells a lost executor from a slow start", () => {
  const now = Date.parse("2026-12-23T13:00:00Z");
  expect(notReadyForMs({ createdAt: "2026-12-23T10:00:00Z", notReadySince: "2026-12-23T13:30:00Z" }, now)).toBe(0);
  expect(lostReadiness({ createdAt: "2026-12-23T10:00:00Z", notReadySince: "2026-12-23T10:00:05Z" })).toBe(false);
  expect(lostReadiness({ createdAt: "2026-12-23T10:00:00Z", notReadySince: "2026-12-23T12:00:00Z" })).toBe(true);
  expect(lostReadiness({ createdAt: "2026-12-23T10:00:00Z", restartCount: 1 })).toBe(true);
});
