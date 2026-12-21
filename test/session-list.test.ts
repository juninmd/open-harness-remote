import { describe, expect, test } from "bun:test";
import { matchesSessionQuery, orderSessions, parsePinned, serializePinned, setPinnedMany, togglePinnedSet } from "../src/web/pages/sessions/sessionList";
import type { SessionItem } from "../src/web/pages/sessions/SessionCard";

const base = {
  pod_uid: null,
  last_error: null,
  repository_url: "https://github.com/acme/site.git",
  default_branch: "main",
  work_branch: "harness/abc12345",
  github_pr_number: null,
  github_pr_url: null,
};

const sessions: SessionItem[] = [
  { ...base, id: "a", title: "Corrigir bug de login", state: "running" },
  { ...base, id: "b", title: "Atualizar documentação", state: "stopped", work_branch: "harness/docs" },
  { ...base, id: "c", title: "Criar PR do checkout", state: "archived", repository_url: "https://github.com/acme/checkout.git" },
];

describe("session list helpers", () => {
  test("parses and serializes pinned ids tolerantly", () => {
    expect([...parsePinned('["a","b",3,null]')]).toEqual(["a", "b"]);
    expect([...parsePinned("not json")]).toEqual([]);
    expect([...parsePinned(null)]).toEqual([]);
    expect(serializePinned(new Set(["a", "b"]))).toBe('["a","b"]');
    expect([...togglePinnedSet(new Set(["a"]), "b")]).toEqual(["a", "b"]);
    expect([...togglePinnedSet(new Set(["a"]), "a")]).toEqual([]);
    expect([...setPinnedMany(new Set(), ["a", "b"], true)]).toEqual(["a", "b"]);
  });

  test("searches title, repository, branch and state ignoring accents and case", () => {
    expect(matchesSessionQuery(sessions[0]!, "login")).toBe(true);
    expect(matchesSessionQuery(sessions[0]!, "ACME/SITE")).toBe(true);
    expect(matchesSessionQuery(sessions[0]!, "harness/abc")).toBe(true);
    expect(matchesSessionQuery(sessions[0]!, "em execucao")).toBe(true);
    expect(matchesSessionQuery(sessions[1]!, "documentacao")).toBe(true);
    expect(matchesSessionQuery(sessions[2]!, "arquivada")).toBe(true);
    expect(matchesSessionQuery(sessions[0]!, "checkout")).toBe(false);
    expect(matchesSessionQuery(sessions[0]!, "  ")).toBe(true);
  });

  test("orders pinned sessions first while preserving relative order", () => {
    expect(orderSessions(sessions, new Set(["c", "a"])).map(item => item.id)).toEqual(["a", "c", "b"]);
    expect(orderSessions(sessions, new Set()).map(item => item.id)).toEqual(["a", "b", "c"]);
  });
});
