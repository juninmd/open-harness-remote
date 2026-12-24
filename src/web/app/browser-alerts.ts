import { useEffect, useState } from "react";
import {
  UNSEEN_SESSIONS_KEY,
  loadUnseenSessions,
  subscribeUnseenSessions,
} from "./session-attention";
import { UNSEEN_STORAGE_KEY, readUnseen, subscribeUnseen, type UnseenStorage } from "./unseen";

/** Browser-local alert preferences, favicon badge and optional Web Audio chime (no audio files). */
export const ALERT_SOUND_STORAGE_KEY = "harness.alert-sound";
export const BASE_FAVICON_HREF = "/icon.svg";
export type AlertSoundKind = "approval" | "finished";
export type AlertStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): Storage | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; }
  catch { return undefined; }
}

export function readAlertSoundEnabled(store: Pick<Storage, "getItem"> | undefined = defaultStorage()): boolean {
  try { return store?.getItem(ALERT_SOUND_STORAGE_KEY) === "1"; }
  catch { return false; }
}

const soundListeners = new Set<() => void>();

export function subscribeAlertSound(listener: () => void): () => void {
  soundListeners.add(listener);
  return () => { soundListeners.delete(listener); };
}

export function saveAlertSoundEnabled(enabled: boolean, store: AlertStorage | undefined = defaultStorage()): void {
  try { store?.setItem(ALERT_SOUND_STORAGE_KEY, enabled ? "1" : "0"); }
  catch { /* Private mode keeps the preference for this visit only. */ }
  for (const listener of soundListeners) listener();
}

export function useAlertSoundEnabled(): readonly [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(() => readAlertSoundEnabled());
  useEffect(() => {
    const update = () => setEnabled(readAlertSoundEnabled());
    const off = subscribeAlertSound(update);
    const onStorage = (event: StorageEvent) => { if (event.key === ALERT_SOUND_STORAGE_KEY) update(); };
    window.addEventListener("storage", onStorage);
    return () => { off(); window.removeEventListener("storage", onStorage); };
  }, []);
  return [enabled, saveAlertSoundEnabled] as const;
}

export function faviconBadgeText(count: number): string {
  const whole = Math.max(0, Math.floor(count));
  return whole > 99 ? "99+" : String(whole);
}

/** Inline SVG favicon with a numbered badge, so the tab itself announces pending sessions. */
export function faviconBadgeSvg(count: number): string {
  if (count <= 0) return "";
  const label = faviconBadgeText(count);
  const fontSize = label.length >= 3 ? 17 : label.length === 2 ? 21 : 24;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
    '<rect width="64" height="64" rx="14" fill="#b04e2e"/>',
    '<g fill="none" stroke="#fbf2e2" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">',
    '<path d="M20 15 37 27 20 39"/><path d="M24 50h19"/>',
    "</g>",
    '<circle cx="46" cy="18" r="16" fill="#d64545" stroke="#181816" stroke-width="3"/>',
    `<text x="46" y="${label.length >= 3 ? 23 : 25}" text-anchor="middle" font-family="system-ui,sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff">${label}</text>`,
    "</svg>",
  ].join("");
}

export function faviconBadgeDataUrl(count: number): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(faviconBadgeSvg(count))}`;
}

/** Updates the SVG favicon link in place; zero restores the static app icon. */
export function applyFaviconBadge(count: number, doc: Document | undefined = typeof document === "undefined" ? undefined : document): void {
  if (!doc) return;
  const link = doc.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]') ?? doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  const base = link.dataset.baseHref ?? link.getAttribute("href") ?? BASE_FAVICON_HREF;
  if (!link.dataset.baseHref) link.dataset.baseHref = base;
  const href = count > 0 ? faviconBadgeDataUrl(count) : base;
  if (link.getAttribute("href") !== href) link.setAttribute("href", href);
}

export function countUnseen(store?: UnseenStorage): number {
  return new Set([...readUnseen(store), ...loadUnseenSessions(store)]).size;
}

export function useUnseenBadgeCount(): number {
  const [count, setCount] = useState(() => countUnseen());
  useEffect(() => {
    const update = () => setCount(countUnseen());
    const offSession = subscribeUnseen(update);
    const offList = subscribeUnseenSessions(update);
    const onStorage = (event: StorageEvent) => {
      if (event.key === UNSEEN_STORAGE_KEY || event.key === UNSEEN_SESSIONS_KEY) update();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      offSession();
      offList();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return count;
}

export interface AlertTone {
  frequency: number;
  start: number;
  duration: number;
  gain: number;
}

export function alertTones(kind: AlertSoundKind): AlertTone[] {
  if (kind === "approval") {
    return [
      { frequency: 880, start: 0, duration: 0.14, gain: 0.16 },
      { frequency: 880, start: 0.2, duration: 0.14, gain: 0.16 },
      { frequency: 1174.66, start: 0.4, duration: 0.24, gain: 0.18 },
    ];
  }
  return [
    { frequency: 659.25, start: 0, duration: 0.18, gain: 0.12 },
    { frequency: 880, start: 0.16, duration: 0.28, gain: 0.14 },
  ];
}

interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, time: number): void;
  exponentialRampToValueAtTime(value: number, time: number): void;
}
interface AudioNodeLike { connect(destination: unknown): unknown; }
interface OscillatorLike extends AudioNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}
interface GainLike extends AudioNodeLike { gain: AudioParamLike; }
export interface AlertAudioContext {
  currentTime: number;
  destination: unknown;
  state?: string;
  resume?: () => Promise<void>;
  createOscillator(): OscillatorLike;
  createGain(): GainLike;
}

function browserAudioContext(): AlertAudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  return new Ctor() as unknown as AlertAudioContext;
}

let sharedAudio: AlertAudioContext | null = null;
function sharedAudioContext(): AlertAudioContext | null {
  if (!sharedAudio || sharedAudio.state === "closed") sharedAudio = browserAudioContext();
  return sharedAudio;
}

export function playAlertSound(kind: AlertSoundKind, options: { force?: boolean; contextFactory?: () => AlertAudioContext | null } = {}): boolean {
  try {
    if (!options.force && !readAlertSoundEnabled()) return false;
    const context = (options.contextFactory ?? sharedAudioContext)();
    if (!context) return false;
    if (context.state === "suspended" && context.resume) void context.resume().catch(() => undefined);
    const base = context.currentTime;
    for (const tone of alertTones(kind)) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(tone.frequency, base + tone.start);
      gain.gain.setValueAtTime(0.0001, base + tone.start);
      gain.gain.exponentialRampToValueAtTime(tone.gain, base + tone.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + tone.start + tone.duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(base + tone.start);
      oscillator.stop(base + tone.start + tone.duration + 0.02);
    }
    return true;
  } catch { return false; }
}
