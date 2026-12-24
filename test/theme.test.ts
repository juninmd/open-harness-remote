import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { THEMES, applyTheme, isTheme, isThemePreference, resolveTheme } from "../src/web/app/theme";

const initScript = readFileSync(new URL("../src/web/public/theme-init.js", import.meta.url), "utf8");

function runInit(stored: unknown, prefersLight: boolean) {
  const dataset: Record<string, string> = {};
  const meta = { content: "#181816" };
  const document = {
    documentElement: { dataset },
    querySelector: () => ({ setAttribute: (_name: string, value: string) => { meta.content = value; } }),
  };
  const localStorage = {
    getItem: (key: string) => key === "harness-appearance" ? JSON.stringify(stored) : null,
  };
  const window = { matchMedia: (query: string) => ({ matches: query === "(prefers-color-scheme: light)" ? prefersLight : false }) };
  vm.runInNewContext(initScript, { document, localStorage, window });
  return { dataset, color: meta.content };
}

test("automatic appearance resolves to the system light or dark skin", () => {
  expect(resolveTheme("auto", true)).toBe("light");
  expect(resolveTheme("auto", false)).toBe("dark");
  for (const theme of THEMES) {
    expect(resolveTheme(theme, true)).toBe(theme);
    expect(resolveTheme(theme, false)).toBe(theme);
  }
});

test("appearance validator accepts the four skins and auto only", () => {
  for (const value of ["auto", ...THEMES]) expect(isThemePreference(value)).toBe(true);
  for (const value of ["system", "", null, 7, undefined]) expect(isThemePreference(value)).toBe(false);
  expect(isTheme("auto")).toBe(false);
  expect(isTheme("forest")).toBe(true);
});

test("theme-init paints the resolved skin before first paint without losing the auto preference", () => {
  const light = runInit("auto", true);
  expect(light.dataset).toEqual({ skin: "light", theme: "light", appearance: "auto" });
  expect(light.color).toBe("#f5f4ed");

  const dark = runInit("auto", false);
  expect(dark.dataset).toEqual({ skin: "dark", theme: "dark", appearance: "auto" });
  expect(dark.color).toBe("#181816");

  const forest = runInit("forest", true);
  expect(forest.dataset).toEqual({ skin: "forest", theme: "canto", appearance: "forest" });
  expect(forest.color).toBe("#15170f");

  for (const stored of [null, "unknown", 7, "{bad"]) {
    const ignored = runInit(stored, true);
    expect(ignored.dataset).toEqual({});
    expect(ignored.color).toBe("#181816");
  }
});

test("applyTheme persists the preference and reacts to system changes only in auto mode", () => {
  const dataset: Record<string, string> = {};
  let color = "";
  let listener: ((event: { matches: boolean }) => void) | undefined;
  let matches = false;
  const query = {
    get matches() { return matches; },
    addEventListener: (_name: string, callback: (event: { matches: boolean }) => void) => { listener = callback; },
    removeEventListener: () => { listener = undefined; },
  };
  const storage = new Map<string, string>();
  const globals = globalThis as Record<string, unknown>;
  const previous = { document: globals.document, localStorage: globals.localStorage, window: globals.window };
  globals.document = {
    documentElement: { dataset },
    querySelector: () => ({ setAttribute: (_name: string, value: string) => { color = value; } }),
  };
  globals.localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  };
  globals.window = { matchMedia: () => query };
  try {
    applyTheme("auto");
    expect(dataset).toEqual({ skin: "dark", theme: "dark", appearance: "auto" });
    expect(storage.get("harness-appearance")).toBe(JSON.stringify("auto"));
    expect(color).toBe("#181816");

    matches = true;
    listener?.({ matches });
    expect(dataset).toEqual({ skin: "light", theme: "light", appearance: "auto" });
    expect(color).toBe("#f5f4ed");

    applyTheme("forest");
    matches = false;
    listener?.({ matches });
    expect(dataset.skin).toBe("forest");
    expect(dataset.appearance).toBe("forest");
    expect(storage.get("harness-appearance")).toBe(JSON.stringify("forest"));
  } finally {
    globals.document = previous.document;
    globals.localStorage = previous.localStorage;
    globals.window = previous.window;
  }
});
