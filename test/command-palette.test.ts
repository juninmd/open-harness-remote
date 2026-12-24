import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  formatSessionMeta,
  formatShortcutCombo,
  fuzzyScore,
  isPaletteShortcut,
  isShortcutsShortcut,
  rankActions,
  rankSessions,
  sessionBranch,
  type SearchableAction,
  type SearchableSession,
} from "../src/web/app/palette-search";
import { SHORTCUTS } from "../src/web/app/shortcuts";

const read = (path: string) => readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");

const SESSIONS: SearchableSession[] = [
  {
    id: "session-login",
    title: "Corrigir bug de login",
    state: "running",
    repository_url: "https://github.com/acme/site.git",
    default_branch: "main",
    work_branch: "harness/11111111",
  },
  {
    id: "session-docs",
    title: "Atualizar documentação",
    state: "stopped",
    repository_url: "https://github.com/acme/site.git",
    default_branch: "main",
    work_branch: "harness/22222222",
  },
  {
    id: "session-ci",
    title: "Revisar pipeline",
    state: "running",
    repository_url: "https://github.com/acme/api.git",
    default_branch: "trunk",
    work_branch: "fix/ci",
  },
];

const ACTIONS: SearchableAction[] = [
  { title: "Sessões", hint: "Visão geral e frota", keywords: ["inicio", "overview", "frota"] },
  { title: "Nova sessão", hint: "Criar workspace isolado", keywords: ["criar", "workspace", "novo"] },
  { title: "Pull requests", hint: "PRs das sessões", keywords: ["github", "merge", "revisao"] },
  { title: "Atalhos de teclado", hint: "Ajuda com os atalhos do workspace", keywords: ["ajuda", "shortcuts", "teclado"] },
];

test("fuzzy matching ranks sessions by title, repository, branch and accents", () => {
  expect(rankSessions(SESSIONS, "login").map(session => session.id)).toEqual(["session-login"]);
  expect(rankSessions(SESSIONS, "documentacao").map(session => session.id)).toEqual(["session-docs"]);
  expect(rankSessions(SESSIONS, "acme api").map(session => session.id)).toEqual(["session-ci"]);
  expect(rankSessions(SESSIONS, "h222").map(session => session.id)).toEqual(["session-docs"]);
  expect(rankSessions(SESSIONS, "site").map(session => session.id)).toEqual(["session-login", "session-docs"]);
  expect(rankSessions(SESSIONS, "")).toEqual(SESSIONS);
  expect(rankSessions(SESSIONS, "inexistente")).toEqual([]);
  expect(fuzzyScore("revisao", ["Revisão de sessão"])).toBeGreaterThan(0);
  expect(fuzzyScore("xyz", ["Revisão de sessão"])).toBe(0);
});

test("fuzzy matching ranks actions and searches their keywords", () => {
  expect(rankActions(ACTIONS, "github").map(action => action.title)).toEqual(["Pull requests"]);
  expect(rankActions(ACTIONS, "atalhos")[0]?.title).toBe("Atalhos de teclado");
  expect(rankActions(ACTIONS, "nova")[0]?.title).toBe("Nova sessão");
  expect(rankActions(ACTIONS, "workspace").map(action => action.title)).toContain("Nova sessão");
  expect(rankActions(ACTIONS, "zzz")).toEqual([]);
  expect(rankActions(ACTIONS, "")).toEqual(ACTIONS);
});

test("session metadata and shortcut labels are formatted for pt-BR", () => {
  expect(formatSessionMeta(SESSIONS[0]!)).toBe("acme/site · harness/11111111");
  expect(formatSessionMeta({ repository_url: "https://github.com/acme/site.git", work_branch: "", default_branch: "main" })).toBe("acme/site · main");
  expect(formatSessionMeta({ repository_url: null, work_branch: null, default_branch: null })).toBe("Workspace efêmero");
  expect(sessionBranch({ work_branch: "harness/1", default_branch: "main" })).toBe("harness/1");
  expect(sessionBranch({ work_branch: null, default_branch: "main" })).toBe("main");
  expect(formatShortcutCombo("/", true)).toBe("⌘/");
  expect(formatShortcutCombo("/", false)).toBe("Ctrl+/");
  expect(formatShortcutCombo("K", true)).toBe("⌘K");
});

test("Cmd/Ctrl+/ and Cmd/Ctrl+K detection ignores alt and other keys", () => {
  expect(isShortcutsShortcut({ key: "/", metaKey: true })).toBe(true);
  expect(isShortcutsShortcut({ key: "/", ctrlKey: true })).toBe(true);
  expect(isShortcutsShortcut({ key: "?", code: "Slash", metaKey: true })).toBe(true);
  expect(isShortcutsShortcut({ key: "/", metaKey: true, altKey: true })).toBe(false);
  expect(isShortcutsShortcut({ key: "k", metaKey: true })).toBe(false);
  expect(isShortcutsShortcut({ key: "/" })).toBe(false);
  expect(isPaletteShortcut({ key: "k", metaKey: true })).toBe(true);
  expect(isPaletteShortcut({ key: "K", ctrlKey: true })).toBe(true);
  expect(isPaletteShortcut({ key: "k", metaKey: true, altKey: true })).toBe(false);
});

test("shortcut help documents session search and Cmd/Ctrl+/", () => {
  const general = SHORTCUTS.find(group => group.title === "Geral")!;
  const palette = general.items.find(item => item.label === "Paleta de comandos")!;
  expect(palette.keys.join("+")).toContain("K");
  expect(palette.hint).toContain("sessões e ações");
  const help = general.items.find(item => item.label === "Mostrar atalhos")!;
  expect(help.keys).toContain("/");
  expect(help.hint).toContain("?");
});

test("palette loads sessions, traps Tab focus and wires the shortcuts shortcut", () => {
  const source = read("app/palette.tsx");
  expect(source).toContain("/api/sessions");
  expect(source).toContain("isShortcutsShortcut");
  expect(source).toContain('event.key !== "Tab"');
  expect(source).toContain("palette-current-tag");
  expect(source).toContain("palette-foot");
  expect(source).toContain("ArrowDown");
});
