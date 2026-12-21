import type { AgentQuestion, QuestionAnswers } from "../../../shared/questions";

/** What the person picked or typed for one question. */
export type QuestionDraft = { picked: string[]; text: string };

export const emptyDrafts = (questions: readonly AgentQuestion[]): QuestionDraft[] =>
  questions.map(() => ({ picked: [], text: "" }));

/** The answers to send, or undefined while any question is still unanswered. */
export function answersFromDrafts(
  questions: readonly AgentQuestion[],
  drafts: readonly QuestionDraft[],
): QuestionAnswers | undefined {
  const answers: QuestionAnswers = [];
  for (const [index, question] of questions.entries()) {
    const draft = drafts[index];
    const typed = question.custom === false ? "" : (draft?.text.trim() ?? "");
    const chosen = [...(draft?.picked ?? []), ...(typed ? [typed] : [])];
    const final = question.multiple ? chosen : typed ? [typed] : chosen.slice(0, 1);
    if (!final.length) return undefined;
    answers.push(final);
  }
  return answers;
}

/** The first question still without an answer, where number keys land. */
export function firstUnanswered(questions: readonly AgentQuestion[], drafts: readonly QuestionDraft[]): number {
  const at = questions.findIndex((question, index) => {
    const draft = drafts[index];
    return !draft?.picked.length && !(question.custom !== false && draft?.text.trim());
  });
  return at === -1 ? 0 : at;
}

/** 1-9 picks an option, unless a field, menu or modifier owns the key. */
export function optionForKey(event: KeyboardEvent, count: number): number | null {
  if (event.defaultPrevented || event.repeat || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  if (!/^[1-9]$/.test(event.key)) return null;
  const target = event.target;
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement && (
    target.isContentEditable ||
    target.closest("input:not([type=radio]):not([type=checkbox]),textarea,select,[role=dialog],[role=menu]")
  )) return null;
  const index = Number(event.key) - 1;
  return index < count ? index : null;
}
