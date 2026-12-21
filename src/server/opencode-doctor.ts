/**
 * OpenCode readiness report.
 *
 * One request answers "why can this server not run an OpenCode turn right now?":
 * which runner image is configured, is the CLI alive inside a running pod and
 * which version does it report, which transport is used, which credential
 * sources exist, whether the GitHub token still works and what the model
 * catalog actually contains. It never returns key material, only booleans and
 * counts, so it is safe to render in Settings.
 */
import type { TokenStatus } from "./security/token-health";

const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

export type DoctorCheckStatus = "ok" | "warn" | "error";

export type DoctorCheck = {
  id: "binary" | "transport" | "auth" | "token" | "gateway" | "catalog";
  status: DoctorCheckStatus;
  title: string;
  detail: string;
  hint?: string;
};

export type OpenCodeDoctorReport = {
  engine: "opencode";
  checkedAt: string;
  version: string | null;
  generation: "v1" | "v2" | null;
  image: string;
  checks: DoctorCheck[];
};

export type DoctorCatalog = { providers: number; models: number; providerIds: string[] };

export type DoctorProfileFacts = {
  goKeyConfigured: boolean;
  litellmConfigured: boolean;
  litellmModelCount: number;
  githubConfigured: boolean;
  gitlabConfigured: boolean;
  githubTokenStatus: TokenStatus;
  gitlabTokenStatus: TokenStatus;
  customProviderCount: number;
  defaultModel: string | null;
  permissionMode: string;
};

export type DoctorFacts = {
  image: string;
  runningSessionId: string | null;
  version: string | null;
  probeError: { code: string; message: string } | null;
  catalog: DoctorCatalog | null;
  profile: DoctorProfileFacts;
};

function check(id: DoctorCheck["id"], status: DoctorCheckStatus, title: string, detail: string, hint?: string): DoctorCheck {
  return { id, status, title, detail, ...(hint ? { hint } : {}) };
}

function generationOf(version: string | null): "v1" | "v2" | null {
  if (!version) return "v2";
  const major = Number(/^(\d+)/.exec(version)?.[1]);
  if (!Number.isFinite(major) || major <= 0) return null;
  return major >= 2 ? "v2" : "v1";
}

export function buildOpenCodeDoctorReport(facts: DoctorFacts, now: Date = new Date()): OpenCodeDoctorReport {
  const checks: DoctorCheck[] = [];
  const generation = generationOf(facts.version);

  if (facts.version) {
    checks.push(check(
      "binary",
      "ok",
      "OpenCode instalado no executor",
      `OpenCode ${facts.version} (${generation ?? "desconhecido"}) no pod de execução (${facts.image}).`,
    ));
  } else if (!facts.runningSessionId) {
    checks.push(check(
      "binary",
      "warn",
      "Nenhuma sessão ativa para sondar",
      `Imagem configurada: ${facts.image}. Inicie ou retome uma sessão para o diagnóstico executar \`opencode --version\` no pod.`,
      "Abra uma sessão e rode o diagnóstico de novo.",
    ));
  } else {
    const missing = facts.probeError?.code === "not_installed";
    checks.push(check(
      "binary",
      "error",
      "CLI do OpenCode indisponível",
      facts.probeError?.message ?? "Não foi possível executar o binário do OpenCode no pod.",
      missing
        ? "Confira a imagem do runner: ela deve incluir o binário opencode."
        : "Confira a sessão em execução e permissões de execução no pod.",
    ));
  }

  checks.push(check(
    "transport",
    "ok",
    "Transporte OpenCode serve no pod",
    "O manager fala com o `opencode serve` em 127.0.0.1:4096 por `kubectl exec` autenticado; a TUI usa o proxy de conversa em 127.0.0.1:14100.",
  ));

  const authSources: string[] = [];
  if (facts.profile.goKeyConfigured) authSources.push("chave OpenCode Go da conta");
  if (facts.profile.litellmConfigured) authSources.push("gateway LiteLLM/OpenAI-compatible");
  if (facts.profile.customProviderCount > 0) authSources.push(`${count(facts.profile.customProviderCount, "provedor customizado", "provedores customizados")}`);
  checks.push(
    authSources.length > 0
      ? check("auth", "ok", "Credenciais presentes", `Fontes: ${authSources.join("; ")}.`)
      : check(
          "auth",
          "warn",
          "Nenhuma credencial de modelo",
          "Sem chave OpenCode Go, gateway LiteLLM ou provedor customizado, os turnos falham com 401/402.",
          "Abra Configurações → Providers e salve a chave do OpenCode Go ou configure o LiteLLM.",
        ),
  );

  const tokenProblems: string[] = [];
  if (facts.profile.githubConfigured && facts.profile.githubTokenStatus === "invalid") tokenProblems.push("GitHub");
  if (facts.profile.gitlabConfigured && facts.profile.gitlabTokenStatus === "invalid") tokenProblems.push("GitLab");
  const unverified: string[] = [];
  if (facts.profile.githubConfigured && facts.profile.githubTokenStatus === "unknown") unverified.push("GitHub");
  if (facts.profile.gitlabConfigured && facts.profile.gitlabTokenStatus === "unknown") unverified.push("GitLab");
  if (tokenProblems.length) {
    checks.push(check(
      "token",
      "error",
      "Token Git expirado ou revogado",
      `O provedor recusou o token salvo de: ${tokenProblems.join(", ")}. Clone, push e PR/MR vão falhar até reconectar.`,
      "Abra Configurações → Providers e salve um novo token ou reconecte o GitHub App.",
    ));
  } else if (unverified.length) {
    checks.push(check(
      "token",
      "warn",
      "Saúde do token Git não confirmada",
      `Não foi possível verificar o token de: ${unverified.join(", ")} agora (rede ou limite do provedor).`,
      "Tente novamente em alguns minutos ou valide o token nas configurações.",
    ));
  } else if (facts.profile.githubConfigured || facts.profile.gitlabConfigured) {
    const checked = [facts.profile.githubConfigured ? "GitHub" : null, facts.profile.gitlabConfigured ? "GitLab" : null].filter(Boolean).join(" e ");
    checks.push(check("token", "ok", "Token Git válido", `O provedor aceitou o token salvo de ${checked}.`));
  }

  if (facts.profile.litellmConfigured) {
    checks.push(check(
      "gateway",
      "ok",
      "LiteLLM configurado",
      facts.profile.litellmModelCount > 0
        ? `${count(facts.profile.litellmModelCount, "modelo LiteLLM marcado", "modelos LiteLLM marcados")} para as sessões.`
        : "Endpoint e chave configurados; nenhum modelo marcado ainda.",
    ));
  }

  if (!facts.catalog) {
    checks.push(check(
      "catalog",
      "warn",
      "Catálogo indisponível sem sessão ativa",
      facts.profile.defaultModel
        ? `Modelo padrão configurado: ${facts.profile.defaultModel}. O catálogo real é lido do OpenCode em execução.`
        : "O catálogo real é lido do OpenCode em execução; inicie uma sessão para confirmar os modelos.",
      "Inicie ou retome uma sessão e rode o diagnóstico novamente.",
    ));
  } else if (facts.catalog.models > 0) {
    const providers = facts.catalog.providerIds.slice(0, 6).join(", ");
    checks.push(check(
      "catalog",
      "ok",
      "Catálogo de modelos",
      `${count(facts.catalog.models, "modelo", "modelos")} em ${count(facts.catalog.providers, "provedor", "provedores")}${providers ? `: ${providers}` : ""}.`,
    ));
  } else {
    checks.push(check(
      "catalog",
      "error",
      "Catálogo vazio",
      "O OpenCode respondeu sem modelos; o seletor do compositor fica vazio.",
      "Verifique a chave/assinatura e a configuração de providers da conta.",
    ));
  }

  return {
    engine: "opencode",
    checkedAt: now.toISOString(),
    version: facts.version,
    generation,
    image: facts.image,
    checks,
  };
}

export type DoctorDeps = {
  image: string;
  runningSessionId?: string | null;
  profile: DoctorProfileFacts;
  probe?: () => Promise<{ version: string; catalog: DoctorCatalog | null }>;
};

export async function inspectOpenCode(deps: DoctorDeps): Promise<OpenCodeDoctorReport> {
  let version: string | null = null;
  let catalog: DoctorCatalog | null = null;
  let probeError: DoctorFacts["probeError"] = null;
  const runningSessionId = deps.runningSessionId ?? null;
  if (runningSessionId && deps.probe) {
    try {
      const result = await deps.probe();
      version = result.version;
      catalog = result.catalog;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      probeError = { code: /not found|not installed|no such file/i.test(message) ? "not_installed" : "exec_failed", message };
    }
  }
  return buildOpenCodeDoctorReport({
    image: deps.image,
    runningSessionId,
    version,
    probeError,
    catalog,
    profile: deps.profile,
  });
}

/** Parses `opencode --version` output without trusting arbitrary extra text. */
export function parseOpenCodeVersion(output: string): string | null {
  const match = /(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/.exec(output.trim());
  return match?.[1] ?? null;
}

/** Human-readable report for the CLI; contains only booleans, counts and versions. */
export function formatDoctorReport(report: OpenCodeDoctorReport): string {
  const lines = [
    `OpenCode doctor — ${report.engine}`,
    `Imagem: ${report.image}`,
    `Versão: ${report.version ?? "não detectada"}`,
    `Verificado em: ${report.checkedAt}`,
    "",
  ];
  for (const item of report.checks) {
    const icon = item.status === "ok" ? "OK" : item.status === "warn" ? "AVISO" : "ERRO";
    lines.push(`[${icon}] ${item.title} (${item.id})`);
    lines.push(`  ${item.detail}`);
    if (item.hint) lines.push(`  Dica: ${item.hint}`);
  }
  return lines.join("\n");
}
