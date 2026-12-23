import { memo, useEffect, useRef, useState } from "react";
import { pollWhileVisible } from "../../app/poll";
import { Icon } from "../../app/Icon";
import { relativeTime } from "../../app/format";
import { ChatMarkdown } from "./ChatMarkdown";
import { CollapsibleUserMessage } from "./CollapsibleUserMessage";
import { WorkLog } from "./WorkLog";
import { isTodoTool, workEntryFromPart } from "./workEntries";
import { partImages, type PartImage } from "./images";
import { messageText, turnKeyFor } from "./chatView";
import { readAloud } from "./speech";
import type { Message, Part } from "./types";
import type { TurnRecord } from "./useSessionTurns";

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      setFailed(true);
    }
  }
  return (
    <button type="button" className={`icon-button${copied ? " tone-live" : ""}`} title={failed ? "Não foi possível copiar" : "Copiar mensagem"} aria-label="Copiar mensagem" onClick={() => void copy()}>
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}

const canRead = typeof window !== "undefined" && "speechSynthesis" in window;

/** Reads the reply with the device's own voice, so it can be followed without looking at the screen. */
function ReadAloudButton({ value }: { value: string }) {
  const [reading, setReading] = useState(false);
  const stop = useRef<() => void>(undefined);
  // Leaving the conversation stops this reply's voice, never another reply's.
  useEffect(() => () => stop.current?.(), []);
  if (!canRead) return null;
  function toggle() {
    if (stop.current) { stop.current(); return; }
    const started = readAloud(value, () => { stop.current = undefined; setReading(false); });
    if (!started) return;
    stop.current = started;
    setReading(true);
  }
  const label = reading ? "Parar leitura" : "Ouvir resposta";
  return (
    <button type="button" className={`icon-button${reading ? " tone-live" : ""}`} title={label} aria-label={label} data-reading={reading || undefined} onClick={toggle}>
      <Icon name={reading ? "stop" : "volume"} />
    </button>
  );
}

function MessageImages({ images }: { images: PartImage[] }) {
  const [zoomed, setZoomed] = useState<string>();
  if (!images.length) return null;
  return (
    <div className="message-images">
      {images.map(image => (
        <button key={image.src.slice(-48)} type="button" className={`message-image${zoomed === image.src ? " is-zoomed" : ""}`} aria-label={zoomed === image.src ? "Reduzir imagem" : `Ampliar ${image.alt}`} onClick={() => setZoomed(zoomed === image.src ? undefined : image.src)}>
          <img src={image.src} alt={image.alt} loading="lazy" />
        </button>
      ))}
    </div>
  );
}

function ReasoningPart({ text }: { text: string }) {
  return (
    <details className="message-tool">
      <summary><Icon name="sparkles" /><span>Raciocínio</span><span className="tool-status">interno</span></summary>
      <pre>{text}</pre>
    </details>
  );
}

function isRenderable(part: Part): boolean {
  return part.type === "tool" || ((part.type === "file" || part.type === "image") && partImages(part).length > 0) || ((part.type === "text" || part.type === "reasoning") && typeof part.text === "string" && part.text.trim() !== "");
}

/** Two-step: undoing turns restores files, so the first click only asks. */
function RewindButton({ onRewind }: { onRewind: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "confirm" | "busy">("idle");
  if (state === "idle") {
    return (
      <button
        type="button"
        className="rewind-button"
        title="Desfazer este turno e os seguintes, voltando os arquivos a como estavam antes dele"
        onClick={() => setState("confirm")}
      >
        <Icon name="undo" /><span>Voltar até aqui</span>
      </button>
    );
  }
  return (
    <fieldset className="rewind-confirm" aria-label="Confirmar volta">
      <span>Desfaz este turno e os seguintes, inclusive os arquivos.</span>
      <button
        type="button"
        className="button danger small"
        disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          try {
            await onRewind();
          } finally {
            setState("idle");
          }
        }}
      >
        {state === "busy" ? "Voltando…" : "Voltar"}
      </button>
      <button type="button" className="button ghost small" disabled={state === "busy"} onClick={() => setState("idle")}>Cancelar</button>
    </fieldset>
  );
}

/**
 * Details elements are keyed by message id + part index, so React keeps their DOM
 * (and therefore their open/closed state) across polling re-renders.
 */
const MessageView = memo(function MessageView({
  message, index, minute, turn, working, onRewind, turnKey,
}: {
  message: Message;
  index: number;
  minute: number;
  turn?: TurnRecord;
  working: boolean;
  onRewind?: (turnId: string) => Promise<void>;
  turnKey?: string;
}) {
  const role = message.info?.role === "user" ? "user" : "assistant";
  const messageKey = message.info?.id ?? `message-${index}`;
  const parts = message.parts ?? [];
  if (!parts.some(isRenderable)) return null;
  const created = message.info?.time?.created;
  const text = messageText(message);
  return (
    <article className={`message ${role}`} data-turn-key={role === "user" ? turnKey : undefined}>
      {text && <div className="message-actions">{role === "assistant" && <ReadAloudButton value={text} />}<CopyButton value={text} /></div>}
      <div className="message-head">
        <span className="message-avatar"><Icon name={role === "user" ? "message-square" : "sparkles"} /></span>
        <span>{role === "user" ? "Você" : "OpenCode"}</span>
        {typeof created === "number" && <span className="message-time">{relativeTime(new Date(created).toISOString())}</span>}
      </div>
      {(() => {
        const elements: React.ReactNode[] = [];
        for (let partIndex = 0; partIndex < parts.length; partIndex++) {
          const part = parts[partIndex]!;
          const key = `${messageKey}:${partIndex}`;
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            elements.push(role === "user"
              ? <CollapsibleUserMessage key={key} text={part.text} />
              : <div key={key} className="message-text"><ChatMarkdown text={part.text} /></div>);
            continue;
          }
          if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
            elements.push(<ReasoningPart key={key} text={part.text} />);
            continue;
          }
          if (part.type === "tool") {
            if (isTodoTool(part)) continue;
            const entries = [workEntryFromPart(part)];
            while (parts[partIndex + 1]?.type === "tool" && !isTodoTool(parts[partIndex + 1]!)) {
              partIndex++;
              entries.push(workEntryFromPart(parts[partIndex]!));
            }
            const live = working && entries.some(entry => entry.running && !entry.failed);
            elements.push(<WorkLog key={key} entries={entries} live={live} />);
            continue;
          }
          if (part.type === "file" || part.type === "image") {
            elements.push(<MessageImages key={key} images={partImages(part)} />);
          }
        }
        return elements;
      })()}
      {role === "user" && turn && !working && onRewind && (
        <RewindButton onRewind={() => onRewind(turn.id)} />
      )}
    </article>
  );
});

export function Timeline({
  rows,
  turns = [],
  working = false,
  onRewind,
}: {
  rows: Message[];
  turns?: readonly TurnRecord[];
  working?: boolean;
  onRewind?: (turnId: string) => Promise<void>;
}) {
  // Memoized rows still refresh their "há N minutos" label once a minute.
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => pollWhileVisible(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000), []);
  const activeTurns = turns.filter(turn => turn.checkpoint && !turn.rewound_at);
  const firstTurn = activeTurns[0]?.id;
  const turnsByMessage = new Map(
    activeTurns
      .filter(turn => turn.message_id && turn.id !== firstTurn)
      .map(turn => [turn.message_id!, turn] as const),
  );
  return (
    <>
      {rows.map((message, index) => {
        const turn = message.info?.role === "user" && message.info?.id ? turnsByMessage.get(message.info.id) : undefined;
        return (
          <MessageView
            key={message.info?.id ?? `message-${index}`}
            message={message}
            index={index}
            minute={minute}
            turn={turn}
            working={working}
            onRewind={onRewind}
            turnKey={message.info?.role === "user" ? turnKeyFor(message, index) : undefined}
          />
        );
      })}
      {!rows.length && (
        <div className="chat-empty">
          <span className="empty-icon"><Icon name="sparkles" /></span>
          <h3>Comece uma conversa</h3>
          <p>Envie uma mensagem, um /comando ou mencione um arquivo com @.</p>
        </div>
      )}
    </>
  );
}
