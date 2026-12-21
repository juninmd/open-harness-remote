import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DESKTOP_SERVER_URL,
  normalizeServerUrl,
  parseDesktopEnv,
  parseDesktopJson,
  resolveDesktopServerUrl,
} from "../src/shared/desktop-config";

describe("desktop Tauri server URL config", () => {
  test("accepts HTTP(S) without credentials, query or fragment", () => {
    expect(normalizeServerUrl(" https://harness.example.com/app/ ")).toBe("https://harness.example.com/app");
    expect(normalizeServerUrl("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(normalizeServerUrl("https://harness.example.com")).toBe("https://harness.example.com");
  });

  test("rejects dangerous or malformed URLs", () => {
    for (const candidate of [
      "",
      "   ",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,x",
      "https://user:pass@harness.example.com",
      "https://harness.example.com/?token=1",
      "https://harness.example.com/#frag",
      "not a url",
    ]) expect(normalizeServerUrl(candidate), candidate).toBeNull();
  });

  test("resolves env precedence, desktop.json and default", () => {
    expect(resolveDesktopServerUrl({
      env: { HARNESS_DESKTOP_URL: "https://a.example.com", VIBE_DESKTOP_URL: "https://b.example.com" },
      configJson: '{"server_url":"https://c.example.com"}',
    })).toBe("https://a.example.com");
    expect(resolveDesktopServerUrl({
      env: { HARNESS_DESKTOP_URL: "file:///bad", VIBE_DESKTOP_URL: "https://b.example.com" },
      configJson: '{"server_url":"https://c.example.com"}',
    })).toBe("https://b.example.com");
    expect(resolveDesktopServerUrl({ env: {}, configJson: '{"server_url":"https://c.example.com"}' })).toBe("https://c.example.com");
    expect(resolveDesktopServerUrl({ env: { HARNESS_DESKTOP_URL: " " }, configJson: '{"server_url":"javascript:alert(1)"}' })).toBe(DEFAULT_DESKTOP_SERVER_URL);
    expect(resolveDesktopServerUrl({})).toBe(DEFAULT_DESKTOP_SERVER_URL);
    expect(parseDesktopEnv("https://a.example.com", "https://b.example.com")).toBe("https://a.example.com");
    expect(parseDesktopJson('{"server_url":"https://harness.example.com/"}')).toBe("https://harness.example.com");
    expect(parseDesktopJson("{")).toBeNull();
    expect(parseDesktopJson('{"other":true}')).toBeNull();
  });
});
