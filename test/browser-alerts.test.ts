import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ALERT_SOUND_STORAGE_KEY,
  BASE_FAVICON_HREF,
  alertTones,
  applyFaviconBadge,
  countUnseen,
  faviconBadgeDataUrl,
  faviconBadgeSvg,
  faviconBadgeText,
  playAlertSound,
  readAlertSoundEnabled,
  saveAlertSoundEnabled,
  subscribeAlertSound,
  type AlertAudioContext,
  type AlertStorage,
} from "../src/web/app/browser-alerts";
import { UNSEEN_SESSIONS_KEY } from "../src/web/app/session-attention";
import { UNSEEN_STORAGE_KEY } from "../src/web/app/unseen";

function memory(values: Record<string, string> = {}) {
  const data = new Map(Object.entries(values));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  } satisfies AlertStorage & { data: Map<string, string> };
}

function fakeAudio() {
  const tones: { frequency: number; start: number; stop: number; ramps: number[] }[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    exponentialRampToValueAtTime(value: number) {},
  });
  const context = {
    currentTime: 10,
    destination: {},
    state: "running",
    createOscillator() {
      const record = { frequency: 0, start: 0, stop: 0, ramps: [] as number[] };
      tones.push(record);
      return {
        type: "sine",
        frequency: { ...param(), setValueAtTime: (value: number) => { record.frequency = value; } },
        connect() { return this; },
        start: (when = 0) => { record.start = when; },
        stop: (when = 0) => { record.stop = when; },
      };
    },
    createGain() {
      const record = tones.at(-1)!;
      return {
        gain: { ...param(), exponentialRampToValueAtTime: (value: number) => { record.ramps.push(value); } },
        connect() { return this; },
      };
    },
  };
  return { context: context as unknown as AlertAudioContext, tones };
}

function withLocalStorage<T>(store: AlertStorage, run: () => T): T {
  const key = "localStorage";
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value: store, configurable: true });
  try { return run(); }
  finally {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

describe("browser alert preferences", () => {
  test("defaults to silent, persists the toggle and tolerates broken storage", () => {
    const store = memory();
    expect(readAlertSoundEnabled(store)).toBe(false);
    saveAlertSoundEnabled(true, store);
    expect(store.data.get(ALERT_SOUND_STORAGE_KEY)).toBe("1");
    expect(readAlertSoundEnabled(store)).toBe(true);
    saveAlertSoundEnabled(false, store);
    expect(store.data.get(ALERT_SOUND_STORAGE_KEY)).toBe("0");
    expect(readAlertSoundEnabled(store)).toBe(false);
    store.setItem(ALERT_SOUND_STORAGE_KEY, "garbage");
    expect(readAlertSoundEnabled(store)).toBe(false);
    const broken: AlertStorage = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(readAlertSoundEnabled(broken)).toBe(false);
    expect(() => saveAlertSoundEnabled(true, broken)).not.toThrow();
  });

  test("notifies subscribers when the preference changes", () => {
    const store = memory();
    let calls = 0;
    const off = subscribeAlertSound(() => { calls += 1; });
    saveAlertSoundEnabled(true, store);
    saveAlertSoundEnabled(false, store);
    off();
    saveAlertSoundEnabled(true, store);
    expect(calls).toBe(2);
  });
});

describe("favicon badge", () => {
  test("renders a numbered SVG and caps large counts", () => {
    expect(faviconBadgeSvg(0)).toBe("");
    expect(faviconBadgeText(3)).toBe("3");
    expect(faviconBadgeText(42)).toBe("42");
    expect(faviconBadgeText(150)).toBe("99+");
    expect(faviconBadgeSvg(3)).toContain(">3</text>");
    expect(faviconBadgeSvg(150)).toContain(">99+</text>");
    expect(faviconBadgeDataUrl(2)).toStartWith("data:image/svg+xml;charset=utf-8,");
  });

  test("updates the SVG favicon link in place and restores the base icon", () => {
    const attrs = new Map<string, string>([["href", BASE_FAVICON_HREF]]);
    const link = {
      dataset: {} as Record<string, string>,
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => { attrs.set(name, value); },
    };
    const doc = { querySelector: () => link } as unknown as Document;
    applyFaviconBadge(2, doc);
    expect(attrs.get("href")).toBe(faviconBadgeDataUrl(2));
    applyFaviconBadge(0, doc);
    expect(attrs.get("href")).toBe(BASE_FAVICON_HREF);
    expect(() => applyFaviconBadge(2, { querySelector: () => null } as unknown as Document)).not.toThrow();
  });

  test("combines unseen sessions from the list and session stores without duplicates", () => {
    const store = memory({
      [UNSEEN_STORAGE_KEY]: JSON.stringify(["a", "b"]),
      [UNSEEN_SESSIONS_KEY]: JSON.stringify(["b", "c"]),
    });
    expect(countUnseen(store)).toBe(3);
    expect(countUnseen(memory())).toBe(0);
    const store2 = memory({
      [UNSEEN_STORAGE_KEY]: "not-json",
      [UNSEEN_SESSIONS_KEY]: JSON.stringify(["only"]),
    });
    expect(countUnseen(store2)).toBe(1);
  });
});

describe("Web Audio alert chime", () => {
  test("uses distinct sine patterns for approval and finished events", () => {
    const approval = alertTones("approval");
    const finished = alertTones("finished");
    expect(approval).toHaveLength(3);
    expect(finished).toHaveLength(2);
    expect(approval[0]!.frequency).not.toBe(finished[0]!.frequency);
    expect(approval[2]!.frequency).toBeGreaterThan(approval[0]!.frequency);
    for (const tone of [...approval, ...finished]) {
      expect(tone.duration).toBeGreaterThan(0);
      expect(tone.gain).toBeGreaterThan(0);
    }
    expect(finished[1]!.start).toBeGreaterThan(finished[0]!.start);
  });

  test("stays silent when disabled and schedules tones when enabled or forced", () => {
    const store = memory();
    saveAlertSoundEnabled(false, store);
    let builds = 0;
    const factory = () => {
      builds += 1;
      return fakeAudio().context;
    };
    expect(withLocalStorage(store, () => playAlertSound("finished", { contextFactory: factory }))).toBe(false);
    expect(builds).toBe(0);

    const forced = fakeAudio();
    expect(withLocalStorage(store, () => playAlertSound("approval", { force: true, contextFactory: () => forced.context }))).toBe(true);
    expect(forced.tones.map(tone => tone.frequency)).toEqual([880, 880, 1174.66]);
    expect(forced.tones.map(tone => tone.start)).toEqual([10, 10.2, 10.4]);
    expect(forced.tones.every(tone => tone.stop > tone.start && tone.ramps.length === 2)).toBe(true);

    saveAlertSoundEnabled(true, store);
    const enabled = fakeAudio();
    expect(withLocalStorage(store, () => playAlertSound("finished", { contextFactory: () => enabled.context }))).toBe(true);
    expect(enabled.tones).toHaveLength(2);
  });

  test("resumes a suspended context and never throws without audio support", () => {
    const resumed: number[] = [];
    const audio = fakeAudio();
    const context = {
      ...audio.context,
      state: "suspended",
      resume: async () => { resumed.push(1); },
    } as AlertAudioContext;
    expect(withLocalStorage(memory(), () => playAlertSound("finished", { force: true, contextFactory: () => context }))).toBe(true);
    expect(resumed).toHaveLength(1);
    expect(withLocalStorage(memory(), () => playAlertSound("finished", { force: true, contextFactory: () => null }))).toBe(false);
    expect(withLocalStorage(memory(), () => playAlertSound("finished", {
      force: true,
      contextFactory: () => { throw new Error("no audio"); },
    }))).toBe(false);
  });
});

describe("browser alert wiring", () => {
  const read = (path: string) => readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");

  test("mounts the favicon badge, sidebar toggle and settings controls, and plays sounds on attention events", () => {
    expect(read("App.tsx")).toContain("<AlertBadge />");
    expect(read("app/Shell.tsx")).toContain("<SoundToggle />");
    expect(read("pages/session/useAttention.ts")).toContain("playAlertSound(");
    expect(read("pages/Sessions.tsx")).toContain("playAlertSound(");
    const settings = read("pages/settings/Notifications.tsx");
    for (const id of ["alert-sound-enabled", "test-alert-sound", "alert-sound-status", "alert-favicon-preview"]) {
      expect(settings).toContain(id);
    }
  });
});
