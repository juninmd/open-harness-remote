import { describe, expect, test } from "bun:test";
import {
  createTelegramSender,
  escapeTelegramHtml,
  formatTelegramPayload,
  isValidTelegramChatId,
  isValidTelegramToken,
  resolveTelegramConfig,
  telegramConfigured,
} from "../src/server/telegram";

describe("telegram configuration", () => {
  test("per-account values win and environment values provide a single-operator fallback", () => {
    const env = { HARNESS_TELEGRAM_BOT_TOKEN: "env-token", HARNESS_TELEGRAM_CHAT_ID: "-1001", HARNESS_TELEGRAM_ENABLED: "true" };
    expect(resolveTelegramConfig({ telegramBotToken: "profile-token", telegramChatId: "42", telegramEnabled: false }, env)).toEqual({
      token: "profile-token", chatId: "42", enabled: false,
    });
    expect(resolveTelegramConfig(undefined, env)).toEqual({ token: "env-token", chatId: "-1001", enabled: true });
    expect(resolveTelegramConfig(undefined, { TELEGRAM_BOT_TOKEN: "legacy", TELEGRAM_CHAT_ID: "7", TELEGRAM_ENABLED: "false" })).toEqual({
      token: "legacy", chatId: "7", enabled: false,
    });
  });

  test("validates token and chat id shapes", () => {
    expect(isValidTelegramToken("123456:ABC_def-Ghi")).toBe(true);
    expect(isValidTelegramToken("has space")).toBe(false);
    expect(isValidTelegramChatId("-1001234567890")).toBe(true);
    expect(isValidTelegramChatId("@meu_canal")).toBe(true);
    expect(isValidTelegramChatId("---")).toBe(false);
    expect(isValidTelegramChatId("chat id")).toBe(false);
    expect(telegramConfigured({ token: "123:abc", chatId: "42", enabled: true })).toBe(true);
    expect(telegramConfigured({ token: "123:abc", chatId: "42", enabled: false })).toBe(false);
  });
});

describe("telegram sender", () => {
  test("posts HTML to the Bot API and escapes payload content", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const sender = createTelegramSender({
      resolve: () => ({ telegramBotToken: "123:token", telegramChatId: "42", telegramEnabled: true }),
      publicUrl: new URL("https://harness.example"),
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return new Response("ok");
      }) as unknown as typeof fetch,
    });
    expect(await sender.isConfigured("owner")).toBe(true);
    expect(await sender.sendPayload("owner", { title: "Aprovação <necessária>", body: "Sessão & PR", url: "/session?id=abc" })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.telegram.org/bot123:token/sendMessage");
    expect(calls[0]!.body).toMatchObject({ chat_id: "42", parse_mode: "HTML", disable_web_page_preview: true });
    expect(calls[0]!.body.text).toBe('<b>Aprovação &lt;necessária&gt;</b>\nSessão &amp; PR\n<a href="https://harness.example/session?id=abc">Abrir no Harness</a>');
  });

  test("does not call Telegram when disabled or missing credentials", async () => {
    let calls = 0;
    const sender = createTelegramSender({
      resolve: () => ({ telegramBotToken: "123:token", telegramChatId: "42", telegramEnabled: false }),
      fetchFn: (async () => { calls += 1; return new Response("ok"); }) as unknown as typeof fetch,
    });
    expect(await sender.isConfigured("owner")).toBe(false);
    expect(await sender.sendPayload("owner", { title: "t", body: "b" })).toBe(false);
    expect(calls).toBe(0);
  });

  test("surfaces failures without leaking the bot token", async () => {
    const sender = createTelegramSender({
      resolve: () => ({ telegramBotToken: "123:secret-token-value", telegramChatId: "42", telegramEnabled: true }),
      fetchFn: (async () => new Response("bad request", { status: 400 })) as unknown as typeof fetch,
    });
    await expect(sender.sendHtml("owner", "oi")).rejects.toThrow("Telegram API error 400");
    await expect(sender.sendHtml("owner", "oi")).rejects.not.toThrow("secret-token-value");
  });

  test("formats plain payloads and escapes quotes", () => {
    expect(escapeTelegramHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    expect(formatTelegramPayload({ title: "T", body: "B" }, "https://x.test")).toBe("<b>T</b>\nB");
  });
});
