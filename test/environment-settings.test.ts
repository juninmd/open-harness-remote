import { describe, expect, test } from "bun:test";
import {
  buildEgressNetworkPolicy,
  decryptEnvVars,
  egressPolicyName,
  encryptEnvVars,
  EnvironmentSettings,
  EnvironmentSettingsInputError,
  renderEgressNetworkPolicy,
  resolveEgressRules,
  validateEnvironmentSettingsUpdate,
  type EgressRule,
  type EgressSyncStatus,
  type EnvironmentSettingsStore,
  type StoredEnvironmentSettings,
} from "../src/server/environment-settings";
import { Kubernetes } from "../src/server/kubernetes";

const SECRET = "a".repeat(32);

function memoryStore(): EnvironmentSettingsStore {
  const rows = new Map<string, StoredEnvironmentSettings>();
  return {
    async read(envId, ownerId) {
      return rows.get(`${envId}:${ownerId}`) ?? null;
    },
    async save(envId, ownerId, value) {
      const updatedAt = "2026-12-24T19:00:00.000Z";
      rows.set(`${envId}:${ownerId}`, { ...value, updatedAt });
      return updatedAt;
    },
  };
}

describe("environment settings validation", () => {
  test("accepts valid env vars and egress rules", () => {
    const parsed = validateEnvironmentSettingsUpdate({
      envVars: [
        { name: "API_BASE_URL", value: "https://api.example.com", secret: false },
        { name: "STRIPE_TEST_KEY", value: "sk_test_123", secret: true },
      ],
      egressAllowlist: [
        { target: "api.example.com", ports: "443, 8443", note: "API externa" },
        { target: "*.example.com", ports: [443] },
        { target: "203.0.113.10", ports: [443] },
        { target: "203.0.113.0/24", ports: [] },
      ],
    });
    expect(parsed.envVars).toHaveLength(2);
    expect(parsed.egressAllowlist?.[0]).toEqual({ target: "api.example.com", ports: [443, 8443], note: "API externa" });
    expect(parsed.egressAllowlist?.[2]?.target).toBe("203.0.113.10");
  });

  test("rejects reserved, invalid, duplicate and null-byte env vars", () => {
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "HARNESS_GITHUB_TOKEN", value: "x" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "OPENCODE_PASSWORD", value: "x" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "XDG_CONFIG_HOME", value: "/tmp" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "123BAD", value: "x" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "DUP", value: "1" }, { name: "DUP", value: "2" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ envVars: [{ name: "NULL_BYTE", value: "a\0b" }] })).toThrow(EnvironmentSettingsInputError);
  });

  test("rejects broad/metadata egress rules, schemes and bad ports", () => {
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "0.0.0.0/0" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "169.254.169.254" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "169.254.0.0/16" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "https://api.example.com" }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "api.example.com", ports: [70000] }] })).toThrow(EnvironmentSettingsInputError);
    expect(() => validateEnvironmentSettingsUpdate({ egressAllowlist: [{ target: "api.example.com" }, { target: "API.EXAMPLE.COM" }] })).toThrow(EnvironmentSettingsInputError);
  });
});

describe("environment settings encryption and service", () => {
  test("encrypts and decrypts env vars with AES-256-GCM", () => {
    const items = [{ name: "API_TOKEN", value: "super-secret", secret: true }];
    const encoded = encryptEnvVars(items, SECRET);
    expect(encoded.startsWith("v1:")).toBe(true);
    expect(encoded).not.toContain("super-secret");
    expect(decryptEnvVars(encoded, SECRET)).toEqual(items);
  });

  test("rejects a stored value whose authentication tag was shortened", () => {
    const [version, iv, tag, data] = encryptEnvVars([{ name: "API_TOKEN", value: "super-secret", secret: true }], SECRET).split(":");
    const shortTag = Buffer.from(tag!, "base64").subarray(0, 4).toString("base64");
    expect(() => decryptEnvVars([version, iv, shortTag, data].join(":"), SECRET)).toThrow();
  });

  test("never exposes secret values in publicView and preserves existing secrets on blank update", async () => {
    const appliedCalls: EgressRule[][] = [];
    const applier = {
      async apply(ownerId: string, rules: EgressRule[]): Promise<EgressSyncStatus> {
        appliedCalls.push(rules);
        return {
          applied: true,
          policyName: egressPolicyName(ownerId),
          appliedCidrCount: rules.length,
          resolvedHostCount: 1,
          pendingHostnames: [],
          syncedAt: "2026-12-24T19:00:00.000Z",
        };
      },
    };
    const service = new EnvironmentSettings(memoryStore(), "harness-sessions", "harness-sessions", SECRET, applier);
    const saved = await service.update("user-1", {
      envVars: [
        { name: "PUBLIC_FLAG", value: "on", secret: false },
        { name: "PRIVATE_TOKEN", value: "top-secret", secret: true },
      ],
      egressAllowlist: [{ target: "api.example.com", ports: [443], note: "API" }],
    });
    expect(saved.envVars).toEqual([
      { name: "PUBLIC_FLAG", value: "on", secret: false, configured: true },
      { name: "PRIVATE_TOKEN", secret: true, configured: true },
    ]);
    expect(saved.egressSync.applied).toBe(true);
    expect(appliedCalls).toHaveLength(1);

    const updated = await service.update("user-1", {
      envVars: [
        { name: "PUBLIC_FLAG", value: "off", secret: false },
        { name: "PRIVATE_TOKEN", value: "", secret: true, keepExisting: true },
      ],
    });
    expect(updated.envVars.find(v => v.name === "PRIVATE_TOKEN")?.configured).toBe(true);
    expect(updated.envVars.find(v => v.name === "PRIVATE_TOKEN")?.value).toBeUndefined();
    expect(appliedCalls).toHaveLength(2);
    expect(await service.runtimeEnv("user-1")).toEqual({
      PUBLIC_FLAG: "off",
      PRIVATE_TOKEN: "top-secret",
    });
  });

  test("preserves saved settings even if automatic egress apply fails", async () => {
    const service = new EnvironmentSettings(memoryStore(), "harness-sessions", "harness-sessions", SECRET, {
      async apply() { throw new Error("RBAC denied"); },
    });
    const saved = await service.update("user-1", {
      egressAllowlist: [{ target: "203.0.113.10", ports: [443], note: "GW" }],
    });
    expect(saved.egressAllowlist).toHaveLength(1);
    expect(saved.egressSync.applied).toBe(false);
    expect(saved.egressSync.error).toContain("RBAC denied");
  });

  test("resolves exact hostnames to IPv4 CIDRs and flags wildcards as pending", async () => {
    const resolved = await resolveEgressRules(
      [
        { target: "203.0.113.10", ports: [443], note: "Static" },
        { target: "api.example.com", ports: [443], note: "API" },
        { target: "*.example.com", ports: [443], note: "Wildcard" },
      ],
      async host => host === "api.example.com" ? ["198.51.100.7", "169.254.169.254"] : [],
    );
    expect(resolved.resolvedHostCount).toBe(1);
    expect(resolved.cidrs.map(item => item.cidr)).toEqual(["203.0.113.10/32", "198.51.100.7/32"]);
    expect(resolved.pendingHostnames).toEqual(["*.example.com"]);
  });

  test("renders NetworkPolicy YAML with ipBlock rules and hostname comments", () => {
    const rules: EgressRule[] = [
      { target: "203.0.113.10", ports: [443], note: "Gateway" },
      { target: "api.example.com", ports: [443], note: "External API" },
    ];
    const yaml = renderEgressNetworkPolicy("harness-sessions", rules);
    expect(yaml).toContain("kind: NetworkPolicy");
    expect(yaml).toContain("namespace: harness-sessions");
    expect(yaml).toContain("cidr: 203.0.113.10/32");
    expect(yaml).toContain("port: 443");
    expect(yaml).toContain("# - api.example.com (TCP 443) — External API");
  });

  test("builds structured Kubernetes NetworkPolicy manifest", () => {
    const manifest = buildEgressNetworkPolicy("harness-sessions", "session-egress-test", [
      { cidr: "203.0.113.10/32", ports: [443], note: "GW" },
    ]);
    expect(manifest.metadata.labels["app.kubernetes.io/managed-by"]).toBe("harness-remote");
    expect(manifest.spec.policyTypes).toEqual(["Egress"]);
    expect(manifest.spec.egress).toHaveLength(2);
  });
});

describe("Kubernetes.syncEgressPolicy", () => {
  test("creates, replaces and deletes managed NetworkPolicy via kubectl array args", async () => {
    const kube = new Kubernetes("harness-sessions");
    const calls: Array<{ args: string[]; input?: unknown }> = [];
    let existing = "";
    (kube as unknown as { kubectl: (args: string[], input?: unknown) => Promise<string> }).kubectl = async (args, input) => {
      calls.push({ args, input });
      if (args[0] === "get") return existing;
      return "";
    };

    const lookup = async (host: string) => host === "api.example.com" ? ["198.51.100.42"] : [];
    const created = await kube.syncEgressPolicy("owner-1", [{ target: "api.example.com", ports: [443], note: "API" }], lookup);
    expect(created.applied).toBe(true);
    expect(created.appliedCidrCount).toBe(1);
    expect(created.resolvedHostCount).toBe(1);
    expect(calls[1]?.args).toEqual(["create", "-f", "-"]);

    existing = JSON.stringify({
      metadata: {
        uid: "uid-1",
        resourceVersion: "42",
        labels: { "app.kubernetes.io/managed-by": "harness-remote" },
      },
    });
    const replaced = await kube.syncEgressPolicy("owner-1", [{ target: "203.0.113.0/24", ports: [443], note: "CIDR" }], lookup);
    expect(replaced.applied).toBe(true);
    expect(calls[3]?.args).toEqual(["replace", "-f", "-"]);

    const deleted = await kube.syncEgressPolicy("owner-1", [], lookup);
    expect(deleted.applied).toBe(true);
    expect(deleted.appliedCidrCount).toBe(0);
    expect(calls[4]?.args).toEqual(["delete", "networkpolicy", egressPolicyName("owner-1"), "--ignore-not-found"]);
  });
});
