import type { KeyboardEvent } from "react";

export type InspectorTab = "activity" | "library" | "details";

export const INSPECTOR_TABS: { id: InspectorTab; label: string }[] = [
  { id: "activity", label: "Atividade" },
  { id: "library", label: "Biblioteca" },
  { id: "details", label: "Detalhes" },
];

export function InspectorTabs({ tab, onTab }: { tab: InspectorTab; onTab: (tab: InspectorTab) => void }) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = INSPECTOR_TABS.findIndex(item => item.id === tab);
    const last = INSPECTOR_TABS.length - 1;
    const next = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    const target = INSPECTOR_TABS[next]!.id;
    onTab(target);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${target}"]`)?.focus();
  }

  return (
    <div className="inspector-tabs" role="tablist" aria-label="Seções da visão geral" onKeyDown={onKeyDown}>
      {INSPECTOR_TABS.map(item => (
        <button key={item.id} type="button" role="tab" data-tab={item.id} id={`inspector-tab-${item.id}`}
          aria-selected={tab === item.id} aria-controls={`inspector-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
          onClick={() => onTab(item.id)}>
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}
