import { describe, expect, test } from "bun:test";
import {
  ConflictResolver,
  buildConflictResolutionPrompt,
  fetchGitHubPrConflict,
  parseConflictPayload,
  type ConflictSession,
} from "../src/server/conflict-resolver";

const session: ConflictSession = {
  id: "11111111-2222-4333-8444-555555555555",
  owner: "github:1",
  title: "Add payment",
  prUrl: "https://github.com/o/r/pull/12",
  branchName: "harness/1234abcd",
  repositoryUrl: "https://github.com/o/r.git",
  baseBranch: "main",
};

describe("conflict resolution prompt", () => {
  test("uses --force-with-lease and never bare --force, and forbids new PRs/features", () => {
    const prompt = buildConflictResolutionPrompt(session);
    expect(prompt).toContain("--force-with-lease");
    expect(prompt).toContain("git rebase origin/main");
    expect(prompt).toContain("harness/1234abcd");
    expect(prompt).toContain(session.prUrl);
    expect(prompt).toContain("Do NOT add new features");
    for (const line of prompt.split("\n")) {
      expect(/git push .*--force(?!-with-lease)/.test(line), line).toBe(false);
    }
  });

  test("parseConflictPayload detects mergeable=false, mergeable_state=dirty and GitLab has_conflicts", () => {
    expect(parseConflictPayload({ mergeable: false })).toBe(true);
    expect(parseConflictPayload({ mergeable: null, mergeable_state: "dirty" })).toBe(true);
    expect(parseConflictPayload({ has_conflicts: true })).toBe(true);
    expect(parseConflictPayload({ mergeable: true, mergeable_state: "clean" })).toBe(false);
    expect(parseConflictPayload({ mergeable: null, mergeable_state: "unknown" })).toBe(false);
  });

  test("fetchGitHubPrConflict returns conflict state and head commit key", async () => {
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.github.com/repos/o/r/pulls/12");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok");
      return Response.json({ mergeable: false, head: { sha: "a".repeat(40) } });
    }) as unknown as typeof fetch;
    expect(await fetchGitHubPrConflict("https://github.com/o/r.git", 12, "tok", fake)).toEqual({
      conflicting: true, key: "a".repeat(40),
    });
    expect(await fetchGitHubPrConflict("https://gitlab.com/o/r", 12, "tok", fake)).toEqual({ conflicting: false });
    expect(await fetchGitHubPrConflict("https://github.com/o/r", 12, "tok", (async () => new Response("", { status: 500 })) as unknown as typeof fetch))
      .toEqual({ conflicting: false });
    expect(await fetchGitHubPrConflict("https://github.com/o/r", 12, "tok", (async () => { throw new Error("offline"); }) as unknown as typeof fetch))
      .toEqual({ conflicting: false });
  });
});

describe("ConflictResolver", () => {
  function harness(overrides: {
    sessions?: ConflictSession[];
    conflicting?: boolean;
    key?: string;
    busy?: boolean;
  } = {}) {
    let now = 10_000_000;
    const sessions = overrides.sessions ?? [session];
    const prompts: string[] = [];
    const notes: string[] = [];
    let conflicting = overrides.conflicting ?? true;
    let key = overrides.key ?? "head-1";
    const resolver = new ConflictResolver({
      listSessions: async () => sessions,
      check: async () => ({ conflicting, key }),
      isBusy: () => overrides.busy ?? false,
      relaunch: async (_s, prompt) => { prompts.push(prompt); },
      notify: async (_s, message) => { notes.push(message); },
      now: () => now,
    }, 300_000);
    return {
      resolver,
      prompts,
      notes,
      advance(ms: number) { now += ms; },
      setConflict(value: boolean) { conflicting = value; },
      setKey(value: string) { key = value; },
    };
  }

  test("relaunches once per conflicting head commit and not for non-conflicts or busy sessions", async () => {
    const h = harness();
    await h.resolver.check(10_000_000);
    await h.resolver.check(10_000_000);
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toContain("--force-with-lease");
    // A new head commit allows another resolution attempt after the throttle interval.
    h.setKey("head-2");
    h.advance(300_000);
    await h.resolver.check();
    expect(h.prompts).toHaveLength(2);
    // Busy and clean sessions are skipped.
    h.setKey("head-3");
    const busy = harness({ busy: true });
    await busy.resolver.check(10_000_000);
    expect(busy.prompts).toHaveLength(0);
    const clean = harness({ conflicting: false });
    await clean.resolver.check(10_000_000);
    expect(clean.prompts).toHaveLength(0);
  });

  test("throttles repeated checks within the interval", async () => {
    const h = harness();
    await h.resolver.check(10_000_000);
    h.setKey("head-2");
    h.advance(60_000);
    await h.resolver.check();
    expect(h.prompts).toHaveLength(1);
    h.advance(240_000);
    await h.resolver.check();
    expect(h.prompts).toHaveLength(2);
  });

  test("relaunch failures notify instead of throwing and later errors are isolated per session", async () => {
    let fail = true;
    const notes: string[] = [];
    const resolver = new ConflictResolver({
      listSessions: async () => [session],
      check: async () => ({ conflicting: true, key: "head-1" }),
      isBusy: () => false,
      relaunch: async () => { if (fail) throw new Error("Sem vagas"); },
      notify: async (_s, message) => { notes.push(message); },
    }, 0);
    await resolver.check();
    expect(notes[0]).toContain("não foi possível retomar a sessão");
    expect(notes[0]).toContain("Sem vagas");
    // Same key is remembered even after failure, so it does not hammer retries.
    fail = false;
    await resolver.check();
    expect(notes).toHaveLength(1);
  });

  test("forgets sessions removed from the candidate list", async () => {
    let sessions = [session];
    const prompts: string[] = [];
    const resolver = new ConflictResolver({
      listSessions: async () => sessions,
      check: async () => ({ conflicting: true, key: "head-1" }),
      isBusy: () => false,
      relaunch: async (_s, prompt) => { prompts.push(prompt); },
    }, 0);
    await resolver.check();
    sessions = [];
    await resolver.check();
    sessions = [session];
    await resolver.check();
    expect(prompts).toHaveLength(2);
  });
});
