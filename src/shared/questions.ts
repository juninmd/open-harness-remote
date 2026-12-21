/** Types and validation shared by the manager, the pod proxy and the client. */
export type QuestionOption = { label: string; description: string };

export type AgentQuestion = {
  question: string;
  header: string;
  options: QuestionOption[];
  multiple?: boolean;
  custom?: boolean;
};

export type PendingQuestion = {
  id: string;
  sessionID?: string;
  questions: AgentQuestion[];
};

/** One list of chosen labels (or typed text) per question, in the order asked. */
export type QuestionAnswers = string[][];

export const QUESTION_LIMITS = {
  questions: 10,
  options: 20,
  answer: 2_000,
  choices: 20,
  text: 2_000,
  header: 60,
  label: 200,
} as const;

/**
 * The agent's own words, bounded. Answers are matched to questions by position and
 * label, so an ask that has to be altered is dropped whole.
 */
export function parseAgentQuestions(raw: unknown): AgentQuestion[] {
  if (!Array.isArray(raw) || raw.length > QUESTION_LIMITS.questions) return [];
  const parsed: AgentQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const value = item as Record<string, unknown>;
    const question = typeof value.question === "string" ? value.question.trim() : "";
    if (!question) return [];
    const options: QuestionOption[] = [];
    for (const option of Array.isArray(value.options) ? value.options : []) {
      const entry = option && typeof option === "object" && !Array.isArray(option)
        ? option as Record<string, unknown> : {};
      const label = typeof entry.label === "string" ? entry.label.trim() : "";
      if (!label || label.length > QUESTION_LIMITS.label) return [];
      const description = typeof entry.description === "string" ? entry.description : "";
      options.push({ label, description: description.slice(0, 500) });
      if (options.length > QUESTION_LIMITS.options) return [];
    }
    parsed.push({
      question: question.slice(0, QUESTION_LIMITS.text),
      header: (typeof value.header === "string" ? value.header : "").slice(0, QUESTION_LIMITS.header),
      options,
      ...(value.multiple === true ? { multiple: true } : {}),
      ...(value.custom === false ? { custom: false } : {}),
    });
  }
  return parsed;
}

type FormField = { key: string; question: AgentQuestion; values: Map<string, string> };

/**
 * OpenCode asks through a session form: one string or multiselect field per question. Forms with other field
 * kinds (numbers, external links, conditional fields) have no equivalent here and are left to the TUI.
 */
function formFields(raw: unknown): FormField[] {
  const rows = raw && typeof raw === "object" && "fields" in raw && Array.isArray(raw.fields) ? raw.fields as unknown[] : [];
  const fields: FormField[] = [];
  for (const row of rows) {
    const field = row && typeof row === "object" ? row as Record<string, unknown> : {};
    if (typeof field.key !== "string" || !field.key || (field.type !== "string" && field.type !== "multiselect") || field.when !== undefined || field.hidden === true) return [];
    const options = Array.isArray(field.options) ? field.options as Record<string, unknown>[] : [];
    const [question] = parseAgentQuestions([{
      question: typeof field.description === "string" && field.description.trim() ? field.description : field.title,
      header: field.title,
      options,
      multiple: field.type === "multiselect",
      custom: options.length === 0 || field.custom === true,
    }]);
    if (!question) return [];
    fields.push({ key: field.key, question, values: new Map(options.map(option => [String(option.label).trim(), String(option.value)])) });
  }
  return fields.length > QUESTION_LIMITS.questions ? [] : fields;
}

export const questionsFromForm = (form: unknown): AgentQuestion[] => formFields(form).map(field => field.question);

/** The form answer for `answers`, or the reason they do not fit. */
export function formAnswer(form: unknown, answers: QuestionAnswers): { answer: Record<string, string | string[]> } | { problem: string } {
  const fields = formFields(form);
  const problem = fields.length ? answerProblem(fields.map(field => field.question), answers) : "A pergunta não está mais disponível.";
  if (problem) return { problem };
  return { answer: Object.fromEntries(fields.map(({ key, question, values }, index) => {
    const chosen = answers[index]!.map(label => values.get(label) ?? label);
    return [key, question.multiple ? chosen : chosen[0]!];
  })) };
}

/** Why `answers` do not fit `questions`, or undefined when they do. */
export function answerProblem(questions: readonly AgentQuestion[], answers: unknown): string | undefined {
  if (!Array.isArray(answers) || answers.length !== questions.length) return "É necessário responder cada pergunta uma vez.";
  for (const [index, question] of questions.entries()) {
    const chosen = answers[index];
    if (!Array.isArray(chosen) || chosen.length === 0 || chosen.length > QUESTION_LIMITS.choices) {
      return `A pergunta ${index + 1} precisa de uma resposta.`;
    }
    if (!question.multiple && chosen.length > 1) return `A pergunta ${index + 1} aceita apenas uma resposta.`;
    if (chosen.some(text => typeof text !== "string" || !text.trim() || text.length > QUESTION_LIMITS.answer)) {
      return `A pergunta ${index + 1} tem uma resposta vazia ou longa demais.`;
    }
    if (question.custom === false) {
      const labels = new Set(question.options.map(option => option.label));
      if (chosen.some(text => !labels.has(text))) return `A pergunta ${index + 1} precisa de uma opção oferecida.`;
    }
  }
  return undefined;
}

/** Accepts only the wire shape of an answer list; trimming and matching happen in `answerProblem`. */
export function parseQuestionAnswers(raw: unknown): QuestionAnswers | undefined {
  if (!Array.isArray(raw) || raw.length > QUESTION_LIMITS.questions) return undefined;
  const answers: QuestionAnswers = [];
  for (const list of raw) {
    if (!Array.isArray(list) || list.length > QUESTION_LIMITS.choices) return undefined;
    const picked: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") return undefined;
      const text = item.trim();
      if (!text || text.length > QUESTION_LIMITS.answer) return undefined;
      picked.push(text);
    }
    answers.push(picked);
  }
  return answers;
}
