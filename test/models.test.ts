import { describe, expect, test } from "bun:test";
import { filterModels, modelOptionsFromView } from "../src/web/app/models";

const MODELS = ["litellm/openai/gpt-5", "litellm/openai/gpt-4o-mini", "opencode-go/kimi-k2.5"];

describe("filterModels", () => {
  test("an empty or blank query keeps the whole list in order", () => {
    expect(filterModels(MODELS, "")).toEqual(MODELS);
    expect(filterModels(MODELS, "   ")).toEqual(MODELS);
  });

  test("every typed word must match somewhere in the provider/model id, ignoring case", () => {
    expect(filterModels(MODELS, "GPT-5")).toEqual(["litellm/openai/gpt-5"]);
    expect(filterModels(MODELS, "openai mini")).toEqual(["litellm/openai/gpt-4o-mini"]);
    expect(filterModels(MODELS, "opencode kimi")).toEqual(["opencode-go/kimi-k2.5"]);
  });

  test("a query nothing matches yields an empty list, never a fallback to everything", () => {
    expect(filterModels(MODELS, "claude")).toEqual([]);
  });

  test("builds model options from LiteLLM, enabled custom providers and the default model", () => {
    expect(modelOptionsFromView({
      litellm: { models: ["openai/gpt-4o-mini", "litellm/already"] },
      customProviders: [
        { id: "ollama", enabled: true, models: ["llama3.1:8b"] },
        { id: "off", enabled: false, models: ["x"] },
      ],
      defaultModel: "litellm/openai/gpt-4o-mini",
    })).toEqual(["litellm/openai/gpt-4o-mini", "litellm/already", "ollama/llama3.1:8b"]);
    expect(modelOptionsFromView({})).toEqual([]);
  });
});
