import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const webRoot = new URL("../src/web/", import.meta.url);
const read = (name: string) => Bun.file(new URL(name, webRoot)).text();

function sourcesUnder(path: string): string {
  const absolute = new URL(path, webRoot).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const stat = statSync(absolute);
  if (stat.isFile()) return readFileSync(absolute, "utf8");
  return readdirSync(absolute).map(entry => sourcesUnder(join(path, entry))).join("\n");
}

/** DOM ids that styles, anchors, labels and tests depend on, per page (login/logout ids moved to the app shell). */
const pages = {
  Sessions: {
    sources: ["pages/Sessions.tsx", "pages/sessions"],
    ids: [
      "capacity", "create", "repository-search", "repository-list", "base-branch",
      "repository-status", "sessions", "create-status", "pr-form", "pr-title", "pr-body", "pr-cancel", "pr-submit",
      "session-search", "select-mode", "bulk-actions", "repo-filter", "group-by-repo", "toggle-projects",
    ],
  },
  Session: {
    sources: ["pages/Session.tsx", "pages/session"],
    ids: [
      "title", "state", "state-text", "session-meta", "context-meter", "context-progress", "context-label", "messages",
      "chat-lane", "approvals", "secret-requests", "questions", "todo-panel", "composer", "prompt", "completions", "send", "voice", "voice-status", "interrupt", "panes",
      "terminal-frame", "preview-port", "preview-form", "load-preview", "preview-frame", "open-preview", "view-toggle",
      "inspector", "inspector-toggle", "inspector-close", "inspector-fields", "inspector-model", "model-chip", "design-mode",
      "design-status", "design-overlay", "diff-comment-form", "diff-comment", "send-diff-comment", "diff-pane",
      "attach-image", "image-input", "image-strip", "message-queue", "prompt-stash", "prompt-stash-save", "prompt-stash-toggle",
      "conversation-find", "conversation-find-input", "find-messages", "quote-selection", "turn-minimap", "jump-latest",
      "validation-panel", "validation-status", "validation-run", "validation-commands", "validation-baseline",
      "open-vscode",
      "artifacts-toggle", "artifacts-mode", "artifact-pane", "artifact-list", "artifact-viewer",
      "artifact-frame", "artifact-tab-preview", "artifact-tab-code", "artifact-copy", "artifact-download",
      "artifact-fullscreen", "artifact-fullscreen-dialog", "artifact-close", "artifact-code", "artifact-fullscreen-frame",
      "delegation-panel", "delegation-status", "delegation-list",
      "acceptance-criteria", "acceptance-criteria-input", "acceptance-criteria-count", "acceptance-criteria-save", "acceptance-criteria-status",
    ],
  },
  Settings: {
    sources: ["pages/Settings.tsx", "pages/settings"],
    ids: [
      "provider-form", "app-theme", "global-instructions", "opencode-theme", "agent-list", "command-list", "skills-list",
      "plugins-list", "mcp-servers", "refresh-agents", "add-command", "import-advanced", "mcp-search", "search-mcps", "mcp-catalog",
      "plugin-search", "search-plugins", "plugin-catalog", "skill-search", "search-skills", "skill-catalog", "hook-plugin",
      "github-token", "gitlab-url", "gitlab-token", "go-key", "litellm-url", "litellm-key", "litellm-models", "default-model",
      "save", "discover-models", "refresh-go-usage", "go-usage-meters", "opencode-config",
      "mcp-settings", "extensions-settings", "skills-settings", "workspace-settings",
      "custom-providers-settings", "custom-provider-list", "repository-defaults", "save-repository-default",
      "templates-settings", "prompts-settings", "agent-templates-list", "prompt-templates-list",
      "prompt-title", "prompt-content", "prompt-save", "notifications-settings", "telegram-token",
      "telegram-chat-id", "telegram-enabled", "test-telegram", "clear-telegram-token",
      "doctor-settings", "doctor-status", "doctor-checks", "refresh-doctor",
      "lanes-settings", "lanes-enabled", "lanes-sync", "lanes-save", "lanes-status",
      "goals-settings", "goal-repository", "goal-target", "goal-metric", "goal-window", "goal-create", "goal-status", "goal-list",
      "token-budget-settings", "token-budget-limit", "token-budget-warn", "token-budget-save", "token-budget-status",
      "mcp-test", "mcp-health-status", "routines-settings", "routines-list", "routine-templates-list", "routine-history", "routine-form",
      "routine-repository", "routine-title", "routine-cron", "routine-prompt", "routine-open-pr", "routine-save",
      "memories-settings", "memory-search", "memory-scope-filter", "memory-new", "memory-title",
      "memory-content", "memory-save", "memory-cancel", "memory-list",
    ],
  },
  PullRequests: { sources: ["pages/PullRequests.tsx", "pages/pull-requests"], ids: ["pull-requests", "refresh-status"] },
  Board: { sources: ["pages/Board.tsx", "pages/board"], ids: ["board-columns", "board-search", "board-refresh", "board-status"] },
  Inbox: { sources: ["pages/Inbox.tsx", "pages/inboxView.ts"], ids: ["inbox-list", "inbox-status", "inbox-refresh", "inbox-empty", "inbox-search", "inbox-filters", "inbox-show-dismissed"] },
  Mobile: { sources: ["pages/Mobile.tsx", "pages/mobile"], ids: ["mobile-status", "mobile-approvals", "mobile-questions", "mobile-sessions"] },
  Environment: {
    sources: ["pages/Environment.tsx"],
    ids: [
      "environment-form", "env-save", "env-status", "env-vars-settings", "env-vars-list", "env-add-var",
      "egress-settings", "egress-list", "egress-add-rule", "egress-sync-status", "egress-policy-preview", "egress-copy-policy",
    ],
  },
  Terminal: { sources: ["pages/Terminal.tsx", "pages/terminal"], ids: ["terminal-back", "terminal-title", "terminal-status", "terminal-reconnect", "terminal"] },
} as const;

describe("web client", () => {
  test("index.html is the single SPA entry point", async () => {
    const html = await read("index.html");
    expect(html).toContain('lang="pt-BR"');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('href="/manifest.webmanifest"');
    expect(html).toContain('href="/icon.svg"');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('src="/main.tsx"');
    expect(html).toContain("harness-appearance");
  });

  test("cascade layers keep Tailwind utilities above the harness and Sonido layers", async () => {
    const html = await read("index.html");
    const order = /@layer ([^;]+);/.exec(html)?.[1]?.split(",").map(item => item.trim()) ?? [];
    expect(order.at(-1)).toBe("utilities");
    for (const layer of ["harness", "sonido.components"]) expect(order.indexOf(layer), layer).toBeLessThan(order.indexOf("utilities"));
    expect(order.indexOf("sonido.base")).toBeLessThan(order.indexOf("harness"));
    expect(order.indexOf("harness")).toBeLessThan(order.indexOf("sonido.components"));
  });

  for (const [page, expectations] of Object.entries(pages)) {
    test(`${page} keeps the ids its styles, anchors and labels rely on`, () => {
      const source = expectations.sources.map(sourcesUnder).join("\n");
      for (const id of expectations.ids) {
        const declared = new RegExp(`\bid=(?:"${id}"|\{\`${id}\`\}|'${id}')`).test(source) || source.includes(`"${id}"`) || source.includes(`'${id}'`);
        expect(declared, `${page} should declare id "${id}"`).toBe(true);
      }
    });
  }

  test("every Sonido component used by the client has its stylesheet imported", () => {
    const sources = sourcesUnder(".");
    const used = new Set<string>();
    for (const match of sources.matchAll(/import\s*\{([^}]+)\}\s*from\s*"@juninmd\/sonido";/g)) {
      for (const name of match[1]!.split(",").map(part => part.trim().replace(/^type\s+/, "")).filter(Boolean)) used.add(name);
    }
    used.delete("SonidoProvider");
    expect(used.size).toBeGreaterThan(0);
    for (const name of used) expect(sources, `${name} needs "@juninmd/sonido/css/${name}.css" in sonido-styles.ts`).toContain(`@juninmd/sonido/css/${name}.css`);
  });

  test("every routed page exists", async () => {
    const app = await read("App.tsx");
    for (const route of ["/", "/session", "/settings", "/environment", "/pull-requests", "/board", "/inbox", "/terminal", "/mobile"]) {
      expect(app).toContain(`"${route}"`);
    }
  });

  test("pages load lazily and xterm stays out of the entry chunk", async () => {
    const app = await read("App.tsx");
    expect(app).not.toMatch(/import \{[^}]*\} from "\.\/pages\//);
    expect(app.match(/import\("\.\/pages\//g)?.length).toBe(9);
    const importers = readdirSync(new URL("./", webRoot), { recursive: true, encoding: "utf8" })
      .filter(file => /\.tsx?$/.test(file) && readFileSync(new URL(file, webRoot), "utf8").includes("@xterm/"));
    expect(importers.every(file => file.startsWith("pages/Terminal") || file.startsWith("pages/terminal/"))).toBe(true);
  });

  test("service worker never caches API or auth and handles push", async () => {
    const sw = await read("public/sw.js");
    expect(sw).toContain('url.pathname.startsWith("/api/")');
    expect(sw).toContain('url.pathname.startsWith("/auth/")');
    expect(sw).toContain('addEventListener("push"');
    expect(sw).toContain('addEventListener("notificationclick"');
  });

  test("manifest and icon are shipped as public assets", async () => {
    expect(await Bun.file(new URL("public/manifest.webmanifest", webRoot)).exists()).toBe(true);
    expect(await Bun.file(new URL("public/icon.svg", webRoot)).exists()).toBe(true);
  });

  test("hidden content stays hidden despite component display rules", async () => {
    expect(await read("styles.css")).toContain("[hidden] { display: none !important; }");
  });
});
