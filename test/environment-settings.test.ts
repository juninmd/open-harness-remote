import { describe, expect, test } from "bun:test";
import {
  decryptEnvVars,
  encryptEnvVars,
  EnvironmentSettings,
  EnvironmentSettingsInputError,
  renderEgressNetworkPolicy,
  validateEnvironmentSettingsUpdate,
  type EgressRule,
  type EnvironmentSettingsStore,
  type StoredEnvironmentSettings,
} from "../src/server/environment-settings";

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

  test("never exposes secret values in publicView and preserves existing secrets on blank update", async () => {
    const service = new EnvironmentSettings(memoryStore(), "harness-sessions", "harness-sessions", SECRET);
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

    const updated = await service.update("user-1", {
      envVars: [
        { name: "PUBLIC_FLAG", value: "off", secret: false },
        { name: "PRIVATE_TOKEN", value: "", secret: true, keepExisting: true },
      ],
    });
    expect(updated.envVars.find(v => v.name === "PRIVATE_TOKEN")?.configured).toBe(true);
    expect(updated.envVars.find(v => v.name === "PRIVATE_TOKEN")?.value).toBeUndefined();
    expect(await service.runtimeEnv("user-1")).toEqual({
      PUBLIC_FLAG: "off",
      PRIVATE_TOKEN: "top-secret",
    });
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
});
