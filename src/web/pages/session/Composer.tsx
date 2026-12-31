import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { Icon } from "../../app/Icon";
import { api, errorMessage, postJson } from "../../app/api";
import { peekTask, stashTask } from "../../app/pending-task";
import { ModelChip } from "./ModelChip";
import { PermissionChip } from "./PermissionChip";
import type { PermissionMode } from "../../app/permission-modes";
import { suggestSkills } from "./skill-suggestions";
import { useVoiceInput } from "./useVoiceInput";
import { caretAtEdge, loadDraft, promptHistory, recordPrompt, saveDraft, stepHistory } from "./composerHistory";
import { appendQuote } from "./quoteState";
import { enqueue, removeAt, updateMessage, useMessageQueue, type QueuedMessage } from "./messageQueueState";
import { MessageQueue } from "./MessageQueue";
import { PromptStashControls, PromptStashDrawer } from "./PromptStash";
import { usePromptStash, type StashedPrompt } from "./promptStashStore";
import { ImageStrip, useImageAttachments } from "./useImageAttachments";
import { usePasteToFocus } from "./pasteToFocus";
import type { Completion, SessionSuggestions } from "./types";

const MAX_LENGTH = 3000;
const touchKeyboard = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
const KIND_LABEL: Record<Completion["kind"], string> = { command: "comando", agent: "agente", skill: "skill", file: "arquivo" };
const newId = () => typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `queue-${Date.now()}`;

type Range = { start: number; end: number };

function promptMentions(text: string, suggestions: SessionSuggestions, fileMatches: string[]) {
  const agents: { name: string; mention: { start: number; end: number; text: string } }[] = [];
  const skills: { id: string; name: string; mention: { start: number; end: number; text: string } }[] = [];
  const files: { path: string; mention: { start: number; end: number; text: string } }[] = [];
  for (const match of text.matchAll(/(^|\s)@([^\s@]{1,1024})/g)) {
    const mentionText = `@${match[2]}`;
    const start = (match.index ?? 0) + match[1]!.length;
    const mention = { start, end: start + mentionText.length, text: mentionText };
    const agent = suggestions.agents.find(item => item.name === match[2]);
    const skill = suggestions.skills.find(item => item.name === match[2]);
    const file = fileMatches.find(path => path === match[2]);
    if (agent) agents.push({ name: agent.name, mention });
    if (skill) skills.push({ id: skill.id, name: skill.name, mention });
    if (file) files.push({ path: file, mention });
  }
  return { agents, skills, files };
}

type Props = {
  sessionId: string;
  hidden: boolean;
  suggestions: SessionSuggestions;
  onError: (message: string) => void;
  onSent: () => Promise<void>;
  model: string;
  onPickModel: (model: string) => void;
  permissionMode?: PermissionMode;
  autoPermissionModel?: string;
  permissionSaving?: boolean;
  permissionLoaded?: boolean;
  onPickPermissionMode?: (mode: PermissionMode) => void | Promise<void>;
  /** The executor is still starting: the prompt is queued and sent once it runs. */
  queueing: boolean;
  onQueued: (text: string) => void;
  /** The agent is working on a turn: new messages wait in the queue. */
  working: boolean;
  canAttach: boolean;
  onInterrupt: () => Promise<void>;
};

export type ComposerHandle = {
  insertQuote: (quote: string) => void;
  focus: () => void;
};

export const Composer = forwardRef<ComposerHandle, Props>(function Composer({
  sessionId, hidden, suggestions, onError, onSent, model, onPickModel, permissionMode, autoPermissionModel, permissionSaving, permissionLoaded = true, onPickPermissionMode = () => undefined, queueing, onQueued, working, canAttach, onInterrupt,
}, ref) {
  const [draft, setDraftState] = useState(() => loadDraft(sessionId));
  const [history, setHistory] = useState<string[]>(() => promptHistory.load());
  const [recall, setRecall] = useState<{ index: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<Completion[]>([]);
  const [selected, setSelected] = useState(0);
  const [stashOpen, setStashOpen] = useState(false);
  const [editingQueue, setEditingQueue] = useState<{ id: string; previousDraft: string } | null>(null);
  const [refusedId, setRefusedId] = useState<string | null>(null);
  const [, setQueueTick] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const range = useRef<Range | undefined>(undefined);
  const fileMatches = useRef<string[]>([]);
  // Escape closes the list until the text changes again (the key-up would otherwise reopen it).
  const dismissed = useRef(false);
  const fileTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fileVersion = useRef(0);
  const pendingCaret = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const sendingQueued = useRef(false);
  const callbacks = useRef({ onSent, onError });
  callbacks.current = { onSent, onError };
  const setDraft = useCallback((next: string) => {
    saveDraft(sessionId, next);
    setDraftState(next);
  }, [sessionId]);
  const composedText = recall ? (history[recall.index] ?? "") : draft;
  const skillSuggestions = useMemo(() => (items.length ? [] : suggestSkills(composedText, suggestions.skills)), [items.length, composedText, suggestions.skills]);
  const { listening, voiceStatus, toggleVoice, stopVoice, supported: voiceSupported } = useVoiceInput(text => {
    const next = `${composedText}${composedText && !/\s$/.test(composedText) ? " " : ""}${text}`.slice(0, MAX_LENGTH);
    setRecall(null);
    setDraft(next);
  });
  const suggestionsRef = useRef(suggestions);
  suggestionsRef.current = suggestions;
  const busyRef = useRef(false);
  const promptStash = usePromptStash();
  const images = useImageAttachments(sessionId, canAttach && !hidden);
  const { queue, update: updateQueue } = useMessageQueue(sessionId);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (editingQueue && !queue.some(item => item.id === editingQueue.id)) setEditingQueue(null);
  }, [editingQueue, queue]);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, Math.round(window.innerHeight * 0.36))}px`;
    if (pendingCaret.current !== undefined) {
      field.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = undefined;
    }
  }, [composedText]);

  useEffect(() => () => {
    clearTimeout(fileTimer.current);
    fileVersion.current++;
    stopVoice();
  }, [stopVoice]);

  const updateCompletions = useCallback((searchFiles: boolean) => {
    const field = textarea.current;
    if (!field) return;
    const cursor = field.selectionStart;
    const before = field.value.slice(0, cursor);
    const match = /(?:^|\s)([/@])([^\s]*)$/.exec(before);
    if (!match) {
      range.current = undefined;
      setItems([]);
      return;
    }
    const marker = match[1]!;
    const query = match[2]!.toLowerCase();
    const start = cursor - match[0].length + match[0].indexOf(marker);
    const current = suggestionsRef.current;
    let next: Completion[];
    if (marker === "/") {
      if (before.slice(0, start).trim()) {
        next = [];
        range.current = undefined;
      } else {
        next = current.commands.filter(item => item.name.toLowerCase().startsWith(query)).slice(0, 12).map(item => ({ ...item, kind: "command" as const }));
        range.current = { start, end: cursor };
      }
    } else {
      next = [
        ...current.agents.map(item => ({ ...item, kind: "agent" as const })),
        ...current.skills.map(item => ({ ...item, kind: "skill" as const })),
        ...fileMatches.current.map(path => ({ name: path, kind: "file" as const, description: "Arquivo do workspace" })),
      ].filter(item => item.name.toLowerCase().includes(query)).slice(0, 12);
      range.current = { start, end: cursor };
      if (searchFiles && query.length >= 1) {
        clearTimeout(fileTimer.current);
        const version = ++fileVersion.current;
        fileTimer.current = setTimeout(async () => {
          try {
            const result = await api<{ files: string[] }>(`/api/sessions/${sessionId}/files?q=${encodeURIComponent(query)}`);
            const area = textarea.current;
            if (!area || version !== fileVersion.current || area.value.slice(start, cursor) !== `@${query}`) return;
            fileMatches.current = result.files;
            updateCompletions(false);
          } catch { /* Agents and skills remain available if file search fails. */ }
        }, 180);
      }
    }
    setSelected(0);
    setItems(next);
  }, [sessionId]);

  useEffect(() => { if (items.length) document.getElementById(`completion-${selected}`)?.scrollIntoView({ block: "nearest" }); }, [items.length, selected]);

  function choose(index: number) {
    const item = items[index];
    const target = range.current;
    const field = textarea.current;
    if (!item || !target || !field) return;
    const replacement = item.kind === "command" ? `/${item.name} ` : `@${item.name} `;
    const next = `${field.value.slice(0, target.start)}${replacement}${field.value.slice(target.end)}`;
    pendingCaret.current = target.start + replacement.length;
    range.current = undefined;
    setItems([]);
    setRecall(null);
    setDraft(next);
    field.focus();
  }

  function onChange(event: ChangeEvent<HTMLTextAreaElement>) {
    dismissed.current = false;
    setRecall(null);
    setDraft(event.target.value);
    // selectionStart is already up to date inside the change event.
    updateCompletions(true);
  }

  function resetCompletions() {
    range.current = undefined;
    setItems([]);
  }

  function recordHistory(text: string) {
    const clean = text.trim();
    if (!clean) return;
    setHistory(previous => {
      const next = recordPrompt(previous, clean);
      promptHistory.save(next);
      return next;
    });
  }

  const sendText = useCallback(async (text: string) => {
    const command = /^\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,79})(?:\s+([\s\S]*))?$/.exec(text);
    const payload = command
      ? { command: command[1], arguments: command[2] ?? "" }
      : { text, ...promptMentions(text, suggestionsRef.current, fileMatches.current) };
    await postJson(`/api/sessions/${sessionId}/${command ? "command" : "prompt"}`, payload);
  }, [sessionId]);

  useEffect(() => { setRefusedId(null); }, [working, queue.length]);

  // Queued messages go out one at a time as soon as the agent is idle, skipping the card being edited.
  useEffect(() => {
    if (hidden || queueing || working || busy || sendingQueued.current || !queue.length) return;
    const next = queue.find(item => item.id !== editingQueue?.id);
    if (!next || next.id === refusedId) return;
    sendingQueued.current = true;
    void (async () => {
      try {
        await sendText(next.text);
        if (mounted.current) {
          updateQueue(current => removeAt(current, next.id));
          await callbacks.current.onSent();
        }
      } catch (failure) {
        if (mounted.current) {
          setRefusedId(next.id);
          callbacks.current.onError(errorMessage(failure, "Não foi possível enviar a mensagem da fila."));
        }
      } finally {
        sendingQueued.current = false;
        if (mounted.current) setQueueTick(tick => tick + 1);
      }
    })();
  }, [hidden, queueing, working, busy, queue, editingQueue?.id, refusedId, sendText, updateQueue]);

  usePasteToFocus(textarea, text => {
    const next = `${composedText}${text}`.slice(0, MAX_LENGTH);
    setRecall(null);
    setDraft(next);
  }, !hidden);

  function stashCurrentDraft() {
    if (!composedText.trim()) return;
    if (!promptStash.stash(composedText, sessionId)) return;
    setRecall(null);
    if (!recall) setDraft("");
    resetCompletions();
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function restoreStashed(entry: StashedPrompt) {
    const restored = promptStash.restore(entry.id, composedText, sessionId);
    if (restored === null) return;
    setRecall(null);
    setDraft(restored.slice(0, MAX_LENGTH));
    setStashOpen(false);
    resetCompletions();
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function editQueued(message: QueuedMessage) {
    setEditingQueue(current => ({ id: message.id, previousDraft: current ? current.previousDraft : draft }));
    setRecall(null);
    setDraft(message.text);
    resetCompletions();
    requestAnimationFrame(() => textarea.current?.focus());
  }

  function cancelQueueEdit() {
    if (!editingQueue) return;
    setDraft(editingQueue.previousDraft);
    setEditingQueue(null);
    setRecall(null);
    requestAnimationFrame(() => textarea.current?.focus());
  }

  useImperativeHandle(ref, () => ({
    insertQuote(quote: string) {
      const next = appendQuote(composedText, quote).slice(0, MAX_LENGTH);
      setRecall(null);
      setDraft(next);
      resetCompletions();
      requestAnimationFrame(() => textarea.current?.focus());
    },
    focus() { textarea.current?.focus(); },
  }));

  function recallPrompt(direction: "older" | "newer", field: HTMLTextAreaElement) {
    if (!caretAtEdge(field.value, field.selectionStart, field.selectionEnd, direction)) return false;
    const step = stepHistory(history, recall?.index ?? -1, direction, draft);
    if (!step) return false;
    setRecall(step.position === -1 ? null : { index: step.position });
    resetCompletions();
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (items.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setSelected((selected + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dismissed.current = true;
        setItems([]);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && items[selected]) {
        event.preventDefault();
        choose(selected);
        return;
      }
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (composedText.trim()) stashCurrentDraft();
      else setStashOpen(open => !open);
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "ArrowUp") {
      if (!editingQueue && queue.length) {
        event.preventDefault();
        editQueued(queue[queue.length - 1]!);
        return;
      }
    }
    if (event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey) && working && !editingQueue && queue.length) {
      event.preventDefault();
      void onInterrupt();
      return;
    }
    if (event.key === "Escape" && editingQueue) {
      event.preventDefault();
      cancelQueueEdit();
      return;
    }
    if (event.key === "Escape" && recall) {
      event.preventDefault();
      setRecall(null);
      return;
    }
    if (!event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      if (recallPrompt(event.key === "ArrowUp" ? "older" : "newer", event.currentTarget)) {
        event.preventDefault();
        return;
      }
    }
    // On a touch keyboard there is no Shift+Enter: Enter writes a new line and the Send button submits.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !touchKeyboard()) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (images.busy) { onError("Aguarde o envio da imagem terminar."); return; }
    if (editingQueue) {
      const clean = composedText.trim();
      if (!clean) { onError("Escreva uma mensagem para salvar a edição na fila."); return; }
      const full = images.withReferences(clean);
      if (full.length > MAX_LENGTH) { onError("A mensagem com as imagens passa de 3000 caracteres."); return; }
      updateQueue(current => updateMessage(current, editingQueue.id, full));
      recordHistory(clean);
      images.clear();
      setDraft(editingQueue.previousDraft);
      setEditingQueue(null);
      setRecall(null);
      resetCompletions();
      return;
    }
    const text = composedText.trim();
    if (!text || busyRef.current) return;
    if (queueing) {
      busyRef.current = true;
      setBusy(true);
      stopVoice();
      onError("");
      try {
        // Several messages written while starting are joined, never silently replaced.
        const full = images.withReferences(text);
        const previous = peekTask(sessionId)?.prompt;
        const joined = previous ? `${previous}\n\n${full}` : full;
        if (joined.length > MAX_LENGTH) onError("A fila aceita até 3000 caracteres; aguarde o executor iniciar para enviar mais.");
        else {
          try {
            stashTask(sessionId, { prompt: joined, model });
            recordHistory(text);
            images.clear();
            setRecall(null);
            if (!recall) setDraft("");
            resetCompletions();
            onQueued(joined);
          } catch { onError("Não foi possível guardar a mensagem na fila neste navegador."); }
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      return;
    }
    if (working) {
      const full = images.withReferences(text);
      if (full.length > MAX_LENGTH) { onError("A mensagem com as imagens passa de 3000 caracteres."); return; }
      onError("");
      updateQueue(current => enqueue(current, full, newId()));
      recordHistory(text);
      images.clear();
      setRecall(null);
      if (!recall) setDraft("");
      resetCompletions();
      return;
    }
    const full = images.withReferences(text);
    if (full.length > MAX_LENGTH) { onError("A mensagem com as imagens passa de 3000 caracteres."); return; }
    busyRef.current = true;
    setBusy(true);
    stopVoice();
    onError("");
    try {
      await sendText(full);
      images.clear();
      recordHistory(text);
      setRecall(null);
      if (!recall) setDraft("");
      resetCompletions();
      await onSent();
    } catch (failure) {
      // The draft and attachments stay in place so the user can retry.
      onError(errorMessage(failure, "Não foi possível enviar a mensagem."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const refreshOnCursor = (_event: SyntheticEvent) => { if (!dismissed.current) updateCompletions(true); };

  function mentionSkill(name: string) {
    const separator = composedText && !/\s$/.test(composedText) ? " " : "";
    const next = `${composedText}${separator}@${name} `.slice(0, MAX_LENGTH);
    setRecall(null);
    setDraft(next);
    pendingCaret.current = next.length;
    textarea.current?.focus();
  }

  return (
    <form id="composer" className="composer" hidden={hidden} onSubmit={event => void submit(event)}>
      <div className="composer-stack">
        <MessageQueue
          queue={queue}
          working={working}
          editingId={editingQueue?.id ?? null}
          onCancelEdit={cancelQueueEdit}
          onChange={updateQueue}
          onEdit={editQueued}
          onSendNow={() => void onInterrupt()}
        />
        {stashOpen && (
          <PromptStashDrawer
            entries={promptStash.entries}
            onRestore={restoreStashed}
            onDelete={entry => promptStash.remove(entry.id)}
            onClose={() => setStashOpen(false)}
          />
        )}
        <div className="composer-box">
          {editingQueue && (
            <div className="composer-editing-bar" role="status">
              <span>Editando mensagem da fila · Enter salva</span>
              <button type="button" className="button ghost small" onClick={cancelQueueEdit}>Cancelar</button>
            </div>
          )}
          <ImageStrip attachments={images} />
          <label className="sr-only" htmlFor="prompt">Mensagem para o agente</label>
          <textarea
            id="prompt"
            name="prompt"
            ref={textarea}
            rows={1}
            maxLength={MAX_LENGTH}
            placeholder={editingQueue ? "Edite a mensagem da fila…" : working ? (touchKeyboard() ? "Escreva para enfileirar…" : "O agente está trabalhando… Enter enfileira a mensagem") : touchKeyboard() ? "Pergunte ao agente…" : "Pergunte, use /comando ou @menção…"}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={items.length > 0}
            aria-controls="completions"
            aria-activedescendant={items.length ? `completion-${selected}` : undefined}
            required
            value={composedText}
            onChange={onChange}
            onKeyDown={onKeyDown}
            onPaste={event => {
              const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
              if (!files.length || !images.enabled) return;
              event.preventDefault();
              void images.add(files);
            }}
            onDragOver={event => { if (images.enabled && Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault(); }}
            onDrop={event => {
              if (!images.enabled || !event.dataTransfer?.files.length) return;
              event.preventDefault();
              void images.add(Array.from(event.dataTransfer.files));
            }}
            onClick={refreshOnCursor}
            onKeyUp={event => { if (items.length && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) return; refreshOnCursor(event); }}
          />
          <div id="completions" className="completions" role="listbox" aria-label="Comandos, agentes e skills" hidden={items.length === 0}>
            {items.map((item, index) => (
              <button
                key={`${item.kind}:${item.name}`}
                id={`completion-${index}`}
                type="button"
                tabIndex={-1}
                className="completion-option"
                role="option"
                aria-selected={index === selected}
                onMouseDown={event => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <span className="completion-name">{item.kind === "command" ? `/${item.name}` : `@${item.name}`}</span>
                <span className="completion-kind">{KIND_LABEL[item.kind]}</span>
                {item.description && <span className="completion-description">{item.description}</span>}
              </button>
            ))}
          </div>
          {skillSuggestions.length > 0 && (
          <div id="skill-suggestions" className="composer-suggestions" aria-label="Skills sugeridas">
            <span className="composer-suggestions-label">Sugestões:</span>
            {skillSuggestions.map(skill => (
              <button key={skill.name} type="button" className="composer-suggestion" title={skill.reasonText} onClick={() => mentionSkill(skill.name)}>
                <strong>{`@${skill.name}`}</strong>
                <small>{skill.reasonText}</small>
              </button>
            ))}
          </div>
        )}
        <div className="composer-toolbar">
            <div className="composer-chips">
              <ModelChip value={model} onSelect={onPickModel} />
              {permissionLoaded && (
                <PermissionChip
                  value={permissionMode ?? "default"}
                  autoModel={autoPermissionModel}
                  saving={permissionSaving}
                  onSelect={onPickPermissionMode ?? (() => undefined)}
                />
              )}
            </div>
            <div className="composer-hints">Enter envia · Shift+Enter quebra linha · ↑/↓ histórico · Alt+S stash</div>
            <div className="composer-buttons">
              {images.enabled && (
                <>
                  <input
                    ref={fileInput}
                    id="image-input"
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    multiple
                    hidden
                    onChange={event => {
                      void images.add(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                  <button id="attach-image" type="button" className="icon-button" aria-label="Anexar imagem" title="Anexar imagem (ou cole / arraste na caixa de texto)" onClick={() => fileInput.current?.click()}>
                    <Icon name="plus" />
                  </button>
                </>
              )}
              <PromptStashControls
                count={promptStash.entries.length}
                open={stashOpen}
                canStash={Boolean(composedText.trim())}
                onStash={stashCurrentDraft}
                onToggle={() => setStashOpen(open => !open)}
              />
              <button id="voice" type="button" className="button ghost small" hidden={!voiceSupported} aria-pressed={listening} aria-label={listening ? "Parar ditado" : "Ditado"} onClick={toggleVoice}>
                <Icon name={listening ? "stop" : "mic"} />
                <span className="button-label">{listening ? "Parar ditado" : "Ditado"}</span>
              </button>
              <button id="send" type="submit" className="button primary" aria-label="Enviar" disabled={busy || images.busy}>
                <Icon name="send" /><span className="button-label">Enviar</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      <small id="voice-status" className="voice-status" role="status" aria-live="polite" hidden={!voiceStatus}>{voiceStatus}</small>
    </form>
  );
});
