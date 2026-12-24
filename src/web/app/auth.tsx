import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage, postJson } from "./api";
import { BrandMark } from "./BrandMark";
import { Icon } from "./Icon";
import { applyTheme, isThemePreference } from "./theme";

export type AuthState = {
  signedIn: boolean;
  providers: ("github" | "google" | "oidc")[];
  oidcLabel?: string;
  admin?: boolean;
  account?: string | null;
  tokenEnabled: boolean;
  terminalEnabled: boolean;
  vscodeEnabled?: boolean;
};

type AuthContextValue = { auth: AuthState; reload: () => Promise<void> };
const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}

/** Loads /api/auth once, applies the saved theme after sign-in and renders children only when signed in. */
export function AuthProvider({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const [auth, setAuth] = useState<AuthState>();
  const [failure, setFailure] = useState("");
  const [retrying, setRetrying] = useState(false);

  const reload = useCallback(async () => {
    try {
      const access = await api<Partial<AuthState>>("/api/auth", { cache: "no-store" });
      const next: AuthState = {
        signedIn: Boolean(access.signedIn),
        providers: access.providers ?? [],
        oidcLabel: typeof access.oidcLabel === "string" ? access.oidcLabel : undefined,
        admin: access.admin === true,
        account: typeof access.account === "string" ? access.account : null,
        tokenEnabled: Boolean(access.tokenEnabled),
        terminalEnabled: Boolean(access.terminalEnabled),
        vscodeEnabled: Boolean(access.vscodeEnabled),
      };
      setAuth(next);
      setFailure("");
      if (next.signedIn) {
        void api<{ appTheme?: unknown }>("/api/settings/providers", { cache: "no-store" })
          .then(settings => { if (isThemePreference(settings.appTheme)) applyTheme(settings.appTheme); })
          .catch(() => { /* Theme loading must not block the application. */ });
      }
    } catch (error) {
      setFailure(errorMessage(error));
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  if (failure && !auth) {
    return (
      <main className="auth-screen">
        <section className="auth-error-card" role="alert">
          <span className="auth-error-icon" aria-hidden="true"><Icon name="alert-triangle" /></span>
          <h2>Não consegui falar com o servidor.</h2>
          <p className="muted">Confira a conexão e tente de novo.</p>
          <code>{failure}</code>
          <button
            type="button"
            className="button primary"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={async () => {
              setRetrying(true);
              try { await reload(); } finally { setRetrying(false); }
            }}
          >
            <Icon name="refresh-cw" className={retrying ? "icon spin" : "icon"} />
            {retrying ? "Tentando de novo…" : "Tentar de novo"}
          </button>
        </section>
      </main>
    );
  }
  if (!auth) return <>{fallback ?? null}</>;
  return <AuthContext.Provider value={{ auth, reload }}>{children}</AuthContext.Provider>;
}

export function LoginPanel() {
  const { auth, reload } = useAuth();
  const [token, setToken] = useState("");
  const [error, setError] = useState(new URL(location.href).searchParams.has("login") ? "O login não foi concluído. Verifique se a conta está autorizada." : "");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      await postJson("/auth/token", { token: token.trim() });
      await reload();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <section className="auth-card" aria-labelledby="login-title">
      <div className="auth-brand">
        <span className="auth-mark" aria-hidden="true"><BrandMark /></span>
        <span className="auth-brand-copy"><strong>Harness</strong><small>remote</small></span>
      </div>
      <h2 id="login-title">Entre no seu workspace</h2>
      <p className="auth-lead">Seus agentes trabalham em pods isolados. Acompanhe, responda e abra o PR de qualquer aparelho.</p>
      {auth.providers.length > 0 && (
        <nav aria-label="Acesso" className="auth-actions">
          {auth.providers.map(provider => (
            <a key={provider} className="button auth-provider" href={`/auth/${provider}`}>
              <Icon name={provider === "github" ? "git-branch" : "globe"} />
              <span className="button-label">{provider === "github" ? "Entrar com GitHub" : provider === "oidc" ? `Entrar com ${auth.oidcLabel ?? "SSO"}` : "Entrar com Google"}</span>
            </a>
          ))}
        </nav>
      )}
      {auth.tokenEnabled && (
        <form className="token-login" onSubmit={submit}>
          <label htmlFor="api-token">Chave de acesso</label>
          <div className="token-row">
            <input id="api-token" type="password" autoComplete="current-password" placeholder="HARNESS_API_TOKEN" value={token} onChange={event => setToken(event.target.value)} />
            <button type="submit" className="button primary auth-provider">Entrar</button>
          </div>
          <small>O token só fica disponível em homologação local. Em produção, use GitHub OAuth.</small>
        </form>
      )}
      {error && <p role="alert" className="page-error">{error}</p>}
      <p className="muted auth-foot">O acesso remoto exige HTTPS e uma conta autorizada.</p>
    </section>
  );
}
