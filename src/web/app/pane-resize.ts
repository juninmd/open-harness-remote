export const SIDE_PANE_STORAGE_KEY = "harness.sidePaneWidth";
export const MIN_SIDE_PANE_WIDTH = 320;
export const MAX_SIDE_PANE_WIDTH = 780;
export const MIN_CHAT_PANE_WIDTH = 360;
export const DEFAULT_SIDE_PANE_WIDTH = 440;
export const PANE_KEY_STEP = 24;
export const PANE_KEY_STEP_LARGE = 64;

export type PaneWidthBounds = { min: number; max: number };

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Safe range for the side pane: never overlaps the conversation or exceeds the viewport cap. */
export function paneWidthBounds(viewportWidth: number, containerWidth?: number): PaneWidthBounds {
  const viewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1024;
  const cap = Math.min(MAX_SIDE_PANE_WIDTH, viewport * 0.65);
  const containerCap = Number.isFinite(containerWidth) && (containerWidth ?? 0) > 0
    ? (containerWidth as number) - MIN_CHAT_PANE_WIDTH
    : cap;
  const max = Math.max(MIN_SIDE_PANE_WIDTH, Math.min(cap, containerCap));
  return { min: MIN_SIDE_PANE_WIDTH, max: Math.round(max) };
}

export function clampPaneWidth(width: number, bounds: PaneWidthBounds): number {
  const fallback = Math.min(Math.max(DEFAULT_SIDE_PANE_WIDTH, bounds.min), bounds.max);
  if (!Number.isFinite(width)) return fallback;
  return Math.min(Math.max(Math.round(width), bounds.min), bounds.max);
}

/** Storage can throw in private windows; the resize still works for the current visit. */
export function readStoredPaneWidth(storage: StorageLike | null = browserStorage()): number | null {
  try {
    const raw = storage?.getItem(SIDE_PANE_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  } catch {
    return null;
  }
}

export function writeStoredPaneWidth(width: number, storage: StorageLike | null = browserStorage()): void {
  try {
    storage?.setItem(SIDE_PANE_STORAGE_KEY, String(Math.round(width)));
  } catch {
    /* Private browsing keeps the width for this visit only. */
  }
}

export type PaneResizeKeyOptions = {
  shiftKey?: boolean;
  bounds: PaneWidthBounds;
  defaultWidth?: number;
};

/** Arrow keys move the divider; Home/End hit the limits; Enter/0 restores the default. */
export function resolvePaneResizeKey(key: string, current: number, options: PaneResizeKeyOptions): number | null {
  const { bounds, shiftKey = false, defaultWidth = DEFAULT_SIDE_PANE_WIDTH } = options;
  const base = clampPaneWidth(current, bounds);
  const step = shiftKey ? PANE_KEY_STEP_LARGE : PANE_KEY_STEP;
  switch (key) {
    case "ArrowLeft": return clampPaneWidth(base + step, bounds);
    case "ArrowRight": return clampPaneWidth(base - step, bounds);
    case "Home": return bounds.min;
    case "End": return bounds.max;
    case "Enter":
    case "0": return clampPaneWidth(defaultWidth, bounds);
    default: return null;
  }
}
