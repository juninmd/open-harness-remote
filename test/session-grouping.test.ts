import { describe, expect, test } from "bun:test";
import {
  ALL_REPOS,
  COLLAPSED_PROJECTS_STORAGE_KEY,
  filterSessionsByRepository,
  groupSessionsByRepository,
  loadCollapsedProjects,
  loadGroupByRepo,
  loadRepoFilter,
  parseCollapsedProjects,
  parseGroupByRepo,
  parseRepoFilter,
  REPO_FILTER_STORAGE_KEY,
  repositoryOptions,
  saveCollapsedProjects,
  saveGroupByRepo,
  saveRepoFilter,
  serializeCollapsedProjects,
  setAllProjectsCollapsed,
  summarizeProjectGroup,
  toggleCollapsedProject,
  GROUP_BY_REPO_STORAGE_KEY,
} from "../src/web/pages/sessions/sessionList";
import type { SessionItem } from "../src/web/pages/sessions/SessionCard";
import { selectSidebarSessions, sidebarRepoName, sidebarSessionStatus } from "../src/web/app/sidebarSessionList";

const base = {
  pod_uid: null,
  last_error: null,
  default_branch: "main",
  work_branch: "harness/abc12345",
  github_pr_number: null,
  github_pr_url: null,
};

const sessions: SessionItem[] = [
  { ...base, id: "site-1", title: "Corrigir login", state: "running", repository_url: "https://github.com/acme/site.git", last_activity_at: "2026-12-24T10:00:00Z" },
  { ...base, id: "api-1", title: "Retry no gateway", state: "running", repository_url: "https://github.com/acme/api.git", last_activity_at: "2026-12-24T09:00:00Z" },
  { ...base, id: "site-2", title: "Documentação", state: "stopped", repository_url: "https://github.com/acme/site.git", last_activity_at: "2026-12-24T08:00:00Z" },
  { ...base, id: "tools-1", title: "Timeout no deploy", state: "starting", repository_url: "https://github.com/acme/tools.git", last_activity_at: "2026-12-24T11:00:00Z" },
  { ...base, id: "empty-1", title: "Rascunho", state: "stopped", repository_url: null, last_activity_at: "2026-12-24T07:00:00Z" },
];

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

describe("session repository filter", () => {
  test("lists repositories with counts, alphabetical and ephemeral last", () => {
    expect(repositoryOptions(sessions)).toEqual([
      { key: "https://github.com/acme/api.git", label: "acme/api", count: 1 },
      { key: "https://github.com/acme/site.git", label: "acme/site", count: 2 },
      { key: "https://github.com/acme/tools.git", label: "acme/tools", count: 1 },
      { key: "", label: "Sem repositório", count: 1 },
    ]);
  });

  test("filters one repository and keeps ALL_REPOS as a copy", () => {
    const repo = "https://github.com/acme/site.git";
    expect(filterSessionsByRepository(sessions, repo).map(item => item.id)).toEqual(["site-1", "site-2"]);
    expect(filterSessionsByRepository(sessions, ALL_REPOS).map(item => item.id)).toEqual(sessions.map(item => item.id));
    expect(filterSessionsByRepository(sessions, "missing")).toEqual([]);
  });
});

describe("session repository grouping", () => {
  test("keeps repository order, counts sessions and pinned items on top inside each group", () => {
    const groups = groupSessionsByRepository(sessions, new Set(["site-2"]));
    expect(groups.map(group => [group.label, group.count, group.sessions.map(item => item.id)])).toEqual([
      ["acme/api", 1, ["api-1"]],
      ["acme/site", 2, ["site-2", "site-1"]],
      ["acme/tools", 1, ["tools-1"]],
      ["Sem repositório", 1, ["empty-1"]],
    ]);
    for (const group of groups) expect(group.count).toBe(group.sessions.length);
    expect(groups.map(group => group.label)).toContain(repositoryOptions(sessions)[0]!.label);
  });

  test("returns no groups for an empty list", () => {
    expect(groupSessionsByRepository([], new Set())).toEqual([]);
  });
});

describe("repository preference storage", () => {
  test("round-trips grouping and repo filter, tolerating invalid values", () => {
    const store = memory();
    expect(loadGroupByRepo(store)).toBe(false);
    saveGroupByRepo(true, store);
    expect(store.data.get(GROUP_BY_REPO_STORAGE_KEY)).toBe("true");
    expect(loadGroupByRepo(store)).toBe(true);
    saveGroupByRepo(false, store);
    expect(loadGroupByRepo(store)).toBe(false);

    expect(parseGroupByRepo("1")).toBe(true);
    expect(parseGroupByRepo("yes")).toBe(false);

    expect(loadRepoFilter(store)).toBe(ALL_REPOS);
    saveRepoFilter("https://github.com/acme/site.git", store);
    expect(store.data.get(REPO_FILTER_STORAGE_KEY)).toBe("https://github.com/acme/site.git");
    expect(loadRepoFilter(store)).toBe("https://github.com/acme/site.git");
    expect(parseRepoFilter(null)).toBe(ALL_REPOS);
    expect(parseRepoFilter("  ")).toBe(ALL_REPOS);
  });
});

describe("collapsible project groups", () => {
  test("summarizes active, stopped and attention sessions per project", () => {
    const failing = { ...sessions[1]!, id: "api-2", state: "stopped" as const, last_error: "Timeout" };
    expect(summarizeProjectGroup([...sessions.slice(0, 2), failing])).toEqual({ active: 2, stopped: 1, attention: 1 });
    expect(summarizeProjectGroup([sessions[3]!])).toEqual({ active: 1, stopped: 0, attention: 0 });
    expect(summarizeProjectGroup([])).toEqual({ active: 0, stopped: 0, attention: 0 });
  });

  test("toggles and collapses all project keys, including the empty repo key", () => {
    const one = toggleCollapsedProject(new Set(), "");
    expect([...one]).toEqual([""]);
    expect([...toggleCollapsedProject(one, "")]).toEqual([]);
    const all = setAllProjectsCollapsed(["a", "", "b"], true);
    expect([...all].sort()).toEqual(["", "a", "b"]);
    expect([...setAllProjectsCollapsed(["a", "b"], false)]).toEqual([]);
  });

  test("round-trips collapsed projects and tolerates invalid storage", () => {
    const store = memory();
    expect([...loadCollapsedProjects(store)]).toEqual([]);
    const collapsed = toggleCollapsedProject(new Set(), "https://github.com/acme/site.git");
    saveCollapsedProjects(collapsed, store);
    expect(store.data.get(COLLAPSED_PROJECTS_STORAGE_KEY)).toBe(serializeCollapsedProjects(collapsed));
    expect([...loadCollapsedProjects(store)]).toEqual(["https://github.com/acme/site.git"]);
    expect([...parseCollapsedProjects('["a", 2, null, "b"]')]).toEqual(["a", "b"]);
    expect([...parseCollapsedProjects("not json")]).toEqual([]);
    expect([...parseCollapsedProjects('{"a":1}')]).toEqual([]);
    expect(serializeCollapsedProjects(new Set(["b", "a"]))).toBe('["a","b"]');
  });
});

describe("sidebar recent sessions", () => {
  test("prioritizes pinned, active and recent sessions and caps the list", () => {
    const ordered = selectSidebarSessions(sessions, new Set(["site-2"]), 3);
    expect(ordered.map(item => item.id)).toEqual(["site-2", "tools-1", "site-1"]);
    const all = selectSidebarSessions(sessions, new Set());
    expect(all.map(item => item.id)).toEqual(["tools-1", "site-1", "api-1", "site-2", "empty-1"]);
  });

  test("maps status dots and short repository names", () => {
    expect(sidebarSessionStatus({ state: "running", last_error: null })).toEqual({ tone: "live", label: "Ativa" });
    expect(sidebarSessionStatus({ state: "starting", last_error: null })).toEqual({ tone: "busy", label: "Rodando" });
    expect(sidebarSessionStatus({ state: "stopped", last_error: null })).toEqual({ tone: "paused", label: "Parada" });
    expect(sidebarSessionStatus({ state: "stopped", last_error: "Falha", failure_code: "workspace" })).toEqual({ tone: "error", label: "Atenção" });
    expect(sidebarSessionStatus({ state: "archived", last_error: null })).toEqual({ tone: "archived", label: "Arquivada" });
    expect(sidebarRepoName({ repository_url: "https://github.com/acme/site.git" })).toBe("acme/site");
    expect(sidebarRepoName({ repository_url: null })).toBe("Sem repositório");
  });
});
