import { expect, test } from "@playwright/test";
import { mockApi, SESSION_ID } from "./fixtures";

// Headless Chrome has no voices, so the engine is replaced by a recorder with the same surface.
const recorder = () => {
  const spoken: { text: string; lang: string }[] = [];
  const queue: SpeechSynthesisUtterance[] = [];
  const synth = {
    speaking: false,
    getVoices: () => [{ lang: "en-US", name: "English" }, { lang: "pt-BR", name: "Português (Brasil)" }],
    speak(utterance: SpeechSynthesisUtterance) {
      spoken.push({ text: utterance.text, lang: utterance.lang });
      queue.push(utterance);
    },
    // Like a real engine, cancelling fires `error` on every queued utterance.
    cancel() { for (const item of queue.splice(0)) item.onerror?.(new Event("error") as SpeechSynthesisErrorEvent); },
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  (window as unknown as { __spoken: typeof spoken; __finish: () => void }).__spoken = spoken;
  (window as unknown as { __finish: () => void }).__finish = () => { for (const item of queue.splice(0)) item.onend?.(new Event("end") as SpeechSynthesisEvent); };
};

test.describe("ouvir resposta", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("lê a resposta do agente em voz alta, sem código nem marcação, e para no segundo toque", async ({ page }) => {
    await page.addInitScript(recorder);
    await mockApi(page);
    await page.goto(`/session?id=${SESSION_ID}`);
    const reply = page.locator("#messages article.message.assistant").filter({ hasText: "Qual é o erro?" });
    await expect(reply).toBeVisible();
    await expect(page.locator("#messages article.message.user").getByRole("button", { name: "Ouvir resposta" })).toHaveCount(0);

    const listen = reply.getByRole("button", { name: "Ouvir resposta" });
    await listen.click();
    await expect(reply.getByRole("button", { name: "Parar leitura" })).toBeVisible();
    const spoken = await page.evaluate(() => (window as unknown as { __spoken: { text: string; lang: string }[] }).__spoken);
    expect(spoken[0]).toEqual({ text: "Qual é o erro? Envie os passos para reproduzir.", lang: "pt-BR" });
    if (process.env.HARNESS_E2E_EVIDENCE) await reply.screenshot({ path: `${process.env.HARNESS_E2E_EVIDENCE}/ouvir-resposta-tocando.png` });

    await reply.getByRole("button", { name: "Parar leitura" }).click();
    await expect(listen).toBeVisible();

    // Starting another reply stops the first one.
    const other = page.locator("#messages article.message.assistant").filter({ hasText: "Ajuste sugerido" });
    await listen.click();
    await other.getByRole("button", { name: "Ouvir resposta" }).click();
    await expect(listen).toBeVisible();
    await expect(other.getByRole("button", { name: "Parar leitura" })).toBeVisible();
    const last = await page.evaluate(() => (window as unknown as { __spoken: { text: string }[] }).__spoken.at(-1)!.text);
    expect(last).toContain("Ajuste sugerido no componente:");
    expect(last).toContain("trecho de código");

    await page.evaluate(() => (window as unknown as { __finish: () => void }).__finish());
    await expect(other.getByRole("button", { name: "Ouvir resposta" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
});
