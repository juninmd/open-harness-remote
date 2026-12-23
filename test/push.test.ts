import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { AttentionTracker, PushService, isValidPushEndpoint, parseSubscriptionInput } from "../src/server/push";
import { generateVapidKeys } from "../src/server/web-push";
import { createECDH, randomBytes } from "node:crypto";

describe("push endpoints", () => {
  test("accepts only https endpoints within the length limit", () => {
    expect(isValidPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isValidPushEndpoint("http://example.com/push")).toBe(false);
    expect(isValidPushEndpoint("not a url")).toBe(false);
    expect(isValidPushEndpoint(`https://example.com/${"a".repeat(2000)}`)).toBe(false);
  });

  test("parses a browser PushSubscription JSON and rejects malformed keys", () => {
    const browser = createECDH("prime256v1");
    browser.generateKeys();
    const good = { endpoint: "https://push.example/abc", keys: { p256dh: browser.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
    expect(parseSubscriptionInput(good, "UA")?.endpoint).toBe(good.endpoint);
    expect(parseSubscriptionInput({ ...good, keys: { ...good.keys, auth: "short" } })).toBeUndefined();
    expect(parseSubscriptionInput({ endpoint: "http://x", keys: good.keys })).toBeUndefined();
    expect(parseSubscriptionInput(null)).toBeUndefined();
  });

  test("generates a usable VAPID pair", () => {
    // Node drops leading zero bytes from about 1 private key in 256; 2000 tries make a short one near certain.
    for (let i = 0; i < 2000; i++) {
      const keys = generateVapidKeys();
      expect(Buffer.from(keys.publicKey, "base64url").length).toBe(65);
      expect(Buffer.from(keys.privateKey, "base64url").length).toBe(32);
    }
  });
});

describe("AttentionTracker", () => {
  const idle = { working: false, permissionIds: [] };
  const working = { working: true, permissionIds: [] };

  test("never notifies on the first observation", () => {
    const tracker = new AttentionTracker();
    expect(tracker.observe("s1", "Tarefa", { working: false, permissionIds: ["p1"] })).toEqual([]);
  });

  test("notifies a new permission once and the completed turn when work ends", () => {
    const tracker = new AttentionTracker();
    tracker.observe("s1", "Tarefa", idle);
    tracker.observe("s1", "Tarefa", working);
    const approval = tracker.observe("s1", "Tarefa", { working: true, permissionIds: ["p1"] });
    expect(approval.map(item => item.kind)).toEqual(["approval"]);
    expect(approval[0]!.url).toBe("/session?id=s1");
    expect(tracker.observe("s1", "Tarefa", { working: true, permissionIds: ["p1"] })).toEqual([]);
    // Answered and finished: a completion notice, not another approval.
    expect(tracker.observe("s1", "Tarefa", idle).map(item => item.kind)).toEqual(["completed"]);
    expect(tracker.observe("s1", "Tarefa", idle)).toEqual([]);
  });

  test("does not announce completion while a permission is still pending", () => {
    const tracker = new AttentionTracker();
    tracker.observe("s1", "T", working);
    expect(tracker.observe("s1", "T", { working: false, permissionIds: ["p1"] }).map(item => item.kind)).toEqual(["approval"]);
  });

  test("resumed sessions start from a clean baseline", () => {
    const tracker = new AttentionTracker();
    tracker.observe("s1", "T", working);
    tracker.retainOnly(new Set());
    expect(tracker.observe("s1", "T", idle)).toEqual([]);
  });

  test("falls back to a placeholder title", () => {
    const tracker = new AttentionTracker();
    tracker.observe("s1", " ", working);
    expect(tracker.observe("s1", " ", idle)[0]!.body).toBe("Sessão sem título");
  });
});

describe("secondary notification channel", () => {
  test("delivers attention payloads even with Web Push disabled and swallows channel failures", async () => {
    const sent: Array<{ owner: string; title: string }> = [];
    const push = new PushService({} as SQL, "", new URL("https://harness.example"), { HARNESS_PUSH_ENABLED: "0" }, undefined, async (owner, payload) => {
      sent.push({ owner, title: payload.title });
    });
    expect(push.enabled).toBe(false);
    expect(push.attentionEnabled).toBe(true);
    await push.sendToOwner("github:1", { kind: "approval", title: "Aprovação necessária", body: "Sessão", tag: "approval-s1", url: "/session?id=s1" });
    expect(sent).toEqual([{ owner: "github:1", title: "Aprovação necessária" }]);
    const failing = new PushService({} as SQL, "", new URL("https://harness.example"), { HARNESS_PUSH_ENABLED: "0" }, undefined, async () => { throw new Error("Telegram down"); });
    await expect(failing.sendToOwner("github:1", { kind: "completed", title: "Turno concluído", body: "Sessão", tag: "run-s1", url: "/session?id=s1" })).resolves.toEqual({ sent: 0, expired: 0, failed: 0 });
  });
});
