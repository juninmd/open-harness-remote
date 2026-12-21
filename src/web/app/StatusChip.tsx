import { stateMeta } from "./format";

export function StatusChip({ state, className = "" }: { state: string; className?: string }) {
  const meta = stateMeta(state);
  return (
    <span className={`status-chip tone-${meta.tone} ${className}`.trim()}>
      <span className="status-dot" />
      <span>{meta.label}</span>
    </span>
  );
}
