import type { ReactNode } from "react";

/** Large in-page heading and description; the topbar keeps only the breadcrumb context. */
export function PageHeader({ title, description, aside, meta }: {
  title: string;
  description?: ReactNode;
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
        {description && <p>{description}</p>}
      </div>
      {aside && <div className="page-header-aside">{aside}</div>}
    </header>
  );
}
