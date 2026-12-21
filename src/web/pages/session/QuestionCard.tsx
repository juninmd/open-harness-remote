import { useEffect, useState } from "react";
import type { PendingQuestion, QuestionAnswers } from "../../../shared/questions";
import { Icon } from "../../app/Icon";
import { ApiError, errorMessage, postJson } from "../../app/api";
import {
  answersFromDrafts,
  emptyDrafts,
  firstUnanswered,
  optionForKey,
  type QuestionDraft,
} from "./questionDrafts";

function PendingQuestionCard({ question, sessionId, keys, busy, onDone, onError }: {
  question: PendingQuestion;
  sessionId: string;
  keys: boolean;
  busy: boolean;
  onDone: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(question.questions));
  const [pending, setPending] = useState<"reply" | "reject" | null>(null);
  const answers = answersFromDrafts(question.questions, drafts);
  const headingId = `question-${question.id}`;
  const locked = busy || pending !== null;

  const update = (index: number, change: Partial<QuestionDraft>) =>
    setDrafts(current => current.map((draft, at) => (at === index ? { ...draft, ...change } : draft)));

  useEffect(() => {
    if (!keys || locked) return;
    const listener = (event: KeyboardEvent) => {
      const target = firstUnanswered(question.questions, drafts);
      const item = question.questions[target];
      const option = item ? optionForKey(event, item.options.length) : null;
      if (option === null || !item) return;
      event.preventDefault();
      const label = item.options[option]!.label;
      const current = drafts[target]?.picked ?? [];
      update(target, {
        picked: item.multiple
          ? current.includes(label) ? current.filter(value => value !== label) : [...current, label]
          : [label],
        ...(item.multiple ? {} : { text: "" }),
      });
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  });

  async function submit(reply: QuestionAnswers | "reject") {
    setPending(reply === "reject" ? "reject" : "reply");
    try {
      if (reply === "reject") {
        await postJson(`/api/sessions/${sessionId}/questions/${encodeURIComponent(question.id)}/reject`, { skip: true });
      } else {
        await postJson(`/api/sessions/${sessionId}/questions/${encodeURIComponent(question.id)}/reply`, { answers: reply });
      }
      await onDone();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) {
        await onDone().catch(() => {});
        return;
      }
      onError(errorMessage(failure, "Não foi possível responder à pergunta."));
    } finally {
      setPending(null);
    }
  }

  return (
    <article className="approval-card question-card" aria-labelledby={headingId} aria-busy={pending !== null || undefined}>
      <strong>
        <Icon name="message-square" />
        <span id={headingId}>O agente tem uma pergunta</span>
      </strong>
      <p className="question-subtitle">A resposta destrava o turno.</p>
      {question.questions.map((item, index) => {
        const active = keys && index === firstUnanswered(question.questions, drafts);
        return (
          <fieldset key={`${index}:${item.question}`} className="question-item" disabled={locked}>
            <legend>
              {item.header && <strong>{item.header}</strong>}
              {item.header ? " " : ""}
              {item.question}
            </legend>
            {active && item.options.length > 0 && (
              <small className="question-keys">Teclas 1–{Math.min(item.options.length, 9)} escolhem uma opção</small>
            )}
            {item.options.map(option => {
              const checked = drafts[index]?.picked.includes(option.label) ?? false;
              const toggle = () => update(index, {
                picked: item.multiple
                  ? checked ? drafts[index]!.picked.filter(label => label !== option.label) : [...(drafts[index]?.picked ?? []), option.label]
                  : [option.label],
                ...(item.multiple ? {} : { text: "" }),
              });
              return (
                <label key={`${index}:${option.label}`} className="question-option">
                  <input
                    type={item.multiple ? "checkbox" : "radio"}
                    name={`${question.id}-${index}`}
                    checked={checked}
                    onChange={toggle}
                  />
                  <span>
                    {option.label}
                    {option.description && <small>{option.description}</small>}
                  </span>
                </label>
              );
            })}
            {item.custom !== false && (
              <input
                type="text"
                className="question-text"
                aria-label={`Outra resposta: ${item.question}`}
                placeholder="Outra resposta"
                maxLength={2000}
                value={drafts[index]?.text ?? ""}
                onChange={event => update(index, {
                  text: event.target.value,
                  ...(item.multiple ? {} : { picked: [] }),
                })}
              />
            )}
          </fieldset>
        );
      })}
      <div className="approval-actions">
        <button
          type="button"
          className="button primary small"
          disabled={locked || !answers}
          onClick={() => answers && void submit(answers)}
        >
          <Icon name="check" /><span className="button-label">Responder</span>
        </button>
        <button
          type="button"
          className="button danger small"
          disabled={locked}
          onClick={() => void submit("reject")}
        >
          <span className="button-label">Recusar</span>
        </button>
      </div>
    </article>
  );
}

export function QuestionCards({ questions, sessionId, hidden, refresh, onError }: {
  questions: PendingQuestion[];
  sessionId: string;
  hidden: boolean;
  refresh: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const pending = questions.filter(item => typeof item.id === "string" && item.questions.length > 0);
  return (
    <section id="questions" className="approvals questions" aria-label="Perguntas do agente" aria-live="polite" hidden={hidden || pending.length === 0}>
      {pending.map((question, position) => (
        <PendingQuestionCard
          key={question.id}
          question={question}
          sessionId={sessionId}
          keys={position === 0}
          busy={false}
          onDone={refresh}
          onError={onError}
        />
      ))}
    </section>
  );
}
