import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { applyPlacement, parsePlacement } from "../src/server/placement";

async function createdPod(placement?: Parameters<typeof parsePlacement>[0]) {
  const created: any[] = [];
  const kube = new Kubernetes("harness-test", undefined, undefined, placement ? parsePlacement(placement) : undefined) as any;
  kube.kubectl = async (args: string[], body?: any) => { if (args[0] === "create" && body) created.push(body); return ""; };
  await kube.createPod(crypto.randomUUID(), { env: { HARNESS_SKILL_REPOS: "https://github.com/a/b" } });
  return created.find(item => item.kind === "Pod").spec;
}

test("session pods are hardened by default, including init containers, without dropping capabilities the agent needs", async () => {
  const spec = await createdPod();
  expect(spec.securityContext).toEqual({ seccompProfile: { type: "RuntimeDefault" } });
  expect(spec.enableServiceLinks).toBe(false);
  expect(spec.containers.length + spec.initContainers.length).toBeGreaterThan(3);
  for (const container of [...spec.containers, ...spec.initContainers]) {
    expect(container.securityContext).toEqual({ allowPrivilegeEscalation: false, capabilities: { drop: ["NET_RAW"] } });
  }
  expect(spec.runtimeClassName).toBeUndefined();
});

test("a shared cluster can pin sessions to a node pool and a sandboxed runtime", async () => {
  const spec = await createdPod({
    HARNESS_RUNTIME_CLASS: "gvisor",
    HARNESS_NODE_SELECTOR: "pool=sessions,topology.kubernetes.io/zone=a",
    HARNESS_TOLERATIONS: "dedicated=sessions:NoSchedule,spot:PreferNoSchedule",
  });
  expect(spec.runtimeClassName).toBe("gvisor");
  expect(spec.nodeSelector).toEqual({ pool: "sessions", "topology.kubernetes.io/zone": "a" });
  expect(spec.tolerations).toEqual([
    { key: "dedicated", operator: "Equal", value: "sessions", effect: "NoSchedule" },
    { key: "spot", operator: "Exists", effect: "PreferNoSchedule" },
  ]);
});

test("HARNESS_POD_HARDENING=0 is the escape hatch for images that need the old defaults", async () => {
  const spec = await createdPod({ HARNESS_POD_HARDENING: "0" });
  expect(spec.securityContext).toBeUndefined();
  expect(spec.containers[0].securityContext).toBeUndefined();
});

test("invalid placement settings fail at startup instead of producing a pod the API rejects", () => {
  for (const env of [
    { HARNESS_RUNTIME_CLASS: "Not Valid" },
    { HARNESS_NODE_SELECTOR: "pool" },
    { HARNESS_NODE_SELECTOR: "a=b=c" },
    { HARNESS_NODE_SELECTOR: "bad key=x" },
    { HARNESS_TOLERATIONS: "k=v:Sometimes" },
    { HARNESS_TOLERATIONS: "k=v" },
  ]) expect(() => parsePlacement(env)).toThrow();
});

test("applyPlacement keeps a container's own securityContext settings and does not mutate its input", () => {
  const input = { containers: [{ name: "a", securityContext: { allowPrivilegeEscalation: true, capabilities: { drop: ["MKNOD"] } } }] };
  const result = applyPlacement(input, { hardened: true });
  expect(result.containers[0].securityContext).toMatchObject({ allowPrivilegeEscalation: true, capabilities: { drop: ["NET_RAW", "MKNOD"] } });
  expect(input.containers[0].securityContext).toEqual({ allowPrivilegeEscalation: true, capabilities: { drop: ["MKNOD"] } });
});
