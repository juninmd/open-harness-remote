import { describe, expect, test } from "bun:test";
import type { Session } from "../src/server/sessions";
import { filterChoices, findReusable, orderChoices, type RepositoryChoice } from "../src/web/app/repositories";

const choice = (provider: "github" | "gitlab", fullName: string): RepositoryChoice => ({ value: `${provider}:${fullName}`, provider, repo: { fullName, defaultBranch: "main", private: true } });
const session = (over: Partial<Session>): Session => ({ id: crypto.randomUUID(), state: "running", title: "t", pod_uid: null, last_error: null, repository_url: "https://github.com/me/app.git", github_pr_url: null, last_activity_at: "2026-12-01T00:00:00Z", ...over } as Session);

describe("repository list", () => {
  const all = [choice("github", "me/api"), choice("github", "me/app"), choice("gitlab", "grp/web")];
  test("puts the last used repository first and keeps the rest in API order", () => {
    expect(orderChoices(all, "github:me/app").map(item => item.value)).toEqual(["github:me/app", "github:me/api", "gitlab:grp/web"]);
    expect(orderChoices(all, "").map(item => item.value)).toEqual(all.map(item => item.value));
  });
  test("filters by every typed term, ignoring case", () => {
    expect(filterChoices(all, "ME APP").map(item => item.repo.fullName)).toEqual(["me/app"]);
    expect(filterChoices(all, "grp").map(item => item.repo.fullName)).toEqual(["grp/web"]);
    expect(filterChoices(all, "  ")).toHaveLength(3);
  });
});

describe("workspace reuse", () => {
  const app = choice("github", "me/app");
  test("reuses the most recently active session of the repository", () => {
    const old = session({ last_activity_at: "2026-11-01T00:00:00Z" });
    const recent = session({ state: "stopped", last_activity_at: "2026-12-05T00:00:00Z" });
    expect(findReusable([old, recent], app)).toBe(recent);
  });
  test("never reuses a session that has a PR, is archived or belongs to another repository or host", () => {
    expect(findReusable([session({ github_pr_url: "https://github.com/me/app/pull/1" })], app)).toBeUndefined();
    expect(findReusable([session({ state: "archived" }), session({ state: "stopping" })], app)).toBeUndefined();
    expect(findReusable([session({ repository_url: "https://github.com/me/app-two.git" })], app)).toBeUndefined();
    expect(findReusable([session({ repository_url: "https://gitlab.com/me/app.git" })], app)).toBeUndefined();
    expect(findReusable([session({ repository_url: "https://gitlab.com/grp/web.git" })], choice("gitlab", "grp/web"))).toBeDefined();
    expect(findReusable([session({ repository_url: "https://github.com/grp/web.git" })], choice("gitlab", "grp/web"))).toBeUndefined();
    expect(findReusable([session({ repository_url: "https://gitlab.com/other/grp/web.git" })], choice("gitlab", "grp/web"))).toBeUndefined();
  });
});
