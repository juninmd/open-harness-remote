import { expect, test } from "bun:test";
import { precacheList, renderServiceWorker } from "../vite-sw-precache";

const source = await Bun.file(new URL("../src/web/public/sw.js", import.meta.url)).text();
const files = ["assets/index-a1.js", "assets/index-a1.css", "assets/Session-b2.js", "assets/Terminal-c3.js", "assets/Terminal-c3.css", "assets/logo-d4.svg", "index.html"];

test("precache covers route chunks and styles, but not the websocket-only TUI chunk or non-code files", () => {
  expect(precacheList(files)).toEqual(["/assets/Session-b2.js", "/assets/index-a1.css", "/assets/index-a1.js"]);
});

test("the cache name changes with the asset list, so a new build never reuses stale chunks", () => {
  const one = renderServiceWorker(source, ["/assets/a.js"]);
  const two = renderServiceWorker(source, ["/assets/b.js"]);
  expect(one).not.toBe(two);
  expect(one).not.toContain("/*PRECACHE*/");
  expect(renderServiceWorker(source, ["/assets/a.js"])).toBe(one);
});

test("editing only the manifest or icon also bumps the cache name", () => {
  const base = renderServiceWorker(source, ["/assets/a.js"], ["manifest v1", "icon v1"]);
  expect(renderServiceWorker(source, ["/assets/a.js"], ["manifest v2", "icon v1"])).not.toBe(base);
});

test("asset names with replacement patterns are written literally", () => {
  expect(renderServiceWorker(source, ["/assets/a$&b.js"])).toContain('"/assets/a$&b.js"');
});

test("a service worker without build markers fails the build instead of shipping an empty precache", () => {
  expect(() => renderServiceWorker("const x = 1", [])).toThrow("markers");
});

/** Runs the real worker source against minimal fakes and returns what its install handler cached. */
async function install(rendered: string, failing: string[] = []) {
  const handlers: Record<string, (event: any) => void> = {};
  const added: string[] = [];
  let activated = false;
  const cache = {
    addAll: async (urls: string[]) => { added.push(...urls); },
    add: async (url: string) => { if (failing.includes(url)) throw new Error("offline"); added.push(url); },
  };
  const scope = {
    addEventListener: (type: string, fn: (event: any) => void) => { handlers[type] = fn; },
    skipWaiting: async () => { activated = true; },
    location: { origin: "https://h.test" },
  };
  new Function("self", "caches", rendered)(scope, { open: async () => cache });
  let pending: Promise<unknown> = Promise.resolve();
  handlers.install!({ waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
  await pending;
  return { added, get activated() { return activated; }, handlers };
}

test("install caches the shell and every chunk without taking over, and a failed chunk does not block the update", async () => {
  const rendered = renderServiceWorker(source, ["/assets/a.js", "/assets/b.js"]);
  const ok = await install(rendered);
  expect(ok.added).toEqual([
    "/", "/theme-init.js", "/manifest.webmanifest", "/icon.svg", "/favicon.ico", "/favicon-32.png",
    "/icons/icon-192.png", "/icons/apple-touch-icon.png",
    "/fonts/instrument-sans-latin-wght-normal.woff2",
    "/fonts/instrument-sans-latin-ext-wght-normal.woff2",
    "/fonts/fraunces-latin-wght-normal.woff2",
    "/fonts/fraunces-latin-ext-wght-normal.woff2",
    "/fonts/fraunces-latin-wght-italic.woff2",
    "/fonts/jetbrains-mono-latin-wght-normal.woff2",
    "/fonts/jetbrains-mono-latin-ext-wght-normal.woff2",
    "/assets/a.js", "/assets/b.js",
  ]);
  // Controlled update: installing a new build must not skipWaiting by itself.
  expect(ok.activated).toBe(false);
  ok.handlers.message!({ data: { type: "SKIP_WAITING" } });
  expect(ok.activated).toBe(true);
  const partial = await install(rendered, ["/assets/a.js"]);
  expect(partial.added).toContain("/assets/b.js");
  expect(partial.activated).toBe(false);
  partial.handlers.message!({ data: { type: "OTHER" } });
  expect(partial.activated).toBe(false);
});
