/**
 * Read an agent reply aloud with the browser's own speech synthesis: Markdown is turned into what a
 * person would say, and long replies are split because some engines stop an utterance after ~15 s.
 * Every pattern here is line-local (`[ \t]`, never `\s` across lines) so long replies stay linear.
 */

/** ~12 s of pt-BR speech: under the cutoff some engines apply to a single utterance. */
const CHUNK_MAX = 160;
const CODE = "\u0000";

/** Plain sentences from a Markdown reply; code blocks are announced, never spelled out. */
export function speakableText(markdown: string): string {
  const inline: string[] = [];
  let text = markdown
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, "\n(trecho de código)\n")
    .replace(/^[ \t]*(```|~~~).*$/gm, "\n(trecho de código)\n")
    // Inline code keeps its exact text (snake_case, globs, dunder names): set aside before emphasis is stripped.
    .replace(/`([^`\n]+)`/g, (_, code: string) => `${CODE}${inline.push(code) - 1}${CODE}`)
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, " ")
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
    .replace(/https?:\/\/[^\s)]+/g, "link")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*(?::?-+:?[ \t]*)?$/gm, "")
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, "")
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, "$1")
    .replace(/[ \t]*\|[ \t]*/g, ", ");
  // Nested emphasis (`**a _b_**`) needs more than one pass; markers only count at word edges (`2*3*4`, `max_tokens`).
  for (let pass = 0; pass < 3; pass++) {
    const next = text
      .replace(/~~(?=\S)([^\n]*?\S)~~/g, "$1")
      .replace(/(?<![\p{L}\p{N}_*])(\*\*|\*|__|_)(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}_])/gu, "$2");
    if (next === text) break;
    text = next;
  }
  return text
    .replace(new RegExp(`${CODE}(\\d+)${CODE}`, "g"), (_, index: string) => inline[Number(index)] ?? "")
    .replace(/[ \t]+/g, " ")
    .split("\n").map(line => line.trim()).filter(Boolean)
    .map(line => /[.!?:;…,]$/.test(line) ? line : `${line}.`)
    .join(" ")
    .trim();
}

/** Sentence-sized pieces of at most `max` characters, in reading order, cut at a space when a sentence is too long. */
export function speechChunks(text: string, max = CHUNK_MAX): string[] {
  // A sentence ends at punctuation followed by a space or the end, so `src/push.ts` and `2.4.5` stay whole.
  const sentences = text.match(/.+?(?:[.!?…]+(?=\s|$)|$)/g) ?? [];
  const pieces: string[] = [];
  for (const raw of sentences) {
    let sentence = raw.trim();
    while (sentence.length > max) {
      const cut = sentence.lastIndexOf(" ", max);
      const at = cut > max / 2 ? cut : max;
      pieces.push(sentence.slice(0, at).trim());
      sentence = sentence.slice(at).trim();
    }
    if (sentence) pieces.push(sentence);
  }
  const chunks: string[] = [];
  for (const piece of pieces) {
    const last = chunks.at(-1);
    if (last && last.length + 1 + piece.length <= max) chunks[chunks.length - 1] = `${last} ${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

type Voice = { lang: string; localService?: boolean };

/** Brazilian Portuguese first, then any Portuguese; voices on the device before network voices. */
export function pickVoice<T extends Voice>(voices: readonly T[]): T | undefined {
  const lang = (voice: T) => voice.lang.toLowerCase().replace("_", "-");
  const ranked = [
    (voice: T) => lang(voice) === "pt-br" && voice.localService !== false,
    (voice: T) => lang(voice).startsWith("pt") && voice.localService !== false,
    (voice: T) => lang(voice) === "pt-br",
    (voice: T) => lang(voice).startsWith("pt"),
  ];
  for (const test of ranked) {
    const found = voices.find(test);
    if (found) return found;
  }
  return undefined;
}

type Synth = Pick<SpeechSynthesis, "speak" | "cancel" | "getVoices"> & { resume?: () => void };

let current: (() => void) | undefined;
// Utterances are kept referenced until they end: some engines drop `onend` of a collected one.
const live = new Set<SpeechSynthesisUtterance>();

/** Stops whatever reply is being read (dictation calls this so the mic does not transcribe the voice). */
export function stopReading(): void {
  current?.();
}

/**
 * Reads `markdown` aloud, stopping any reply already being read. `onDone` runs once, when the reply ends,
 * fails or is stopped. Returns the stop function, or undefined when there is nothing to say.
 */
export function readAloud(markdown: string, onDone: () => void, synth: Synth | undefined = typeof window !== "undefined" ? window.speechSynthesis : undefined): (() => void) | undefined {
  if (!synth) return undefined;
  stopReading();
  const chunks = speechChunks(speakableText(markdown));
  if (!chunks.length) return undefined;
  const voice = pickVoice(synth.getVoices());
  const mine = new Set<SpeechSynthesisUtterance>();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    for (const utterance of mine) live.delete(utterance);
    if (current === stop) current = undefined;
    onDone();
  };
  const stop = () => {
    if (finished) return;
    finish();
    synth.cancel();
  };
  current = stop;
  // A leftover queue (or Chrome's stuck pause) would otherwise play before this reply.
  synth.cancel();
  synth.resume?.();
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.lang = voice?.lang ?? "pt-BR";
    // Some WebViews hand out voice objects they then refuse; the language alone still picks one.
    try { if (voice) utterance.voice = voice as unknown as SpeechSynthesisVoice; } catch { /* keep the engine's choice for `lang` */ }
    if (index === chunks.length - 1) utterance.onend = finish;
    // One failed chunk ends the whole reading, so the button never shows "Ouvir" while chunks still play.
    utterance.onerror = stop;
    mine.add(utterance);
    live.add(utterance);
    synth.speak(utterance);
  });
  return stop;
}

if (typeof window !== "undefined") {
  // Voices load asynchronously on most engines: ask once so the first tap already sees them.
  window.speechSynthesis?.getVoices();
  // iOS drops `onend` when the page is hidden for good; never leave the button stuck on "Parar".
  window.addEventListener("pagehide", stopReading);
}
