import { expect, test } from "bun:test";
import { CUSTOM_CHOICE, filterChoices, matchesChoice, resolveChoice } from "../src/web/app/choices";
import { litellmChoice, modelGroups } from "../src/web/pages/settings/DefaultModel";
import { fromLines, toLines } from "../src/web/pages/settings/ModelChecklist";
import { OPENCODE_THEMES } from "../src/web/pages/settings/opencode-themes";

const groups = [{ choices: [{ value: "main" }, { value: "dev" }] }];

test("a listed value is selected as is", () => {
  expect(resolveChoice("dev", groups, true, false)).toEqual({ selectValue: "dev", unknown: false, custom: false });
});

test("an unlisted value switches to the free-text field so it is never lost", () => {
  expect(resolveChoice("release/1.0", groups, true, false)).toEqual({ selectValue: CUSTOM_CHOICE, unknown: true, custom: true });
});

test("without a free-text escape an unlisted value is only flagged, not rewritten", () => {
  expect(resolveChoice("legacy", groups, false, false)).toEqual({ selectValue: "legacy", unknown: true, custom: false });
});

test("the empty value is the default option, never custom", () => {
  expect(resolveChoice("", groups, true, false)).toEqual({ selectValue: "", unknown: false, custom: false });
});

test("choosing the escape hatch keeps the free-text field open even for a listed value", () => {
  expect(resolveChoice("main", groups, true, true).custom).toBe(true);
});

test("filter matches every word against id and label", () => {
  const list = [{ value: "opencode-go/kimi", label: "Kimi K2" }, { value: "litellm/gpt" }];
  expect(filterChoices(list, "go kimi").map(choice => choice.value)).toEqual(["opencode-go/kimi"]);
  expect(filterChoices(list, "")).toHaveLength(2);
});

test("LiteLLM ids gain the provider prefix exactly once", () => {
  expect(litellmChoice("openai/gpt-4o-mini")).toBe("litellm/openai/gpt-4o-mini");
  expect(litellmChoice("litellm/openai/gpt-4o-mini")).toBe("litellm/openai/gpt-4o-mini");
});

test("model groups omit empty providers", () => {
  expect(modelGroups([], [])).toEqual([]);
  const result = modelGroups([{ id: "opencode-go/kimi", name: "Kimi" }], ["m"]);
  expect(result.map(group => group.label)).toEqual(["OpenCode Go", "LiteLLM"]);
  expect(result[1].choices[0].value).toBe("litellm/m");
});

test("model groups include enabled custom providers and skip disabled ones", () => {
  const base = { baseUrl: "http://x/v1", auth: { type: "none" as const }, headers: {}, secretSet: false };
  const result = modelGroups([], [], [
    { ...base, id: "ollama", name: "Ollama", enabled: true, models: ["llama3.1:8b"] },
    { ...base, id: "off", name: "Off", enabled: false, models: ["m"] },
  ]);
  expect(result).toEqual([{ label: "Ollama", choices: [{ value: "ollama/llama3.1:8b", label: "llama3.1:8b", description: "Ollama" }] }]);
});

test("model lines round-trip without duplicates or blanks", () => {
  expect(fromLines("a\n\nb, a ,c")).toEqual(["a", "b", "c"]);
  expect(toLines(["a", "b"])).toBe("a\nb");
});

test("theme list leads with system and has no duplicate names", () => {
  const names = OPENCODE_THEMES.flatMap(group => group.choices.map(choice => choice.value));
  expect(names[0]).toBe("system");
  expect(new Set(names).size).toBe(names.length);
});

test("search ignores accents and case and also looks at the id and the group", () => {
  const option = { value: "opencode-go/kimi-k2.5", label: "Kimi K2.5", description: "OpenCode Go" };
  expect(matchesChoice(option, "KIMI")).toBe(true);
  expect(matchesChoice(option, "go k2")).toBe(true);
  expect(matchesChoice(option, "opencode-go/kimi")).toBe(true);
  expect(matchesChoice({ value: "pt", label: "Português" }, "portugues")).toBe(true);
  expect(matchesChoice(option, "glm")).toBe(false);
  expect(matchesChoice(option, "   ")).toBe(true);
});
