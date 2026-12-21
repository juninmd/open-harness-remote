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

const STATE_LABEL = { running: "em andamento", failed: "falhou", done: "concluído" } as const;

function WorkRow({ entry }: { entry: WorkEntry }) {
  const state: keyof typeof STATE_LABEL = entry.failed ? "failed" : entry.running ? "running" : "done";
  const formatted = formatToolInput(entry.input);
  const inputText = formatted ?? entry.detail;
  const duration = formatDurationMs(entry.durationMs);
  const exit = typeof entry.exitCode === "number" && entry.exitCode !== 0 ? `exit ${entry.exitCode}` : undefined;
  return (
    <li className={`worklog-row is-${state}`}>
      <details>
        <summary>
          <span className={`worklog-icon is-${entry.kind}`} aria-hidden="true"><Icon name={ICONS[entry.kind]} /></span>
          <span className="worklog-label">{entry.label}</span>
          {entry.detail && <code className="worklog-detail">{entry.detail}</code>}
          <span className="worklog-meta">
            {exit && <span className="worklog-exit">{exit}</span>}
            {duration && <span>{duration}</span>}
            <Icon name={state === "failed" ? "x" : state === "running" ? "loader" : "check"} className={state === "running" ? "icon spin" : "icon"} />
            <span className="sr-only">{STATE_LABEL[state]}</span>
          </span>
        </summary>
        <div className="worklog-body">
          {inputText && (
            <div>
              <span>Entrada{entry.toolName ? ` · ${entry.toolName}` : ""}</span>
              {formatted && formatted !== entry.detail ? <pre>{formatted}</pre> : <code>{inputText}</code>}
            </div>
          )}
          {entry.output && (
            <div>
              <span>Saída</span>
              <pre>{entry.output}</pre>
            </div>
          )}
          {entry.result && (
            <div>
              <span>Resultado</span>
              <p>{entry.result}</p>
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

export function WorkLog({ entries, live = false }: { entries: WorkEntry[]; live?: boolean }) {
  if (!entries.length) return null;
  const failed = entries.some(entry => entry.failed);
  const title = live ? "Trabalhando" : failed ? "Falhou em parte" : "Trabalhou";
  const summary = summarizeWork(entries);
  const duration = formatDurationMs(totalDurationMs(entries));
  return (
    <details className={`worklog${live ? " is-live" : ""}${failed ? " is-failed" : ""}`} open={live || undefined}>
      <summary className="worklog-summary">
        <span className={`worklog-mark${failed ? " failed" : live ? " live" : ""}`} aria-hidden="true">
          <Icon name={failed ? "x" : live ? "activity" : "check"} />
        </span>
        <span className="worklog-title">{title}</span>
        {summary && <span className="worklog-count">{summary}</span>}
        {duration && <span className="worklog-duration">{duration}</span>}
        <Icon name="chevron-down" className="icon worklog-chevron" />
      </summary>
      <ol className="worklog-list">
        {entries.map((entry, index) => <WorkRow key={index} entry={entry} />)}
      </ol>
    </details>
  );
}
