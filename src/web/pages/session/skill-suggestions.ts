import { plural } from "../../app/format";
import { rankEntries, tokenize, type SkillEffectiveness } from "../../../shared/skill-match";

export type SkillCandidate = { name: string; description: string; tags?: string[] };

export type SkillSuggestion = {
  name: string;
  description: string;
  score: number;
  reasons: string[];
  reasonText: string;
};

const REASON_LABEL: Record<string, string> = {
  "task-overlap": "combina com o texto",
  "review-signal": "aparece em revisões recentes",
  "historical-success": "bom histórico de sucesso",
};

export function explainSkillReason(reasons: string[]): string {
  return reasons
    .map(reason => {
      const [kind, value] = reason.split(":");
      if (kind === "task-overlap") return `${REASON_LABEL[kind]} (${plural(Number(value), "termo", "termos")})`;
      if (kind === "review-signal") return `${REASON_LABEL[kind]} (${plural(Number(value), "sinal", "sinais")})`;
      if (kind === "historical-success") return `${REASON_LABEL[kind] ?? kind} (${value}%)`;
      return reason;
    })
    .join(" · ");
}

/** Ranks the session's available skills for the prompt text, keeping only matches with an explanation. */
export function suggestSkills(
  text: string,
  skills: SkillCandidate[],
  effectiveness?: SkillEffectiveness[],
  limit = 3,
): SkillSuggestion[] {
  const trimmed = text.trim();
  if (!trimmed || !skills.length) return [];
  const tokens = tokenize(trimmed);
  const alreadyMentioned = new Set([...trimmed.matchAll(/(^|\s)@([^\s@]{1,1024})/g)].map(match => match[2]!.toLowerCase()));
  return rankEntries(skills, tokens, [], effectiveness)
    .filter(entry => !alreadyMentioned.has(entry.entry.name.toLowerCase()))
    .filter(entry => entry.reasons.some(reason => reason.startsWith("task-overlap")))
    .slice(0, limit)
    .map(entry => ({
      name: entry.entry.name,
      description: entry.entry.description,
      score: entry.score,
      reasons: entry.reasons,
      reasonText: explainSkillReason(entry.reasons),
    }));
}
