import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "./auth";
import { BrandMark } from "./BrandMark";
import { Icon, type IconName } from "./Icon";
import { usePalette } from "./palette";
import { PushToggle } from "./PushToggle";
import { Link, useLocation } from "./router";
import { SidebarSessions } from "./SidebarSessions";
import { SoundToggle } from "./SoundToggle";

export type NavKey = "sessions" | "board" | "inbox" | "pull-requests" | "settings" | "environment" | "mobile";

const GROUPS: { label: string; items: { key: NavKey; label: string; href: string; icon: IconName }[] }[] = [
  {
    label: "Trabalho",
    items: [
      { key: "sessions", label: "Visão geral", href: "/", icon: "layout-grid" },
      { key: "board", label: "Quadro", href: "/board", icon: "columns" },
      { key: "inbox", label: "Inbox", href: "/inbox", icon: "inbox" },
      { key: "pull-requests", label: "Pull requests", href: "/pull-requests", icon: "git-pull-request" },
    ],
  },
  {
    label: "Sistema",
    items: [
      { key: "settings", label: "Providers", href: "/settings", icon: "settings" },
      { key: "environment", label: "Ambiente", href: "/environment", icon: "server" },
      { key: "mobile", label: "Companion mobile", href: "/mobile", icon: "phone" },
    ],
  },
];

/** Persistent navigation sidebar, shared by the dashboard Shell and the conversation workspace. */
export function AppSidebar({ active, open, onClose }: { active: NavKey; open: boolean; onClose: () => void }) {
  const { auth } = useAuth();
  const palette = usePalette();
  return (
    <aside className={`app-sidebar${open ? " is-open" : ""}`} aria-label="Navegação principal">
      <div className="brand-row">
        <Link className="brand-link" href="/" aria-label="Harness Remote — início" onClick={onClose}>
          <span className="brand-mark" aria-hidden="true"><BrandMark /></span>
          <span className="brand-copy"><strong>Harness</strong><small>remote</small></span>
        </Link>
        <button type="button" className="icon-button sidebar-close" aria-label="Fechar navegação" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <Link className="sidebar-new" href="/?new=1" onClick={onClose}>
        <Icon name="plus" />
        <span>Nova sessão</span>
      </Link>
      <nav className="sidebar-nav" aria-label="Navegação principal">
        {GROUPS.map(group => (
          <div className="sidebar-group" key={group.label}>
            <p className="sidebar-heading">{group.label}</p>
            {group.items.map(item => (
              <Link
                key={item.key}
                href={item.href}
                className={`sidebar-item${item.key === active ? " is-active" : ""}`}
                aria-current={item.key === active ? "page" : undefined}
                onClick={onClose}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <SidebarSessions onClose={onClose} />
      <div className="sidebar-spacer" />
      <div className="sidebar-footer">
        <button type="button" className="sidebar-search" aria-label="Abrir paleta de comandos (Ctrl+K)" onClick={() => { onClose(); palette.open(); }}>
          <Icon name="search" />
          <span>Buscar ou executar</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="sidebar-tools">
          <SoundToggle />
          <PushToggle />
          <div className="sidebar-status"><span className="status-dot tone-live" /><span>Kubernetes</span></div>
          {(auth.providers.length > 0 || auth.tokenEnabled) && (
            <form id="logout" action="/auth/logout" method="post">
              <button type="submit" className="sidebar-item sidebar-logout">
                <Icon name="external-link" />
                <span>Sair</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </aside>
  );
}

/** App shell: persistent sidebar on desktop, drawer on mobile, slim context topbar and a single scroll surface. */
export function Shell({ active, eyebrow = "Harness", title, actions, children }: {
  active: NavKey;
  eyebrow?: string;
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const close = () => setNavOpen(false);

  useEffect(() => { setNavOpen(false); }, [pathname]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    document.body.classList.add("nav-open");
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.classList.remove("nav-open");
      window.removeEventListener("keydown", onKey);
    };
  }, [navOpen]);

  return (
    <div className="app-shell">
      {navOpen && <button type="button" className="sidebar-backdrop" aria-label="Fechar navegação" onClick={close} />}
      <AppSidebar active={active} open={navOpen} onClose={close} />
      <div className="app-workspace">
        <header className="app-topbar">
          <button type="button" className="icon-button topbar-menu" aria-label="Abrir navegação" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>
            <Icon name="menu" />
          </button>
          <div className="topbar-crumbs">
            <span className="topbar-root">{eyebrow}</span>
            <span className="topbar-sep" aria-hidden="true">/</span>
            <span className="topbar-current">{title}</span>
          </div>
          {actions && <div className="topbar-actions">{actions}</div>}
        </header>
        <main className="app-main">{children}</main>
      </div>
    </div>
  );
}
