import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SIDE_PANE_WIDTH,
  MAX_SIDE_PANE_WIDTH,
  MIN_CHAT_PANE_WIDTH,
  MIN_SIDE_PANE_WIDTH,
  PANE_KEY_STEP,
  PANE_KEY_STEP_LARGE,
  SIDE_PANE_STORAGE_KEY,
  clampPaneWidth,
  paneWidthBounds,
  readStoredPaneWidth,
  resolvePaneResizeKey,
  writeStoredPaneWidth,
} from "../src/web/app/pane-resize";

describe("pane resize bounds", () => {
  test("caps the side pane at 780px or 65vw and keeps room for the conversation", () => {
    expect(paneWidthBounds(1920, 1600)).toEqual({ min: 320, max: MAX_SIDE_PANE_WIDTH });
    expect(paneWidthBounds(1000, 1200)).toEqual({ min: 320, max: 650 });
    expect(paneWidthBounds(1280, 1024)).toEqual({ min: 320, max: 664 });
    expect(paneWidthBounds(1280, 900)).toEqual({ min: 320, max: 900 - MIN_CHAT_PANE_WIDTH });
    expect(paneWidthBounds(1280, 600)).toEqual({ min: 320, max: 320 });
  });

  test("never lets an unknown or tiny container collapse the range", () => {
    expect(paneWidthBounds(1280)).toEqual({ min: 320, max: 780 });
    expect(paneWidthBounds(Number.NaN, Number.NaN)).toEqual({ min: 320, max: 666 });
    expect(paneWidthBounds(400, 500)).toEqual({ min: 320, max: 320 });
  });

  test("clamps dragged widths inside the safe range and rounds fractional pixels", () => {
    const bounds = { min: 320, max: 780 };
    expect(clampPaneWidth(100, bounds)).toBe(MIN_SIDE_PANE_WIDTH);
    expect(clampPaneWidth(2000, bounds)).toBe(MAX_SIDE_PANE_WIDTH);
    expect(clampPaneWidth(512.6, bounds)).toBe(513);
    expect(clampPaneWidth(Number.NaN, bounds)).toBe(DEFAULT_SIDE_PANE_WIDTH);
  });
});

describe("pane width storage", () => {
  test("reads positive finite values and ignores malformed entries", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    };
    writeStoredPaneWidth(540.4, storage);
    expect(store.get(SIDE_PANE_STORAGE_KEY)).toBe("540");
    expect(readStoredPaneWidth(storage)).toBe(540);
    for (const raw of ["", "abc", "-20", "0", "Infinity", "NaN"]) {
      store.set(SIDE_PANE_STORAGE_KEY, raw);
      expect(readStoredPaneWidth(storage), raw).toBeNull();
    }
  });

  test("degrades silently when storage is unavailable", () => {
    const broken = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(readStoredPaneWidth(broken)).toBeNull();
    expect(() => writeStoredPaneWidth(500, broken)).not.toThrow();
    expect(readStoredPaneWidth(null)).toBeNull();
    expect(() => writeStoredPaneWidth(500, null)).not.toThrow();
  });
});

describe("pane resize keyboard", () => {
  const bounds = { min: 320, max: 780 };

  test("moves in 24px steps and 64px with Shift", () => {
    expect(resolvePaneResizeKey("ArrowLeft", 440, { bounds })).toBe(440 + PANE_KEY_STEP);
    expect(resolvePaneResizeKey("ArrowRight", 440, { bounds })).toBe(440 - PANE_KEY_STEP);
    expect(resolvePaneResizeKey("ArrowLeft", 440, { bounds, shiftKey: true })).toBe(440 + PANE_KEY_STEP_LARGE);
    expect(resolvePaneResizeKey("ArrowRight", 440, { bounds, shiftKey: true })).toBe(440 - PANE_KEY_STEP_LARGE);
  });

  test("clamps step edges to min and max", () => {
    expect(resolvePaneResizeKey("ArrowRight", 330, { bounds })).toBe(320);
    expect(resolvePaneResizeKey("ArrowLeft", 770, { bounds })).toBe(780);
    expect(resolvePaneResizeKey("ArrowLeft", 780, { bounds })).toBe(780);
    expect(resolvePaneResizeKey("ArrowRight", 320, { bounds })).toBe(320);
  });

  test("Home and End jump to the limits", () => {
    expect(resolvePaneResizeKey("Home", 500, { bounds })).toBe(320);
    expect(resolvePaneResizeKey("End", 500, { bounds })).toBe(780);
  });

  test("Enter and 0 restore the default width, clamped to the current bounds", () => {
    expect(resolvePaneResizeKey("Enter", 650, { bounds })).toBe(DEFAULT_SIDE_PANE_WIDTH);
    expect(resolvePaneResizeKey("0", 650, { bounds })).toBe(DEFAULT_SIDE_PANE_WIDTH);
    expect(resolvePaneResizeKey("Enter", 350, { bounds: { min: 320, max: 380 } })).toBe(380);
  });

  test("ignores unrelated keys", () => {
    expect(resolvePaneResizeKey("Tab", 440, { bounds })).toBeNull();
    expect(resolvePaneResizeKey("Escape", 440, { bounds })).toBeNull();
    expect(resolvePaneResizeKey("1", 440, { bounds })).toBeNull();
  });
});
