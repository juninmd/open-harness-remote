export type Choice = { value: string; label?: string; description?: string };
/** `quiet`: the group name is searchable but not printed under every option. */
export type ChoiceGroup = { label?: string; quiet?: boolean; choices: Choice[] };

/** Sentinel option value that opens the free-text escape hatch. */
export const CUSTOM_CHOICE = "\u0000custom";

export type ChoiceView = {
  /** Value the native <select> shows. */
  selectValue: string;
  /** The current value is not in any group. */
  unknown: boolean;
  /** Show the free-text field. */
  custom: boolean;
};

/** Decides what a select shows for `value`: a listed choice, the free-text escape hatch, or a kept-as-is unknown value. */
export function resolveChoice(value: string, groups: ChoiceGroup[], customEnabled: boolean, customOpen: boolean): ChoiceView {
  const unknown = value !== "" && !groups.some(group => group.choices.some(choice => choice.value === value));
  const custom = customEnabled && (customOpen || unknown);
  return { selectValue: custom ? CUSTOM_CHOICE : value, unknown, custom };
}

/** Case-insensitive match of every typed word against the id or label. */
export function filterChoices(choices: Choice[], query: string): Choice[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length ? choices.filter(choice => terms.every(term => `${choice.value} ${choice.label ?? ""}`.toLowerCase().includes(term))) : choices;
}

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Search over what the user sees and what they may remember: label, id and group. Accent- and case-insensitive. */
export function matchesChoice(option: { value: string; label: string; description?: string }, query: string): boolean {
  const haystack = plain(`${option.label} ${option.value} ${option.description ?? ""}`);
  return plain(query).split(/\s+/).filter(Boolean).every(term => haystack.includes(term));
}
