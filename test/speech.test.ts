import { beforeAll, describe, expect, test } from "bun:test";
import { pickVoice, readAloud, speakableText, speechChunks, stopReading } from "../src/web/pages/session/speech";

class FakeUtterance {
  lang = "";
  voice: unknown;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}
beforeAll(() => { (globalThis as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance; });

/** Behaves like a real engine: cancel() fires `error` on every queued utterance. */
function fakeSynth(voices: { lang: string; localService?: boolean }[] = []) {
  const queue: FakeUtterance[] = [];
  return {
    queue,
    getVoices: () => voices as unknown as SpeechSynthesisVoice[],
    speak(utterance: SpeechSynthesisUtterance) { queue.push(utterance as unknown as FakeUtterance); },
    cancel() { for (const item of queue.splice(0)) item.onerror?.(); },
    finishAll() { for (const item of queue.splice(0)) item.onend?.(); },
    failFirst() { queue.shift()?.onerror?.(); },
  };
}

describe("speakableText", () => {
  test("turns a Markdown reply into what a person would say", () => {
    const reply = [
      "## Resposta",
      "",
      "Corrigi o **teste** em `src/push.ts` e abri o [PR](https://github.com/x/y/pull/3).",
      "",
      "- Rodei `bun test`",
      "1. Build ok",
      "",
      "```ts",
      "const secret = 1;",
      "```",
      "Veja https://example.com/a?b=c",
    ].join("\n");
    expect(speakableText(reply)).toBe("Resposta. Corrigi o teste em src/push.ts e abri o PR. Rodei bun test. Build ok. (trecho de código). Veja link.");
  });

  test("keeps identifiers, globs and math as written", () => {
    expect(speakableText("Use max_tokens e top_p juntos")).toBe("Use max_tokens e top_p juntos.");
    expect(speakableText("Edite `__init__.py` e `src/**/*.ts`")).toBe("Edite __init__.py e src/**/*.ts.");
    expect(speakableText("Calcule 2*3*4")).toBe("Calcule 2*3*4.");
  });

  test("strips nested emphasis, tables, rules, tilde fences, HTML and links in parentheses", () => {
    expect(speakableText("**negrito _itálico_ negrito** e ***forte***")).toBe("negrito itálico negrito e forte.");
    expect(speakableText("| a | b |\n|---|:---:|\n| 1 | 2 |")).toBe("a, b. 1, 2.");
    expect(speakableText("antes\n\n---\n\ndepois")).toBe("antes. depois.");
    expect(speakableText("~~~\ncódigo\n~~~\n<details>fim</details>")).toBe("(trecho de código). fim.");
    expect(speakableText("(veja https://x.example/a)")).toBe("(veja link).");
    expect(speakableText("```\nsem fim")).toBe("(trecho de código).");
  });

  test("stays linear on long runs of blank lines", () => {
    const started = performance.now();
    speakableText("\n".repeat(20_000));
    speakableText(" \n".repeat(20_000));
    speakableText("|".repeat(20_000));
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe("speechChunks", () => {
  test("splits long replies into sentence-sized chunks in order", () => {
    const text = speakableText(Array.from({ length: 12 }, (_, index) => `Frase número ${index + 1} com algum conteúdo.`).join(" "));
    const chunks = speechChunks(text, 80);
    expect(chunks.every(chunk => chunk.length <= 80)).toBe(true);
    expect(chunks.join(" ")).toBe(text);
    expect(speechChunks("")).toEqual([]);
  });

  test("cuts an overlong sentence at a space and keeps file names and versions whole", () => {
    const chunks = speechChunks(`${"palavra ".repeat(40)}fim.`, 60);
    expect(chunks.every(chunk => chunk.length <= 60 && !chunk.startsWith("lavra"))).toBe(true);
    expect(speechChunks("Abri src/push.ts na versão 2.4.5 agora. Pronto.", 40)).toEqual(["Abri src/push.ts na versão 2.4.5 agora.", "Pronto."]);
    expect(speechChunks("a".repeat(500), 220).map(chunk => chunk.length)).toEqual([220, 220, 60]);
  });
});

describe("pickVoice", () => {
  test("prefers a Brazilian Portuguese voice on the device", () => {
    const voices = [{ lang: "en-US", name: "en" }, { lang: "pt-PT", name: "pt" }, { lang: "pt_BR", name: "br-net", localService: false }, { lang: "pt-BR", name: "br", localService: true }];
    expect(pickVoice(voices)?.name).toBe("br");
    expect(pickVoice(voices.slice(0, 3))?.name).toBe("pt");
    expect(pickVoice([voices[0]!, voices[2]!])?.name).toBe("br-net");
    expect(pickVoice([{ lang: "en-US" }])).toBeUndefined();
  });
});

describe("readAloud", () => {
  test("reads one reply at a time and stops the previous one first", () => {
    const synth = fakeSynth([{ lang: "pt-BR", localService: true }]);
    const done: string[] = [];
    readAloud("Primeira resposta.", () => done.push("a"), synth);
    expect(synth.queue.map(item => item.lang)).toEqual(["pt-BR"]);
    readAloud("Segunda resposta.", () => done.push("b"), synth);
    expect(done).toEqual(["a"]);
    expect(synth.queue.map(item => item.text)).toEqual(["Segunda resposta."]);
    synth.finishAll();
    expect(done).toEqual(["a", "b"]);
  });

  test("an error in one chunk ends the whole reading instead of leaving chunks playing", () => {
    const synth = fakeSynth();
    let done = 0;
    readAloud("Uma frase razoavelmente longa para encher o pedaço. ".repeat(10), () => done++, synth);
    expect(synth.queue.length).toBeGreaterThan(1);
    synth.failFirst();
    expect(done).toBe(1);
    expect(synth.queue).toEqual([]);
  });

  test("stopReading (used by dictation) stops it and reports once; nothing to say starts nothing", () => {
    const synth = fakeSynth();
    let done = 0;
    const stop = readAloud("Olá.", () => done++, synth);
    stopReading();
    stop?.();
    expect(done).toBe(1);
    expect(readAloud("   ", () => done++, synth)).toBeUndefined();
    expect(readAloud("Olá.", () => {}, undefined)).toBeUndefined();
  });
});
