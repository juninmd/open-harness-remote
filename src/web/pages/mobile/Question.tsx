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
} from "../session/questionDrafts";
import type { MobileQuestion as PendingMobileQuestion } from "./types";

export function Question({ pending, busy, onDone, onError }: {
  pending: PendingMobileQuestion;
  busy: boolean;
  onDone: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const { session, item } = pending;
  const question: PendingQuestion = item;
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => emptyDrafts(question.questions));
  const [sending, setSending] = useState<"reply" | "reject" | null>(null);
  const answers = answersFromDrafts(question.questions, drafts);
  const locked = busy || sending !== null;
  const update = (index: number, change: Partial<QuestionDraft>) =>
    setDrafts(current => current.map((draft, at) => (at === index ? { ...draft, ...change } : draft)));

  useEffect(() => {
    if (locked) return;
    const listener = (event: KeyboardEvent) => {
      const target = firstUnanswered(question.questions, drafts);
      const entry = question.questions[target];
      const option = entry ? optionForKey(event, entry.options.length) : null;
      if (option === null || !entry) return;
      event.preventDefault();
      const label = entry.options[option]!.label;
      const current = drafts[target]?.picked ?? [];
      update(target, {
        picked: entry.multiple
          ? current.includes(label) ? current.filter(value => value !== label) : [...current, label]
          : [label],
        ...(entry.multiple ? {} : { text: "" }),
      });
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  });

  async function submit(reply: QuestionAnswers | "reject") {
    setSending(reply === "reject" ? "reject" : "reply");
    try {
      if (reply === "reject") {
        await postJson(`/api/sessions/${session.id}/questions/${encodeURIComponent(question.id)}/reject`, { skip: true });
      } else {
        await postJson(`/api/sessions/${session.id}/questions/${encodeURIComponent(question.id)}/reply`, { answers: reply });
      }
      await onDone();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) {
        await onDone().catch(() => {});
        return;
      }
      onError(errorMessage(failure, "Não foi possível responder à pergunta."));
    } finally {
      setSending(null);
    }
  }

  return (
    <article className="approval-card question-card mobile-approval">
      <strong>
        <Icon name="message-square" />
        <span>{`${session.title} · pergunta do agente`}</span>
      </strong>
      {question.questions.map((entry, index) => (
        <fieldset key={`${index}:${entry.question}`} className="question-item" disabled={locked}>
          <legend>{entry.header ? `${entry.header}: ` : ""}{entry.question}</legend>
          {entry.options.map(option => {
            const checked = drafts[index]?.picked.includes(option.label) ?? false;
            const toggle = () => update(index, {
              picked: entry.multiple
                ? checked ? drafts[index]!.picked.filter(label => label !== option.label) : [...(drafts[index]?.picked ?? []), option.label]
                : [option.label],
              ...(entry.multiple ? {} : { text: "" }),
            });
            return (
              <label key={`${index}:${option.label}`} className="question-option">
                <input type={entry.multiple ? "checkbox" : "radio"} name={`${question.id}-${index}`} checked={checked} onChange={toggle} />
                <span>
                  {option.label}
                  {option.description && <small>{option.description}</small>}
                </span>
              </label>
            );
          })}
          {entry.custom !== false && (
            <input
              type="text"
              className="question-text"
              aria-label={`Outra resposta: ${entry.question}`}
              placeholder="Outra resposta"
              maxLength={2000}
              value={drafts[index]?.text ?? ""}
              onChange={event => update(index, {
                text: event.target.value,
                ...(entry.multiple ? {} : { picked: [] }),
              })}
            />
          )}
        </fieldset>
      ))}
      <div className="approval-actions mobile-approval-actions">
        <button type="button" className="button primary" disabled={locked || !answers} onClick={() => answers && void submit(answers)}>
          <span className="button-label">Responder</span>
        </button>
        <button type="button" className="button danger" disabled={locked} onClick={() => void submit("reject")}>
          <span className="button-label">Recusar</span>
        </button>
      </div>
    </article>
  );
}
