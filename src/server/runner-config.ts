/** Image, storage and compute of session pods. Every value has a default and can be set per installation. */
export type Resources = { requests: { cpu: string; memory: string }; limits: { cpu: string; memory: string } };
export type RunnerConfig = {
  image: string;
  storageClass: string;
  storageSize: string;
  imagePullSecrets: { name: string }[];
  /** The OpenCode container and the init step that clones the repository and runs the baseline checks. */
  agentResources: Resources;
  /** The one-off pod that runs the repository's own checks. */
  validationResources: Resources;
};

const kubernetesName = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const memoryQuantity = /^[1-9][0-9]*(Ki|Mi|Gi|Ti)$/;
const cpuQuantity = /^([1-9][0-9]*m|[1-9][0-9]*(\.[0-9]{1,3})?|0\.[0-9]{0,2}[1-9])$/;

export function parseRunnerConfig(env: Record<string, string | undefined>): RunnerConfig {
  const read = (name: string, fallback: string, pattern: RegExp, expected: string) => {
    const value = env[name]?.trim() || fallback;
    if (!pattern.test(value)) throw new Error(`${name} must be ${expected}.`);
    return value;
  };
  const memory = (name: string, fallback: string) => read(name, fallback, memoryQuantity, "a size such as 768Mi or 2Gi");
  const cpu = (name: string, fallback: string) => read(name, fallback, cpuQuantity, "a CPU amount such as 500m or 2");
  // Set but empty means the runner image is public and needs no credentials.
  const pullSecret = env.HARNESS_IMAGE_PULL_SECRET?.trim() ?? "ghcr-pull-secret";
  if (pullSecret && !kubernetesName.test(pullSecret)) throw new Error("HARNESS_IMAGE_PULL_SECRET must be a Secret name or empty.");
  return {
    image: env.HARNESS_RUNNER_IMAGE?.trim() || "harness-opencode:2.4.5",
    storageClass: read("HARNESS_STORAGE_CLASS", "local-path", kubernetesName, "a StorageClass name"),
    storageSize: memory("HARNESS_SESSION_STORAGE", "1Gi"),
    imagePullSecrets: pullSecret ? [{ name: pullSecret }] : [],
    agentResources: {
      requests: { cpu: cpu("HARNESS_RUNNER_CPU_REQUEST", "100m"), memory: memory("HARNESS_RUNNER_MEMORY_REQUEST", "256Mi") },
      limits: { cpu: cpu("HARNESS_RUNNER_CPU_LIMIT", "1"), memory: memory("HARNESS_RUNNER_MEMORY_LIMIT", "768Mi") },
    },
    validationResources: {
      requests: { cpu: "100m", memory: "256Mi" },
      limits: { cpu: cpu("HARNESS_VALIDATION_CPU_LIMIT", "2"), memory: memory("HARNESS_VALIDATION_MEMORY_LIMIT", "2Gi") },
    },
  };
}
