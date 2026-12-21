import { describe, expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { parseRunnerConfig } from "../src/server/runner-config";

describe("runner configuration", () => {
  test("defaults keep the pod shape used so far", () => {
    expect(parseRunnerConfig({})).toEqual({
      image: "harness-opencode:2.4.5",
      storageClass: "local-path",
      storageSize: "1Gi",
      imagePullSecrets: [{ name: "ghcr-pull-secret" }],
      agentResources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "1", memory: "768Mi" } },
      validationResources: { requests: { cpu: "100m", memory: "256Mi" }, limits: { cpu: "2", memory: "2Gi" } },
    });
  });

  test("an empty pull secret means a public runner image", () => {
    expect(parseRunnerConfig({ HARNESS_IMAGE_PULL_SECRET: "" }).imagePullSecrets).toEqual([]);
  });

  test.each([
    ["HARNESS_SESSION_STORAGE", "lots"],
    ["HARNESS_SESSION_STORAGE", "0Gi"],
    ["HARNESS_IMAGE_PULL_SECRET", "Not Valid"],
    ["HARNESS_STORAGE_CLASS", "-x"],
    ["HARNESS_RUNNER_MEMORY_LIMIT", "768MB"],
    ["HARNESS_RUNNER_CPU_LIMIT", "one"],
    ["HARNESS_VALIDATION_MEMORY_LIMIT", "2 Gi"],
  ])("rejects %s=%s at startup", (name, value) => {
    expect(() => parseRunnerConfig({ [name]: value })).toThrow(name);
  });

  test("the session PVC and pod use the configured values", async () => {
    const config = parseRunnerConfig({
      HARNESS_RUNNER_IMAGE: "registry.example.com/runner:1",
      HARNESS_STORAGE_CLASS: "fast",
      HARNESS_SESSION_STORAGE: "20Gi",
      HARNESS_IMAGE_PULL_SECRET: "registry-key",
      HARNESS_RUNNER_CPU_LIMIT: "3",
      HARNESS_RUNNER_MEMORY_LIMIT: "4Gi",
    });
    const kube = new Kubernetes("harness-test", undefined, undefined, undefined, config) as any;
    const created: any[] = [];
    kube.kubectl = async (args: string[], body?: any) => { if (args[0] === "create") created.push(body); return ""; };
    kube.ensureAuthSecret = async () => "auth";
    kube.ensureProviderSecret = async () => undefined;
    kube.ensureWorkspaceSecret = async () => undefined;
    const id = "0123456789abcdef0123456789abcdef";
    await kube.ensureVolume(id);
    await kube.createPod(id);
    const pvc = created.find(item => item.kind === "PersistentVolumeClaim");
    expect(pvc.spec).toMatchObject({ storageClassName: "fast", resources: { requests: { storage: "20Gi" } } });
    const pod = created.find(item => item.kind === "Pod");
    expect(pod.spec.imagePullSecrets).toEqual([{ name: "registry-key" }]);
    expect(new Set([...pod.spec.initContainers, ...pod.spec.containers].map((item: any) => item.image))).toEqual(new Set(["registry.example.com/runner:1"]));
    // The workspace step clones the repository and runs the baseline checks, so it needs the agent's own limits.
    for (const name of ["workspace", "opencode"]) {
      const container = [...pod.spec.initContainers, ...pod.spec.containers].find((item: any) => item.name === name);
      expect(container.resources.limits).toEqual({ cpu: "3", memory: "4Gi" });
    }
  });
});
