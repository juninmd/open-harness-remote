import { describe, expect, test } from "bun:test";
import { MAX_PROMPT, stashTask, takeTask } from "../src/web/app/pending-task";
import { splitModel } from "../src/web/app/models";
import { prBodyFrom, prTitleFrom } from "../src/web/pages/session/pr-body";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}

describe("pending task handed from the create screen to the session", () => {
  test("is delivered exactly once, so a reload never resends the prompt", () => {
    const store = memory();
    stashTask("s1", { prompt: "  corrija o bug  ", model: "litellm/openai/gpt-4o-mini" }, store);
    expect(takeTask("s1", store)).toEqual({ prompt: "corrija o bug", model: "litellm/openai/gpt-4o-mini" });
    expect(takeTask("s1", store)).toBeUndefined();
  });

  test("never crosses sessions and ignores empty, oversized or corrupt payloads", () => {
    const store = memory();
    stashTask("s1", { prompt: "a", model: "" }, store);
    expect(takeTask("s2", store)).toBeUndefined();
    stashTask("s3", { prompt: "   ", model: "" }, store);
    stashTask("s4", { prompt: "x".repeat(MAX_PROMPT + 1), model: "" }, store);
    expect(store.data.has("harness.pending-task.s3") || store.data.has("harness.pending-task.s4")).toBe(false);
    store.setItem("harness.pending-task.s5", "{not json");
    expect(takeTask("s5", store)).toBeUndefined();
    store.setItem("harness.pending-task.s6", JSON.stringify({ prompt: "ok", model: "../etc" }));
    expect(takeTask("s6", store)).toEqual({ prompt: "ok", model: "" });
  });
});

describe("model ids", () => {
  test("split at the first slash and reject ids the /model endpoint would refuse", () => {
    expect(splitModel("litellm/openai/gpt-4o-mini")).toEqual({ providerID: "litellm", modelID: "openai/gpt-4o-mini" });
    expect(splitModel("semprovider")).toBeUndefined();
    expect(splitModel("/model")).toBeUndefined();
    expect(splitModel("provider/")).toBeUndefined();
  });
});

describe("pull request description", () => {
  test("uses the agent's last text answer, not tool output or user messages", () => {
    const body = prBodyFrom([
      { info: { role: "assistant" }, parts: [{ type: "text", text: "primeira" }] },
      { info: { role: "user" }, parts: [{ type: "text", text: "pedido" }] },
      { info: { role: "assistant" }, parts: [{ type: "tool", text: "ruído" }, { type: "text", text: "Corrigi o bug em foo.ts" }] },
    ]);
    expect(body).toStartWith("Corrigi o bug em foo.ts");
    expect(body).toContain("Criado pelo Harness Remote.");
    expect(body).not.toContain("ruído");
  });

  test("falls back to the footer and caps very long answers", () => {
    expect(prBodyFrom([])).toBe("---\nCriado pelo Harness Remote.");
    expect(prBodyFrom([{ info: { role: "assistant" }, parts: [{ type: "text", text: "y".repeat(9000) }] }]).length).toBeLessThan(6200);
  });
});

describe("pull request title", () => {
  const ask = [{ info: { role: "user" }, parts: [{ type: "text", text: "Adicione um README\ncom detalhes" }] }];
  test("keeps a real session title", () => expect(prTitleFrom("Corrige login", ask)).toBe("Corrige login"));
  test("replaces the placeholder with the first line of the first request, capped", () => {
    expect(prTitleFrom("Nova sessão", ask)).toBe("Adicione um README");
    expect(prTitleFrom("Nova sessão", [{ info: { role: "user" }, parts: [{ type: "text", text: "z".repeat(200) }] }]).length).toBe(72);
    expect(prTitleFrom("Nova sessão", [])).toBe("Nova sessão");
  });
});

describe("last repository and model", () => {
  test("are recalled next time and a blank choice forgets them", async () => {
    const { recallChoice, rememberChoice } = await import("../src/web/app/last-choice");
    const store = memory();
    expect(recallChoice("repository", store)).toBe("");
    rememberChoice("repository", "github:acme/storefront", store);
    expect(recallChoice("repository", store)).toBe("github:acme/storefront");
    rememberChoice("repository", "", store);
    expect(recallChoice("repository", store)).toBe("");
  });

  test("survive unavailable storage without throwing", async () => {
    const { recallChoice, rememberChoice } = await import("../src/web/app/last-choice");
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
    expect(() => rememberChoice("model", "a/b", broken)).not.toThrow();
    expect(recallChoice("model", broken)).toBe("");
  });
});
