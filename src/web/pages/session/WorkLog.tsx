import { useState } from "react";
import { ToolCallCard } from "@juninmd/sonido";
import { Icon, type IconName } from "../../app/Icon";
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

function WorkRow({ entry }: { entry: WorkEntry }) {
  const input = formatToolInput(entry.input) ?? undefined;
  const exit = typeof entry.exitCode === "number" && entry.exitCode !== 0 ? `exit ${entry.exitCode}` : undefined;
  const result = entry.output ?? entry.result;
  return (
    <li>
      <ToolCallCard
        className="worklog-row"
        name={entry.toolName ?? entry.label}
        summary={entry.detail ?? entry.label}
        status={entry.failed ? "error" : entry.running ? "running" : "success"}
        icon={<Icon name={ICONS[entry.kind]} />}
        args={input ? { entrada: input } : entry.input}
        result={result ? (exit ? `${result}\n\n${exit}` : result) : undefined}
        error={entry.failed ? entry.result ?? "A ferramenta falhou." : undefined}
        duration={entry.durationMs}
      />
    </li>
  );
}

export function WorkLog({ entries, live = false }: { entries: WorkEntry[]; live?: boolean }) {
  const [open, setOpen] = useState(live);
  if (!entries.length) return null;
  const failed = entries.some(entry => entry.failed);
  const title = live ? "Trabalhando" : failed ? "Falhou em parte" : "Trabalhou";
  const summary = summarizeWork(entries);
  const duration = formatDurationMs(totalDurationMs(entries));
  return (
    <div className={`worklog${live ? " is-live" : ""}${failed ? " is-failed" : ""}${open ? " is-open" : ""}`}>
      <button type="button" className="worklog-summary" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className={`worklog-mark${failed ? " failed" : live ? " live" : ""}`} aria-hidden="true">
          <Icon name={failed ? "x" : live ? "activity" : "check"} />
        </span>
        <span className="worklog-title">{title}</span>
        {summary && <span className="worklog-count">{summary}</span>}
        {duration && <span className="worklog-duration">{duration}</span>}
        <Icon name="chevron-down" className={`icon worklog-chevron${open ? " is-open" : ""}`} />
      </button>
      {open && (
        <div className="worklog-body">
          <ol className="worklog-list">
            {entries.map((entry, index) => <WorkRow key={index} entry={entry} />)}
          </ol>
        </div>
      )}
    </div>
  );
}
