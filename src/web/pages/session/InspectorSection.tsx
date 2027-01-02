import { useId, useState, type ReactNode } from "react";
import { Icon } from "../../app/Icon";

type Props = { title: string; count?: number; id?: string; className?: string; children: ReactNode };

/** Collapsible group of the inspector: heading with an optional count, content stays mounted. */
export function InspectorSection({ title, count, id, className = "", children }: Props) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  const headingId = useId();
  return (
    <section id={id} className={`inspector-section ${className}`.trim()} aria-labelledby={headingId}>
      <h3 id={headingId}>
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(value => !value)}>
          <span>{title}{count === undefined ? "" : ` · ${count}`}</span>
          <Icon name={open ? "chevron-down" : "chevron-up"} />
        </button>
      </h3>
      <div id={bodyId} className="inspector-section-body" hidden={!open}>{children}</div>
    </section>
  );
}
