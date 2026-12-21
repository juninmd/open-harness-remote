import { describe, expect, test } from "bun:test";
import { compactTokens, contextPercent, contextTone } from "../src/web/app/context-usage";

describe("context usage", () => {
  test("percent is capped at 100 and unknown without a window size", () => {
    expect(contextPercent(50_000, 200_000)).toBe(25);
    expect(contextPercent(250_000, 200_000)).toBe(100);
    expect(contextPercent(10, null)).toBeNull();
    expect(contextPercent(10, 0)).toBeNull();
  });

  test("the tone warns at 70% and turns critical at 90%, the zone where compaction kicks in", () => {
    expect(contextTone(null)).toBe("unknown");
    expect(contextTone(69)).toBe("ok");
    expect(contextTone(70)).toBe("warn");
    expect(contextTone(89)).toBe("warn");
    expect(contextTone(90)).toBe("danger");
  });

  test("compact tokens read in pt-BR", () => {
    expect(compactTokens(200_000)).toContain("200");
    expect(compactTokens(950)).toBe("950");
  });
});
