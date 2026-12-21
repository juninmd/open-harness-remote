export type TelegramSettings = {
  botToken?: string;
  chatId?: string;
  enabled?: boolean;
};

export type TelegramConfigSource = {
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramEnabled?: boolean;
  telegram?: TelegramSettings;
  botToken?: string;
  chatId?: string;
  enabled?: boolean;
} | undefined;

export type TelegramConfig = {
  token: string | null;
  chatId: string | null;
  enabled: boolean;
};

export type TelegramPayload = {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  kind?: string;
};

export class TelegramError extends Error {}

export const TELEGRAM_TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{1,256}$/;
export const TELEGRAM_CHAT_ID_PATTERN = /^@?[A-Za-z0-9_-]{1,64}$/;

export function isValidTelegramToken(value: string): boolean {
  return TELEGRAM_TOKEN_PATTERN.test(value);
}

export function isValidTelegramChatId(value: string): boolean {
  return TELEGRAM_CHAT_ID_PATTERN.test(value) && !/^-+$/.test(value);
}

const clean = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

/** Per-account settings win; explicit environment variables cover a single-operator deployment. */
export function resolveTelegramConfig(source: TelegramConfigSource, env: NodeJS.ProcessEnv = {}): TelegramConfig {
  const token = clean(source?.telegramBotToken) ?? clean(source?.telegram?.botToken) ?? clean(source?.botToken)
    ?? clean(env.HARNESS_TELEGRAM_BOT_TOKEN) ?? clean(env.TELEGRAM_BOT_TOKEN);
  const chatId = clean(source?.telegramChatId) ?? clean(source?.telegram?.chatId) ?? clean(source?.chatId)
    ?? clean(env.HARNESS_TELEGRAM_CHAT_ID) ?? clean(env.TELEGRAM_CHAT_ID);
  const profileEnabled = typeof source?.telegramEnabled === "boolean" ? source.telegramEnabled
    : typeof source?.telegram?.enabled === "boolean" ? source.telegram.enabled
      : typeof source?.enabled === "boolean" ? source.enabled
        : undefined;
  const envEnabled = env.HARNESS_TELEGRAM_ENABLED ?? env.TELEGRAM_ENABLED;
  const enabled = profileEnabled ?? (envEnabled !== undefined ? !["false", "0"].includes(envEnabled.trim().toLowerCase()) : true);
  return { token, chatId, enabled };
}

export function telegramConfigured(config: TelegramConfig): boolean {
  return Boolean(config.enabled && config.token && config.chatId
    && isValidTelegramToken(config.token) && isValidTelegramChatId(config.chatId));
}

export function escapeTelegramHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

/** Telegram HTML message for a notification payload; content is escaped because parse_mode is HTML. */
export function formatTelegramPayload(payload: TelegramPayload, baseUrl?: string): string {
  const lines = [`<b>${escapeTelegramHtml(payload.title)}</b>`];
  if (payload.body.trim()) lines.push(escapeTelegramHtml(payload.body));
  if (payload.url) {
    try {
      const href = new URL(payload.url, baseUrl ?? "https://harness.local").href;
      if (href.startsWith("http://") || href.startsWith("https://")) {
        lines.push(`<a href="${escapeTelegramHtml(href)}">Abrir no Harness</a>`);
      }
    } catch { /* A malformed link must not block the notification text. */ }
  }
  return lines.join("\n");
}

export type TelegramSender = {
  configFor(owner: string): Promise<TelegramConfig>;
  isConfigured(owner: string): Promise<boolean>;
  sendHtml(owner: string, html: string): Promise<boolean>;
  sendPayload(owner: string, payload: TelegramPayload): Promise<boolean>;
};

export function createTelegramSender(options: {
  resolve: (owner: string) => TelegramConfigSource | Promise<TelegramConfigSource>;
  fetchFn?: typeof fetch;
  publicUrl?: URL | string;
}): TelegramSender {
  const fetchFn = options.fetchFn ?? fetch;
  const baseUrl = options.publicUrl ? String(options.publicUrl) : undefined;

  const configFor = async (owner: string) => resolveTelegramConfig(await options.resolve(owner));

  const sendHtml = async (owner: string, html: string): Promise<boolean> => {
    const config = await configFor(owner);
    if (!telegramConfigured(config)) return false;
    const token = config.token!;
    const chatId = config.chatId!;
    let response: Response;
    try {
      response = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: html,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
      });
    } catch {
      throw new TelegramError("Não foi possível conectar ao Telegram.");
    }
    if (!response.ok) throw new TelegramError(`Telegram API error ${response.status}`);
    return true;
  };

  return {
    configFor,
    async isConfigured(owner) { return telegramConfigured(await configFor(owner)); },
    sendHtml,
    async sendPayload(owner, payload) {
      const config = await configFor(owner);
      if (!telegramConfigured(config)) return false;
      return sendHtml(owner, formatTelegramPayload(payload, baseUrl));
    },
  };
}
