/**
 * Keeps a saved transcript under the storage limit instead of losing it.
 *
 * The history poll saves the whole conversation every time. Once it grew past the limit the old code deleted
 * the saved copy, so an archived session showed an empty conversation. Here the longest strings (long tool
 * outputs, inline images) are cut first, a step at a time, and only if that is not enough the oldest messages are dropped; the
 * newest messages, which matter most when reopening an archived session, are always kept.
 */
export const TRANSCRIPT_LIMIT_BYTES = 8 * 1024 * 1024;
/** Strings are cut to these lengths in turn, largest first, so only as much as needed is lost. */
const CUT_STEPS = [1024 * 1024, 256 * 1024, 64 * 1024, 16 * 1024];

export type FittedTranscript = { transcript: unknown[]; cutStrings: number; droppedMessages: number };

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function head(text: string, keep: number) {
  let end = keep;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--; // never split a surrogate pair
  const omitted = Math.ceil(Buffer.byteLength(text.slice(end)) / 1024);
  return `${text.slice(0, end)}\n… [${omitted} KiB omitidos ao salvar a transcrição]`;
}

function shorten(value: unknown, keep: number, cut: Set<string>, path = ""): unknown {
  if (typeof value === "string") {
    if (value.length <= keep) return value;
    cut.add(path);
    return head(value, keep);
  }
  if (Array.isArray(value)) return value.map((item, index) => shorten(item, keep, cut, `${path}/${index}`));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shorten(item, keep, cut, `${path}/${key}`)]));
  }
  return value;
}

function longestString(value: unknown): number {
  if (typeof value === "string") return value.length;
  let longest = 0;
  if (Array.isArray(value)) for (const item of value) longest = Math.max(longest, longestString(item));
  else if (value && typeof value === "object") for (const item of Object.values(value)) longest = Math.max(longest, longestString(item));
  return longest;
}

/** Returns the transcript as it fits in `limit`, or null when not even the newest message fits. */
export function fitTranscript(transcript: unknown[], limit = TRANSCRIPT_LIMIT_BYTES): FittedTranscript | null {
  if (bytes(transcript) <= limit) return { transcript, cutStrings: 0, droppedMessages: 0 };
  let cut = new Set<string>();
  let shortened = transcript;
  const longest = longestString(transcript);
  for (const keep of CUT_STEPS) {
    // A step that finds nothing longer than `keep` changes nothing; skip the copy and the size check.
    if (longest <= keep) continue;
    // Always cut from the original, so each marker counts everything that was left out.
    cut = new Set<string>();
    shortened = transcript.map((message, index) => shorten(message, keep, cut, `${index}`));
    if (bytes(shortened) <= limit) return { transcript: shortened, cutStrings: cut.size, droppedMessages: 0 };
  }
  const sizes = shortened.map(bytes);
  // "[" + items joined by "," + "]"
  let total = 2 + sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, sizes.length - 1);
  let start = 0;
  while (total > limit && start < shortened.length) {
    total -= sizes[start]! + (start < shortened.length - 1 ? 1 : 0);
    start++;
  }
  if (start >= shortened.length) return null;
  return { transcript: shortened.slice(start), cutStrings: cut.size, droppedMessages: start };
}
