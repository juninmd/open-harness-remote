import { describe, expect, test } from "bun:test";
import { permissionModes } from "../src/server/providers";
import { PERMISSION_MODES, permissionModeMeta } from "../src/web/app/permission-modes";

describe("web permission modes", () => {
  test("covers every server permission mode exactly once", () => {
    const webValues = PERMISSION_MODES.map(item => item.value).sort();
    const serverValues = [...permissionModes].sort();
    expect(webValues).toEqual(serverValues);
  });

  test("falls back to default for unknown or missing values", () => {
    expect(permissionModeMeta(undefined).value).toBe("default");
    expect(permissionModeMeta("invalid").value).toBe("default");
  });

  test("marks auto as live and full as dangerous YOLO mode", () => {
    const auto = permissionModeMeta("auto");
    expect(auto.effect).toBe("live");
    expect(auto.tone).toBe("auto");

    const full = permissionModeMeta("full");
    expect(full.tone).toBe("danger");
    expect(full.shortLabel).toBe("YOLO");
  });

  test("labels ask mode as assisted permission", () => {
    const ask = permissionModeMeta("ask");
    expect(ask.shortLabel).toBe("Assistida");
    expect(ask.effect).toBe("next");
  });
});
