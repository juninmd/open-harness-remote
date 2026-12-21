import { describe, expect, test } from "bun:test";
import { doctorExitCode, fetchDoctorReport } from "../src/server/doctor-cli";
import {
  buildOpenCodeDoctorReport, formatDoctorReport, inspectOpenCode, parseOpenCodeVersion,
  type DoctorProfileFacts,
} from "../src/server/opencode-doctor";
import { OpenCode } from "../src/server/opencode";
import type { Session } from "../src/server/sessions";

const profile = (over: Partial<DoctorProfileFacts> = {}): DoctorProfileFacts => ({
  goKeyConfigured: false,
  litellmConfigured: false,
  litellmModelCount: 0,
  githubConfigured: false,
  gitlabConfigured: false,
  githubTokenStatus: "unknown",
  gitlabTokenStatus: "unknown",
  customProviderCount: 0,
  defaultModel: null,
  permissionMode: "default",
  ...over,
});

describe("OpenCode doctor", () => {
  test("reports a healthy running executor with credentials, valid token and catalog", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    const report = buildOpenCodeDoctorReport({
      image: "harness-opencode:2.4.5",
      runningSessionId: "s1",
      version: "2.4.5",
      probeError: null,
      catalog: { providers: 2, models: 12, providerIds: ["litellm", "opencode-go"] },
      profile: profile({
        goKeyConfigured: true,
        litellmConfigured: true,
        litellmModelCount: 4,
        githubConfigured: true,
        githubTokenStatus: "valid",
        defaultModel: "opencode-go/kimi",
      }),
    }, now);
    expect(report).toMatchObject({ engine: "opencode", version: "2.4.5", generation: "v2", image: "harness-opencode:2.4.5" });
    expect(report.checkedAt).toBe(now.toISOString());
    expect(report.checks.map(check => check.id)).toEqual(["binary", "transport", "auth", "token", "gateway", "catalog"]);
    expect(report.checks.every(check => check.status === "ok")).toBe(true);
    expect(JSON.stringify(report)).not.toContain("sk-");
    expect(formatDoctorReport(report)).toContain("OpenCode 2.4.5");
    expect(doctorExitCode(report)).toBe(0);
  });

  test("warns without an active session and flags expired tokens and missing credentials", () => {
    const report = buildOpenCodeDoctorReport({
      image: "harness-opencode:2.4.5",
      runningSessionId: null,
      version: null,
      probeError: null,
      catalog: null,
      profile: profile({ githubConfigured: true, githubTokenStatus: "invalid", gitlabConfigured: true, gitlabTokenStatus: "unknown" }),
    });
    expect(report.checks.find(check => check.id === "binary")?.status).toBe("warn");
    expect(report.checks.find(check => check.id === "auth")?.status).toBe("warn");
    expect(report.checks.find(check => check.id === "token")).toMatchObject({ status: "error", detail: expect.stringContaining("GitHub") });
    expect(report.checks.find(check => check.id === "catalog")?.status).toBe("warn");
    expect(doctorExitCode(report)).toBe(1);
  });

  test("reports an unavailable CLI and an empty catalog as errors", async () => {
    const failed = await inspectOpenCode({
      image: "harness-opencode:2.4.5",
      runningSessionId: "s1",
      profile: profile({ goKeyConfigured: true }),
      probe: async () => { throw new Error("opencode: not found"); },
    });
    expect(failed.checks.find(check => check.id === "binary")).toMatchObject({ status: "error", hint: expect.stringContaining("imagem") });

    const empty = await inspectOpenCode({
      image: "harness-opencode:2.4.5",
      runningSessionId: "s1",
      profile: profile({ goKeyConfigured: true }),
      probe: async () => ({ version: "1.18.4", catalog: { providers: 0, models: 0, providerIds: [] } }),
    });
    expect(empty.generation).toBe("v1");
    expect(empty.checks.find(check => check.id === "catalog")?.status).toBe("error");

    const unreachable = await inspectOpenCode({
      image: "harness-opencode:2.4.5",
      runningSessionId: "s1",
      profile: profile(),
      probe: async () => { throw new Error("kubectl exec failed"); },
    });
    expect(unreachable.checks.find(check => check.id === "binary")?.status).toBe("error");
  });

  test("parses versions from CLI output and only returns clean tokens", () => {
    expect(parseOpenCodeVersion("opencode 2.4.5\n")).toBe("2.4.5");
    expect(parseOpenCodeVersion("1.18.4-dev.1")).toBe("1.18.4-dev.1");
    expect(parseOpenCodeVersion("no version here")).toBeNull();
  });

  test("OpenCode.catalog counts providers and models without leaking provider options", async () => {
    const session: Session = { id: "s", state: "running", title: "t", pod_uid: "pod-a", last_error: null };
    const openCode = new OpenCode(async (_id, _uid, path) => {
      expect(path).toBe("/api/model");
      return {
        status: 200,
        body: JSON.stringify({
          data: [
            { id: "a", providerID: "opencode-go", settings: { apiKey: "secret" } },
            { id: "b", providerID: "opencode-go", settings: { apiKey: "secret" } },
            { id: "c", providerID: "litellm", settings: { apiKey: "secret" } },
          ],
        }),
      };
    });
    expect(await openCode.catalog(session)).toEqual({ providers: 2, models: 3, providerIds: ["litellm", "opencode-go"] });
    expect(await openCode.catalog({ ...session, state: "stopped" })).toBeNull();
  });

  test("CLI helper calls /api/doctor with the supplied credential and reports failures", async () => {
    const report = buildOpenCodeDoctorReport({
      image: "img:1", runningSessionId: null, version: null, probeError: null, catalog: null, profile: profile(),
    });
    const seen: { url: string; headers: Headers }[] = [];
    const fetched = await fetchDoctorReport({
      origin: "https://harness.example.test/",
      apiToken: "token-fixture",
      fetchImpl: (async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: new Headers(init?.headers) });
        return Response.json(report);
      }) as unknown as typeof fetch,
    });
    expect(fetched.engine).toBe("opencode");
    expect(seen[0]!.url).toBe("https://harness.example.test/api/doctor");
    expect(seen[0]!.headers.get("Authorization")).toBe("Bearer token-fixture");
    await expect(fetchDoctorReport({
      origin: "https://harness.example.test",
      sessionCookie: "cookie-fixture",
      fetchImpl: (async () => Response.json({ error: "Entre para continuar." }, { status: 401 })) as unknown as typeof fetch,
    })).rejects.toThrow("Entre para continuar.");
  });
});
