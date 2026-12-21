/**
 * Where and how session pods run. Defaults harden the pod without changing what the agent can do; the rest is
 * opt-in so a shared cluster can pin sessions to a dedicated node pool or a sandboxed runtime (gVisor, Kata).
 */
export type Toleration = { key: string; operator: "Exists" | "Equal"; value?: string; effect: "NoSchedule" | "PreferNoSchedule" | "NoExecute" };
export type Placement = {
  hardened: boolean;
  runtimeClassName?: string;
  nodeSelector?: Record<string, string>;
  tolerations?: Toleration[];
};

const dnsName = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const labelKey = /^([a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?\/)?[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/;
const labelValue = /^([A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?)?$/;
const effects = ["NoSchedule", "PreferNoSchedule", "NoExecute"] as const;

export function parsePlacement(env: Record<string, string | undefined>): Placement {
  const placement: Placement = { hardened: env.HARNESS_POD_HARDENING !== "0" };
  const runtime = env.HARNESS_RUNTIME_CLASS?.trim();
  if (runtime) {
    if (!dnsName.test(runtime)) throw new Error("HARNESS_RUNTIME_CLASS must be a RuntimeClass name.");
    placement.runtimeClassName = runtime;
  }
  const selector = env.HARNESS_NODE_SELECTOR?.trim();
  if (selector) {
    placement.nodeSelector = Object.fromEntries(selector.split(",").map(pair => {
      const [key, value, extra] = pair.trim().split("=");
      if (!key || value === undefined || extra !== undefined || !labelKey.test(key) || !labelValue.test(value)) {
        throw new Error("HARNESS_NODE_SELECTOR must look like key=value,key2=value2.");
      }
      return [key, value];
    }));
  }
  const tolerations = env.HARNESS_TOLERATIONS?.trim();
  if (tolerations) {
    // key=value:Effect (Equal) or key:Effect (Exists)
    placement.tolerations = tolerations.split(",").map(item => {
      const [target, effect, extra] = item.trim().split(":");
      const [key, value, more] = (target ?? "").split("=");
      if (extra !== undefined || more !== undefined || !key || !labelKey.test(key) || !(effects as readonly string[]).includes(effect ?? "")
        || (value !== undefined && !labelValue.test(value))) {
        throw new Error("HARNESS_TOLERATIONS must look like key=value:NoSchedule,key2:NoExecute.");
      }
      return value === undefined
        ? { key, operator: "Exists", effect: effect as Toleration["effect"] }
        : { key, operator: "Equal", value, effect: effect as Toleration["effect"] };
    });
  }
  return placement;
}

type Container = Record<string, unknown>;
type PodSpec = { containers: Container[]; initContainers?: Container[] } & Record<string, unknown>;

/** Adds scheduling fields and security defaults to a pod spec; the input is not modified. */
export function applyPlacement<T extends PodSpec>(spec: T, placement: Placement): T {
  const secure = (container: Container): Container => {
    if (!placement.hardened) return container;
    const own = (container.securityContext ?? {}) as { capabilities?: { drop?: string[] } };
    const drop = [...new Set(["NET_RAW", ...(own.capabilities?.drop ?? [])])];
    return { ...container, securityContext: { allowPrivilegeEscalation: false, ...own, capabilities: { ...own.capabilities, drop } } };
  };
  return {
    ...spec,
    ...(placement.hardened ? { enableServiceLinks: false, securityContext: { seccompProfile: { type: "RuntimeDefault" } } } : {}),
    ...(placement.runtimeClassName ? { runtimeClassName: placement.runtimeClassName } : {}),
    ...(placement.nodeSelector ? { nodeSelector: placement.nodeSelector } : {}),
    ...(placement.tolerations ? { tolerations: placement.tolerations } : {}),
    containers: spec.containers.map(secure),
    ...(spec.initContainers ? { initContainers: spec.initContainers.map(secure) } : {}),
  };
}
