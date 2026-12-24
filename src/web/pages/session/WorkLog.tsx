import { useState } from "react";
import { ToolCallCard } from "@juninmd/sonido";
import { Icon, type IconName } from "../../app/Icon";
import { plural } from "../../app/format";
import { toolCardDefaultOpen, workLogPresentation, type ConversationViewMode } from "./conversationViewMode";
import { formatDurationMs, formatToolInput, summarizeWork, totalDurationMs, type WorkEntry, type WorkKind } from "./workEntries";

const ICONS: Record<WorkKind, IconName> = {
  read: "list",
  edit: "code",
  command: "terminal",
  search: "search",
  web: "globe",
  other: "settings",
  todo: "list-checks",
};

function WorkRow({ entry, mode }: { entry: WorkEntry; mode: ConversationViewMode }) {
  const [override, setOverride] = useState<boolean | null>(null);
  const input = formatToolInput(entry.input) ?? undefined;
  const exit = typeof entry.exitCode === "number" && entry.exitCode !== 0 ? `exit ${entry.exitCode}` : undefined;
  const result = entry.output ?? entry.result;
  const status = entry.failed ? "error" : entry.running ? "running" : "success";
  const open = override ?? toolCardDefaultOpen(mode, Boolean(entry.failed));
  return (
    <li>
      <ToolCallCard
        className="worklog-row"
        name={entry.toolName ?? entry.label}
        summary={entry.detail ?? entry.label}
        status={status}
        icon={<Icon name={ICONS[entry.kind]} />}
        args={input ? { entrada: input } : entry.input}
        result={result ? (exit ? `${result}\n\n${exit}` : result) : undefined}
        error={entry.failed ? entry.result ?? "A ferramenta falhou." : undefined}
        duration={entry.durationMs}
        open={open}
        onOpenChange={setOverride}
      />
    </li>
  );
}

export function WorkLog({ entries, live = false, mode = "normal" }: { entries: WorkEntry[]; live?: boolean; mode?: ConversationViewMode }) {
  const presentation = workLogPresentation(mode, live);
  const [override, setOverride] = useState<boolean | null>(null);
  if (!entries.length) return null;
  const open = override ?? presentation.defaultOpen;
  const failed = entries.some(entry => entry.failed);
  const title = live ? "Trabalhando" : failed ? "Falhou em parte" : "Trabalhou";
  const summary = summarizeWork(entries);
  const duration = formatDurationMs(totalDurationMs(entries));
  const mark = (
    <span className={`worklog-mark${failed ? " failed" : live ? " live" : ""}`} aria-hidden="true">
      <Icon name={failed ? "x" : live ? "activity" : "check"} />
    </span>
  );
  const body = open && (
    <div className="worklog-body">
      <ol className="worklog-list">
        {entries.map((entry, index) => <WorkRow key={index} entry={entry} mode={mode} />)}
      </ol>
    </div>
  );
  if (presentation.compact) {
    return (
      <div className={`worklog is-compact${live ? " is-live" : ""}${failed ? " is-failed" : ""}${open ? " is-open" : ""}`}>
        <button type="button" className="worklog-summary" aria-expanded={open} onClick={() => setOverride(!open)}>
          {mark}
          <span className="worklog-title">{plural(entries.length, "ação", "ações")}</span>
          <span className="worklog-compact-hint">· {open ? "ocultar detalhes" : "ver detalhes"}</span>
          {failed && <span className="sr-only">Falhou em parte</span>}
          <Icon name="chevron-down" className={`icon worklog-chevron${open ? " is-open" : ""}`} />
        </button>
        {body}
      </div>
    );
  }
  return (
    <div className={`worklog${live ? " is-live" : ""}${failed ? " is-failed" : ""}${open ? " is-open" : ""}`}>
      <button type="button" className="worklog-summary" aria-expanded={open} onClick={() => setOverride(!open)}>
        {mark}
        <span className="worklog-title">{title}</span>
        {summary && <span className="worklog-count">{summary}</span>}
        {duration && <span className="worklog-duration">{duration}</span>}
        <Icon name="chevron-down" className={`icon worklog-chevron${open ? " is-open" : ""}`} />
      </button>
      {body}
    </div>
  );
}
