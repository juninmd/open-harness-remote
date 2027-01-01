import type { ReactNode } from "react";

/** Page heading: the title, an optional count or timestamp and one aside. */
export function PageHeader({ title, aside, meta }: {
  title: string;
  aside?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        <div className="page-header-title">
          <h1>{title}</h1>
          {meta}
        </div>
      </div>
      {aside && <div className="page-header-aside">{aside}</div>}
    </header>
  );
}
