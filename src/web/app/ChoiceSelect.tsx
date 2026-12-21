import { useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { Combobox, TextField } from "@juninmd/sonido";
import type { ComboboxOption } from "@juninmd/sonido";
import { CUSTOM_CHOICE, matchesChoice, resolveChoice, type ChoiceGroup } from "./choices";

type Props = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  groups: ChoiceGroup[];
  /** Option that stands for the empty value; omit when the field always has a value. */
  emptyLabel?: string;
  /** When set, the last option opens a free-text field for values the list does not know. */
  customLabel?: string;
  customProps?: InputHTMLAttributes<HTMLInputElement>;
  placeholder?: string;
  hint?: string;
  error?: string;
  hideLabel?: boolean;
  className?: string;
};

/** The one select of the app: a searchable list (type to filter, arrows, Enter) with an optional free-text escape so an unlisted value is never lost. */
export function ChoiceSelect({ id, label, value, onChange, groups, emptyLabel, customLabel, customProps, placeholder, hint, error, hideLabel, className }: Props) {
  const [customOpen, setCustomOpen] = useState(false);
  // The combobox opens on focus with its first option active; Enter only counts once the user typed or moved.
  const engaged = useRef(false);
  const view = resolveChoice(value, groups, Boolean(customLabel), customOpen);
  // A value the list does not know opens the free-text field for good, so clearing it to retype cannot close the field mid-edit.
  if (customLabel && view.unknown && !customOpen) setCustomOpen(true);
  const [options, groupOf] = (() => {
    const list: ComboboxOption[] = [];
    const groupNames = new Map<string, string>();
    if (emptyLabel !== undefined) list.push({ value: "", label: emptyLabel });
    // A group name is only information when there is more than one group to tell apart.
    const named = groups.filter(group => group.choices.length).length > 1;
    for (const group of groups) for (const choice of group.choices) list.push({ value: choice.value, label: choice.label ?? choice.value, description: choice.description ?? (named && !group.quiet ? group.label : undefined) });
    for (const group of groups) for (const choice of group.choices) if (group.label) groupNames.set(choice.value, group.label);
    if (view.unknown && !customLabel) list.push({ value, label: value, description: "valor atual" });
    if (customLabel) list.push({ value: CUSTOM_CHOICE, label: customLabel, description: "digitar manualmente" });
    return [list, groupNames] as const;
  })();
  const guard = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).getAttribute("role") !== "combobox") return;
    if (event.key === "Enter" && !engaged.current) { event.preventDefault(); event.stopPropagation(); return; }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || (event.key.length === 1 && !event.ctrlKey && !event.metaKey) || event.key === "Backspace") engaged.current = true;
  };
  const pick = (next: string | null) => {
    if (next === CUSTOM_CHOICE) { setCustomOpen(true); return; }
    setCustomOpen(false);
    onChange(next ?? "");
  };
  return (
    <div className={`choice-select grid gap-2${className ? ` ${className}` : ""}`} onKeyDownCapture={guard} onInputCapture={() => { engaged.current = true; }} onBlurCapture={() => { engaged.current = false; }}>
      <Combobox id={id} label={label} hideLabel={hideLabel} options={options} value={view.selectValue} onChange={pick} placeholder={placeholder}
        hint={hint} error={view.custom ? undefined : error} filter={(option, query) => option.value === CUSTOM_CHOICE || matchesChoice({ ...option, description: option.description ?? groupOf.get(option.value) }, query)} />
      {view.custom && (
        <TextField {...customProps} id={`${id}-custom`} label={customLabel ?? label} hideLabel autoComplete="off" value={value}
          error={error} onChange={event => onChange(event.target.value)} />
      )}
    </div>
  );
}
