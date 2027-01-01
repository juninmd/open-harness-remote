import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { connectionMessage, isServerConnected, markConnected, markDisconnected, OFFLINE_NOTICE, resetConnectionState, SERVER_UNREACHABLE_NOTICE } from "../src/web/app/connection";
import { dismissInstallPrompt, INSTALL_DISMISSED_KEY, isInstallPromptDismissed } from "../src/web/pwa/install";

const webRoot = new URL("../src/web/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, webRoot), "utf8");

describe("PWA prompts and offline state", () => {
  test("remembers a dismissed install prompt", () => {
    const storage = new Map<string, string>();
    const store = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    };
    expect(isInstallPromptDismissed(store)).toBe(false);
    dismissInstallPrompt(store);
    expect(storage.get(INSTALL_DISMISSED_KEY)).toBe("1");
    expect(isInstallPromptDismissed(store)).toBe(true);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(isInstallPromptDismissed(broken)).toBe(false);
    expect(() => dismissInstallPrompt(broken)).not.toThrow();
  });

  test("distinguishes no internet from an unreachable server", () => {
    expect(connectionMessage({ online: true, connected: true, late: true })).toBeNull();
    expect(connectionMessage({ online: false, connected: false, late: false })).toBe(OFFLINE_NOTICE);
    expect(connectionMessage({ online: true, connected: false, late: false })).toBeNull();
    expect(connectionMessage({ online: true, connected: false, late: true })).toBe(SERVER_UNREACHABLE_NOTICE);
    expect(OFFLINE_NOTICE).not.toBe(SERVER_UNREACHABLE_NOTICE);
  });

  test("tracks fetch reachability in the shared connection store", () => {
    resetConnectionState();
    expect(isServerConnected()).toBe(true);
    markDisconnected();
    expect(isServerConnected()).toBe(false);
    markDisconnected();
    expect(isServerConnected()).toBe(false);
    markConnected();
    expect(isServerConnected()).toBe(true);
  });

  test("manifest and shell ship the PNG icon set, apple touch icon and mobile meta tags", async () => {
    const manifest = JSON.parse(read("public/manifest.webmanifest")) as { icons: { src: string; sizes: string; purpose?: string }[]; theme_color: string; background_color: string };
    expect(manifest.theme_color).toBe("#0f1013");
    expect(manifest.background_color).toBe("#0f1013");
    for (const icon of ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png"]) {
      expect(await Bun.file(new URL(`public${icon}`, webRoot)).exists(), icon).toBe(true);
    }
    expect(manifest.icons.some(icon => icon.src === "/icons/maskable-512.png" && icon.purpose === "maskable")).toBe(true);
    const html = read("index.html");
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('href="/icons/apple-touch-icon.png"');
    expect(html).toContain('href="/favicon.ico"');
    expect(html).toContain('name="apple-mobile-web-app-capable"');
    expect(html).toContain('name="theme-color" content="#0f1013"');
  });

  test("app shell mounts the PWA prompts and connection notice, and main registers the worker", () => {
    expect(read("App.tsx")).toContain("<PwaPrompts />");
    expect(read("App.tsx")).toContain("<ConnectionNotice />");
    expect(read("main.tsx")).toContain("registerServiceWorker()");
    expect(read("pwa/PwaPrompts.tsx")).toContain("beforeinstallprompt");
    expect(read("pwa/PwaPrompts.tsx")).toContain("appinstalled");
    expect(read("pwa/PwaPrompts.tsx")).toContain("display-mode: standalone");
    expect(read("pwa/PwaPrompts.tsx")).toContain("applyServiceWorkerUpdate");
    expect(read("pwa/PwaPrompts.tsx")).toContain("Nova versão disponível");
    expect(read("pwa/register.ts")).toContain('type: "SKIP_WAITING"');
    expect(read("pwa/register.ts")).toContain("controllerchange");
    expect(read("pwa/register.ts")).toContain("visibilitychange");
    expect(read("pwa/register.ts")).toContain("registration.waiting");
    expect(read("app/ConnectionNotice.tsx")).toContain("connectionMessage");
    expect(read("public/sw.js")).toContain('event.data?.type === "SKIP_WAITING"');
    expect(read("public/sw.js")).toContain('"/theme-init.js"');
    expect(read("public/sw.js")).toContain("caches.open(CACHE)");
  });
});
