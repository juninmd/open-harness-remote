import { describe, expect, test } from "bun:test";
import { permissionRules, validateProviderUpdate } from "../src/server/providers";

describe("permission modes", () => {
  test("default adds no rules so existing sessions keep OpenCode's behavior", () => {
    expect(permissionRules(undefined)).toEqual([]);
    expect(permissionRules("default")).toEqual([]);
  });

  test("ask requires approval for shell and edits", () => {
    expect(permissionRules("ask")).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
    ]);
  });

  test("readonly denies edits and still asks before shell", () => {
    const rules = permissionRules("readonly");
    expect(rules.find(rule => rule.action === "edit")?.effect).toBe("deny");
    expect(rules.find(rule => rule.action === "shell")?.effect).toBe("ask");
  });

  test("full allows everything", () => {
    expect(permissionRules("full")).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
  });

  test("auto asks OpenCode and lets the manager classifier reply", () => {
    expect(permissionRules("auto")).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
    ]);
  });

  test("the settings payload only accepts known modes", () => {
    expect(validateProviderUpdate({ permissionMode: "readonly" }).permissionMode).toBe("readonly");
    expect(validateProviderUpdate({ permissionMode: "auto" }).permissionMode).toBe("auto");
    expect(() => validateProviderUpdate({ permissionMode: "yolo" })).toThrow();
  });

  test("the opt-in classifier model is optional and validated when set", () => {
    expect(validateProviderUpdate({ autoPermissionModel: "  " }).autoPermissionModel).toBe("");
    expect(validateProviderUpdate({ autoPermissionModel: "litellm/classifier" }).autoPermissionModel).toBe("litellm/classifier");
    expect(() => validateProviderUpdate({ autoPermissionModel: "classifier" })).toThrow("classificador");
  });
});
