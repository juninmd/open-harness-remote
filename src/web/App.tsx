import { Suspense, useEffect, type ComponentType } from "react";
import { AuthProvider, LoginPanel, useAuth } from "./app/auth";
import { PaletteProvider } from "./app/palette";
import { useLocation } from "./app/router";
import { lazyPage } from "./app/lazyPage";
import { AlertBadge } from "./app/AlertBadge";
import { ConnectionNotice } from "./app/ConnectionNotice";
import { PwaPrompts } from "./pwa/PwaPrompts";

/** Pages own their layout: <Shell> for the dashboard-style ones, full-bleed for the conversation and TUI. */
const ROUTES: Record<string, { Page: ComponentType; title: string }> = {
  "/": { Page: lazyPage(() => import("./pages/Sessions"), "Sessions"), title: "Harness Remote" },
  "/session": { Page: lazyPage(() => import("./pages/Session"), "Session"), title: "Sessão · Harness Remote" },
  "/settings": { Page: lazyPage(() => import("./pages/Settings"), "Settings"), title: "Providers · Harness Remote" },
  "/environment": { Page: lazyPage(() => import("./pages/Environment"), "Environment"), title: "Ambiente · Harness Remote" },
  "/pull-requests": { Page: lazyPage(() => import("./pages/PullRequests"), "PullRequests"), title: "Pull requests · Harness Remote" },
  "/board": { Page: lazyPage(() => import("./pages/Board"), "Board"), title: "Quadro · Harness Remote" },
  "/inbox": { Page: lazyPage(() => import("./pages/Inbox"), "Inbox"), title: "Inbox · Harness Remote" },
  // xterm (~320 kB) only ships with this chunk.
  "/terminal": { Page: lazyPage(() => import("./pages/Terminal"), "TerminalPage"), title: "TUI do OpenCode · Harness Remote" },
  "/mobile": { Page: lazyPage(() => import("./pages/Mobile"), "Mobile"), title: "Companion mobile · Harness Remote" },
};

function Routes() {
  const { pathname } = useLocation();
  const { auth } = useAuth();
  const route = ROUTES[pathname] ?? ROUTES["/"]!;
  useEffect(() => { document.title = route.title; }, [route.title]);
  if (!auth.signedIn) return <main className="auth-screen"><LoginPanel /></main>;
  return <Suspense fallback={<main className="app-loading" aria-busy="true"><p className="muted">Carregando…</p></main>}><route.Page /></Suspense>;
}

export function App() {
  return (
    <AuthProvider>
      <PaletteProvider>
        <Routes />
        <AlertBadge />
        <PwaPrompts />
        <ConnectionNotice />
      </PaletteProvider>
    </AuthProvider>
  );
}
