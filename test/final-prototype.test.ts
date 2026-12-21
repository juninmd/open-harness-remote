import { describe, expect, test } from "bun:test";

const root = new URL("../prototypes/final-prototype/", import.meta.url);
const read = (name: string) => Bun.file(new URL(name, root)).text();
const routes = ["overview", "thread", "split", "diff", "prs", "providers", "mobile"];

describe("final prototype", () => {
  test("ships a self-contained navigable shell", async () => {
    const [html, css, js] = await Promise.all([read("index.html"), read("styles.css"), read("app.js")]);
    expect(await Bun.file(new URL("icon.svg", root)).exists()).toBe(true);
    expect(html).toContain('href="./styles.css"');
    expect(html).toContain('src="./app.js"');
    expect(html).toContain('href="./icon.svg"');
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
    expect(css).toContain(".split-grid");
    expect(css).toContain(".phone");
    for (const route of routes) {
      expect(html).toContain(`id="view-${route}"`);
      expect(html).toContain(`data-route="${route}"`);
      expect(js).toContain(`"${route}"`);
    }
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]!);
    expect(ids.length).toBe(new Set(ids).size);
  });

  test("wires palette, approval, composer, terminal, diff and mobile decisions", async () => {
    const js = await read("app.js");
    for (const marker of [
      "data-palette-route",
      "normalizeSearch",
      "searchSynonyms",
      "data-approve",
      ".requestSubmit()",
      "terminal-command",
      "browser-title",
      "design-mode",
      "renderDiff",
      "phoneDecision",
      "Digit1",
      "Escape",
    ]) {
      expect(js).toContain(marker);
    }
  });

  test("documents how to open and navigate the prototype", async () => {
    const readme = await read("README.md");
    expect(readme).toContain("#/thread");
    expect(readme).toContain("Ctrl/Cmd+K");
    expect(readme).toContain("stablyai/orca");
    expect(readme).toContain("pingdotgg/t3code");
  });
});
