import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

// The TUI chunk (xterm) is useless offline: it needs a live websocket.
const SKIPPED = /^assets\/Terminal-/;

/** Hashed build assets worth caching up front, as site-absolute URLs. */
export function precacheList(files: string[]): string[] {
  return files.filter(file => /^assets\/.+\.(?:js|css)$/.test(file) && !SKIPPED.test(file)).sort().map(file => `/${file}`);
}

/**
 * Fills the two build markers of public/sw.js. The cache name changes whenever the asset list or `extraVersionInputs`
 * (contents of the un-hashed shell files, e.g. the manifest and icon) change.
 */
export function renderServiceWorker(source: string, assets: string[], extraVersionInputs: string[] = []): string {
  const build = createHash("sha256").update([...assets, ...extraVersionInputs].join("\n")).digest("hex").slice(0, 10);
  if (!source.includes("/*PRECACHE*/ []") || !source.includes('/*BUILD*/ "dev"')) throw new Error("sw.js is missing its build markers");
  // Function replacers: a string replacement would interpret `$&` and friends.
  return source.replace("/*PRECACHE*/ []", () => JSON.stringify(assets)).replace('/*BUILD*/ "dev"', () => JSON.stringify(build));
}

export function serviceWorkerPrecache(): Plugin {
  let outDir = "";
  let failed = false;
  return {
    name: "harness-sw-precache",
    apply: "build",
    buildEnd(error) { failed = Boolean(error); },
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    closeBundle: {
      order: "post",
      handler() {
        // Vite still calls closeBundle after a failed build; stay silent so the real error is the one reported.
        const target = join(outDir, "sw.js");
        if (failed || !existsSync(join(outDir, "assets")) || !existsSync(target)) return;
        const files = readdirSync(join(outDir, "assets")).map(name => `assets/${name}`);
        const fontsDir = join(outDir, "fonts");
        const fontFiles = existsSync(fontsDir) ? readdirSync(fontsDir).filter(name => name.endsWith(".woff2")).sort().map(name => `fonts/${name}`) : [];
        const shell = ["theme-init.js", "manifest.webmanifest", "icon.svg", "favicon-32.png", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png", ...fontFiles].map(name => join(outDir, name)).filter(existsSync).map(path => readFileSync(path).toString("base64"));
        writeFileSync(target, renderServiceWorker(readFileSync(target, "utf8"), precacheList(files), shell));
      },
    },
  };
}
