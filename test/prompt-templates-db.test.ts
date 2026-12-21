import { SQL } from "bun";
import { expect, test } from "bun:test";
import { BUILTIN_PROMPT_TEMPLATES, PromptTemplateError, PromptTemplates } from "../src/server/prompt-templates";

const testUrl = process.env.HARNESS_TEST_DATABASE_URL;

test.skipIf(!testUrl)("saved prompts are owner-scoped, editable and never overwrite built-ins", async () => {
  const db = new SQL(testUrl!);
  const owner = `prompt-test-${crypto.randomUUID()}`;
  const other = `prompt-other-${crypto.randomUUID()}`;
  try {
    await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(814321926)`;
      await tx.unsafe(await Bun.file(new URL("../migrations/021_prompt_templates.sql", import.meta.url)).text()).simple();
    });
    const prompts = new PromptTemplates(db);
    expect((await prompts.list(owner)).map(item => item.id)).toEqual(expect.arrayContaining(BUILTIN_PROMPT_TEMPLATES.map(item => item.id)));
    const created = await prompts.create(owner, { title: "Revisar PR", description: "Foco em risco", content: "Revise o diff.", category: "Entrega" });
    expect(created).toMatchObject({ title: "Revisar PR", description: "Foco em risco", content: "Revise o diff.", category: "Entrega", builtin: false });
    expect((await prompts.list(owner)).some(item => item.id === created.id)).toBe(true);
    expect((await prompts.list(other)).some(item => item.id === created.id)).toBe(false);
    const updated = await prompts.update(owner, created.id, { title: "Revisar PR com testes" });
    expect(updated?.title).toBe("Revisar PR com testes");
    expect(await prompts.update(other, created.id, { title: "invasão" })).toBeUndefined();
    await expect(prompts.update(owner, "builtin-review", { title: "x" })).rejects.toMatchObject({ status: 409 });
    await expect(prompts.remove(owner, "builtin-review")).rejects.toBeInstanceOf(PromptTemplateError);
    expect(await prompts.remove(other, created.id)).toBe(false);
    expect(await prompts.remove(owner, created.id)).toBe(true);
    expect(await prompts.remove(owner, created.id)).toBe(false);
  } finally {
    await db`DELETE FROM harness_prompt_templates WHERE owner_id IN (${owner}, ${other})`;
    await db.close();
  }
});
