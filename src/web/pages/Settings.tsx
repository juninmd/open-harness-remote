import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errorMessage, postJson } from "../app/api";
import { ChoiceSelect } from "../app/ChoiceSelect";
import { Icon } from "../app/Icon";
import { PageHeader } from "../app/PageHeader";
import { Shell } from "../app/Shell";
import { applyTheme, isThemePreference, type ThemePreference } from "../app/theme";
import { useMediaQuery } from "../app/useMediaQuery";
import { McpSection, PluginsSection, SkillsSection } from "./settings/Catalogs";
import { AgentsSection, type AgentConfig } from "./settings/Agents";
import { AgentTemplatesSection, PromptTemplatesSection } from "./settings/Templates";
import { NotificationsSection } from "./settings/Notifications";
import { collectEntries, EntryList, entriesFrom, newEntry, type Entry } from "./settings/EntryEditor";
import { CustomProvidersSection } from "./settings/CustomProviders";
import { DefaultModelSection } from "./settings/DefaultModel";
import { GoUsage } from "./settings/GoUsage";
import { RepositoryDefaultsSection } from "./settings/RepositoryDefaults";
import type { CustomProviderView } from "../../server/custom-providers";
import { LspSection } from "./settings/Lsp";
import { LanesSection } from "./settings/Lanes";
import { GoalsSection } from "./settings/Goals";
import { RoutinesSection } from "./settings/Routines";
import { TokenBudgetSection } from "./settings/TokenBudget";
import { MemoriesSection } from "./settings/Memories";
import { ModelChecklist } from "./settings/ModelChecklist";
import { OpenCodeDoctor } from "./settings/OpenCodeDoctor";
import { OPENCODE_THEMES } from "./settings/opencode-themes";

import {
  builtinStateFrom, HOOK_PRESETS, mcpServerConfig, objectValue, parsedObject, splitLines, stringLines, syncBuiltinMcps,
  type BuiltinId, type BuiltinState, type View,
} from "./settings/helpers";

const NAV: ({ group: string } | { href: string; label: string })[] = [
  { group: "Workspace" },
  { href: "workspace-settings", label: "Aparência e instruções" },
  { href: "lsp-settings", label: "Servidores de linguagem" },
  { group: "Agentes" },
  { href: "agents-settings", label: "Agentes" },
  { href: "templates-settings", label: "Templates de agentes" },
  { href: "commands-settings", label: "Comandos slash" },
  { href: "prompts-settings", label: "Prompts salvos" },
  { href: "skills-settings", label: "Skills" },
  { href: "memories-settings", label: "Memória do agente" },
  { href: "extensions-settings", label: "Plugins e hooks" },
  { href: "mcp-settings", label: "MCPs" },
  { group: "Fluxo" },
  { href: "lanes-settings", label: "Quadro e issues" },
  { href: "goals-settings", label: "Metas de CI" },
  { href: "routines-settings", label: "Rotinas agendadas" },
  { href: "token-budget-settings", label: "Limite de tokens" },
  { group: "Providers" },
  { href: "github-settings", label: "GitHub" },
  { href: "gitlab-settings", label: "GitLab" },
  { href: "go-settings", label: "OpenCode Go" },
  { href: "go-usage-settings", label: "Quota Go" },
  { href: "litellm-settings", label: "LiteLLM" },
  { href: "custom-providers-settings", label: "Provedores customizados" },
  { href: "model-settings", label: "Modelo padrão" },
  { href: "repository-defaults", label: "Padrão por repositório" },
  { group: "Avisos" },
  { href: "notifications-settings", label: "Notificações e atenção" },
  { group: "Avançado" },
  { href: "advanced-settings", label: "JSON do OpenCode" },
  { href: "doctor-settings", label: "Diagnóstico OpenCode" },
];
const SECTION_IDS = NAV.flatMap(item => ("href" in item ? [item.href] : []));
const SECTION_GROUPS = NAV.reduce<{ label: string; choices: { value: string; label: string }[] }[]>((groups, item) => {
  if ("group" in item) groups.push({ label: item.group, choices: [] });
  else groups.at(-1)!.choices.push({ value: item.href, label: item.label });
  return groups;
}, []);

/** Section named by the URL hash, so deep links open it on a phone too. */
function hashSection(): string {
  const hash = decodeURIComponent(location.hash.slice(1));
  const id = hash === "go-usage" ? "go-usage-settings" : hash;
  return SECTION_IDS.includes(id) ? id : SECTION_IDS[0]!;
}

const GITLAB_COM = "https://gitlab.com";
const THEME_OPTIONS: [ThemePreference, string][] = [["dark", "Escura"], ["light", "Clara"], ["midnight", "Meia-noite"], ["forest", "Floresta"], ["auto", "Sistema (automático)"]];

export function Settings() {
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [usageNonce, setUsageNonce] = useState(0);
  const [activeSection, setActiveSection] = useState(SECTION_IDS[0]);
  const [phoneSection, setPhoneSection] = useState(hashSection);
  const phone = useMediaQuery("(max-width: 767px)");

  const [appTheme, setAppTheme] = useState<ThemePreference>("dark");
  const [permissionMode, setPermissionMode] = useState("default");
  const [autoPermissionModel, setAutoPermissionModel] = useState("");
  const [globalInstructions, setGlobalInstructions] = useState("");
  const [ocTheme, setOcTheme] = useState("");
  const [lsp, setLsp] = useState("");
  const [agents, setAgents] = useState<AgentConfig>({});
  const [commands, setCommands] = useState<Entry[]>([]);
  const [skills, setSkills] = useState("");
  const [plugins, setPlugins] = useState("");
  const [nonStringPlugins, setNonStringPlugins] = useState<unknown[]>([]);
  const [hook, setHook] = useState("");
  const [clearHook, setClearHook] = useState(false);
  const [hookStatus, setHookStatus] = useState("");
  const [mcpServers, setMcpServers] = useState("");
  const [builtin, setBuiltin] = useState<BuiltinState>(() => builtinStateFrom({}));
  const [rawConfig, setRawConfig] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [clearGithub, setClearGithub] = useState(false);
  const [gitlabUrl, setGitlabUrl] = useState("");
  const [gitlabToken, setGitlabToken] = useState("");
  const [clearGitlab, setClearGitlab] = useState(false);
  const [goKey, setGoKey] = useState("");
  const [clearGo, setClearGo] = useState(false);
  const [liteUrl, setLiteUrl] = useState("");
  const [liteKey, setLiteKey] = useState("");
  const [clearLite, setClearLite] = useState(false);
  const [models, setModels] = useState("");
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [liteMessage, setLiteMessage] = useState("");
  const [customProviders, setCustomProviders] = useState<CustomProviderView[]>([]);
  const [defaultModel, setDefaultModel] = useState("");
  const [telegram, setTelegram] = useState<{ configured: boolean; chatId: string; enabled: boolean }>({ configured: false, chatId: "", enabled: true });
  const [telegramToken, setTelegramToken] = useState("");
  const [telegramChatId, setTelegramChatId] = useState("");
  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [clearTelegram, setClearTelegram] = useState(false);

  const loadWorkspaceConfig = useCallback((configValue: Record<string, unknown>) => {
    const config = { ...configValue };
    setRawConfig(JSON.stringify(config, null, 2));
    setOcTheme(typeof config.theme === "string" ? config.theme : "");
    setAgents(Object.fromEntries(Object.entries(objectValue(config.agents)).map(([name, raw]) => [name, { ...objectValue(raw) }])));
    setCommands(entriesFrom(config.commands));
    setSkills(stringLines(config.skills).join("\n"));
    const list = Array.isArray(config.plugins) ? config.plugins as unknown[] : [];
    setNonStringPlugins(list.filter(item => typeof item !== "string"));
    setPlugins(stringLines(list).join("\n"));
    setLsp(config.lsp === undefined ? "" : JSON.stringify(config.lsp, null, 2));
    const servers = mcpServerConfig(config);
    setMcpServers(JSON.stringify(servers, null, 2));
    setBuiltin(builtinStateFrom(servers));
  }, []);

  const render = useCallback((next: View) => {
    const theme = isThemePreference(next.appTheme) ? next.appTheme : "dark";
    setAppTheme(theme);
    setPermissionMode(typeof next.permissionMode === "string" ? next.permissionMode : "default");
    setAutoPermissionModel(typeof next.autoPermissionModel === "string" ? next.autoPermissionModel : "");
    applyTheme(theme);
    loadWorkspaceConfig(next.openCodeConfig ?? {});
    setGlobalInstructions(next.globalInstructions ?? "");
    setHook(next.hookPlugin ?? "");
    setClearHook(false);
    setHookStatus(next.hookPlugin ? "Plugin de hooks configurado." : "Nenhum plugin de hooks configurado.");
    setGitlabUrl(next.gitlab.baseUrl === GITLAB_COM ? "" : next.gitlab.baseUrl);
    setLiteUrl(next.litellm.baseUrl);
    setModels(next.litellm.models.join("\n"));
    setDiscovered(next.litellm.models);
    setLiteMessage("");
    setCustomProviders(next.customProviders ?? []);
    setDefaultModel(next.defaultModel);
    setTelegram(next.telegram ?? { configured: false, chatId: "", enabled: false });
    setTelegramChatId(next.telegram?.chatId ?? "");
    setTelegramEnabled(next.telegram?.enabled ?? true);
    setClearTelegram(false);
    setTelegramToken("");
    setView(next);
    setUsageNonce(value => value + 1);
  }, [loadWorkspaceConfig]);

  useEffect(() => {
    let cancelled = false;
    api<View>("/api/settings/providers")
      .then(result => { if (!cancelled) render(result); })
      .catch((failure: unknown) => { if (!cancelled) setError(errorMessage(failure, "Falha ao carregar as configurações.")); });
    return () => { cancelled = true; };
  }, [render]);

  // Deep links: scroll to the hash once the form has rendered.
  const loaded = view !== undefined;
  useEffect(() => {
    if (!loaded || !location.hash) return;
    const hash = decodeURIComponent(location.hash.slice(1));
    document.getElementById(hash === "go-usage" ? "go-usage-settings" : hash)?.scrollIntoView();
  }, [loaded]);

  // Highlight the section nearest the top of the viewport.
  useEffect(() => {
    if (!loaded) return;
    const update = () => {
      let current = SECTION_IDS[0];
      for (const id of SECTION_IDS) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= 160) current = id;
      }
      setActiveSection(current);
    };
    update();
    const frame = requestAnimationFrame(update);
    const scrollSurface = document.querySelector<HTMLElement>(".app-main");
    window.addEventListener("scroll", update, { passive: true });
    scrollSurface?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", update);
      scrollSurface?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [loaded]);

  const pickSection = (id: string) => {
    setPhoneSection(id);
    const element = document.getElementById(id);
    if (element instanceof HTMLDetailsElement) element.open = true;
    document.querySelector(".app-main")?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };

  // A hidden field cannot show the browser's validation bubble, so open its section first.
  const revealInvalid = (event: FormEvent) => {
    const field = event.target as HTMLInputElement;
    const id = SECTION_IDS.find(section => document.getElementById(section)?.contains(field));
    if (!id || id === phoneSection || field.offsetParent) return;
    event.preventDefault();
    pickSection(id);
    requestAnimationFrame(() => field.reportValidity());
  };

  useEffect(() => {
    const follow = () => setPhoneSection(hashSection());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  const changeTheme = (value: string) => {
    if (!isThemePreference(value)) return;
    setAppTheme(value);
    applyTheme(value);
  };

  const toggleBuiltin = (id: BuiltinId, enabled: boolean) => {
    try {
      const servers = parsedObject(mcpServers, "Servidores MCP");
      const next = { ...builtin, [id]: enabled };
      setMcpServers(syncBuiltinMcps(servers, next, gitlabUrl || GITLAB_COM));
      setBuiltin(next);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const importAdvanced = () => {
    try {
      loadWorkspaceConfig(parsedObject(rawConfig, "Configuração avançada"));
      setError("Campos visuais atualizados. Salve para aplicar as alterações.");
    } catch (failure) {
      setError(errorMessage(failure, "JSON inválido."));
    }
  };

  const discover = async () => {
    setDiscovering(true);
    setError("");
    try {
      const result = await api<{ models: string[] }>("/api/settings/providers/discover", { method: "POST" });
      setDiscovered(result.models);
      setLiteMessage(`${result.models.length} modelos encontrados. Marque os que deseja e salve para disponibilizá-los nas sessões.`);
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível listar os modelos do LiteLLM."));
    } finally {
      setDiscovering(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const config = parsedObject(rawConfig, "Configuração avançada");
      const commandDefs = collectEntries(commands);
      const skillList = splitLines(skills);
      const pluginList = splitLines(plugins);
      for (const plugin of pluginList) if (plugin.length > 512 || plugin.includes("\0")) throw new Error("Cada plugin deve ter no máximo 512 caracteres.");
      const servers = parsedObject(mcpServers, "Servidores MCP");
      syncBuiltinMcps(servers, builtin, gitlabUrl || GITLAB_COM);
      config.agents = agents;
      config.commands = commandDefs;
      config.skills = skillList;
      config.plugins = [...nonStringPlugins, ...pluginList];
      const lspText = lsp.trim();
      if (!lspText) delete config.lsp;
      else config.lsp = lspText === "true" || lspText === "false" ? lspText === "true" : parsedObject(lspText, "Servidores de linguagem");
      config.theme = ocTheme.trim();
      config.mcp = { ...objectValue(config.mcp), servers };
      const update: Record<string, unknown> = {
        openCodeConfig: JSON.stringify(config),
        globalInstructions,
        hookPlugin: hook,
        clearHookPlugin: clearHook,
        litellmBaseUrl: liteUrl.trim(),
        litellmModels: models.split(/[\n,]+/).map(value => value.trim()).filter(Boolean),
        defaultModel: defaultModel.trim(),
        appTheme,
        permissionMode,
        autoPermissionModel: autoPermissionModel.trim(),
        clearGoApiKey: clearGo,
        clearGithubToken: clearGithub,
        gitlabBaseUrl: gitlabUrl.trim(),
        clearGitlabToken: clearGitlab,
        clearLiteLLMApiKey: clearLite,
        telegramChatId: telegramChatId.trim(),
        telegramEnabled,
        clearTelegramBotToken: clearTelegram,
      };
      if (goKey) update.goApiKey = goKey;
      if (githubToken) update.githubToken = githubToken;
      if (gitlabToken) update.gitlabToken = gitlabToken;
      if (liteKey) update.litellmApiKey = liteKey;
      if (telegramToken) update.telegramBotToken = telegramToken;
      const result = await postJson<View>("/api/settings/providers", update);
      setGoKey(""); setGithubToken(""); setGitlabToken(""); setLiteKey(""); setTelegramToken("");
      setClearGo(false); setClearGithub(false); setClearGitlab(false); setClearLite(false);
      render(result);
      setError("");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível salvar os providers."));
    } finally {
      setSaving(false);
    }
  };

  const actions = (
    <>
      <button id="save" type="submit" form="provider-form" className="button primary" aria-label="Salvar configuração" disabled={!loaded || saving}><Icon name="check" /><span className="max-sm:hidden">Salvar configuração</span><span className="hidden max-sm:inline">Salvar</span></button>
    </>
  );

  return (
    <Shell active="settings" eyebrow="Configurações" title="Providers e modelos" actions={actions}>
      <div className="page-stack settings-shell">
        <PageHeader
          title="Providers e modelos"
          description="Ajuste aparência, agentes, MCPs, rotinas, provedores de modelo e integrações. As alterações valem para sessões novas ou retomadas."
        />
        <p id="error" role="alert" hidden={!error}>{error}</p>
        {view && (
          <form id="provider-form" onSubmit={event => void submit(event)} onInvalidCapture={revealInvalid}>
            <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">Salvar configuração</button>
            {/* Phones show one section at a time; the others stay mounted so Save still sends every field. */}
            <style>{`@media (max-width: 767px) { .settings-content > :not(#${phoneSection}):not(.settings-footnote) { display: none; } }`}</style>
            {/* Native on purpose: the phone picker lists all sections at once, the searchable select filters by the current value. */}
            {phone && (
              <label className="settings-picker" htmlFor="settings-section">Seção
                <select id="settings-section" value={phoneSection} onChange={event => pickSection(event.target.value)}>
                  {SECTION_GROUPS.map(group => (
                    <optgroup key={group.label} label={group.label}>
                      {group.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
            <div className="settings-layout">
              <nav className="settings-nav" aria-label="Seções de configuração">
                {NAV.map(item => "group" in item
                  ? <span key={item.group} className="nav-group">{item.group}</span>
                  : <a key={item.href} href={`#${item.href}`} className={item.href === activeSection ? "is-active" : undefined}>{item.label}</a>)}
              </nav>

              <div className="settings-content">
                <section id="workspace-settings" className="settings-card">
                  <h2>Aparência e instruções</h2>
                  <p>A preferência é salva na sua conta e aplicada nas sessões, conversas e configurações.</p>
                  <ChoiceSelect id="app-theme" label="Skin da interface" value={appTheme} onChange={changeTheme} groups={[{ choices: THEME_OPTIONS.map(([value, label]) => ({ value, label })) }]} />
                  <ChoiceSelect id="permission-mode" label="Modo de permissão do agente" value={permissionMode} onChange={setPermissionMode} groups={[{ choices: PERMISSION_MODES }]} />
                  {permissionMode === "auto" && (
                    <div id="auto-mode-settings" className="grid gap-2">
                      <small id="auto-mode-help">
                        Modo opt-in: o servidor classifica cada pedido de permissão antes de responder ao agente. Comandos destrutivos são negados e comandos locais seguros de leitura/teste/lint são permitidos sem consulta; na dúvida, a decisão é <strong>perguntar (fail-closed)</strong> e o pedido fica aguardando sua aprovação manual. Toda decisão (allow, deny ou ask) é registrada na auditoria da conta.
                      </small>
                      <label htmlFor="auto-permission-model">Modelo do classificador (opcional)</label>
                      <input id="auto-permission-model" type="text" maxLength={240} placeholder="Padrão do OpenCode (ex.: litellm/<modelo>)" value={autoPermissionModel} onChange={event => setAutoPermissionModel(event.target.value)} />
                      <small>Opcional: use <code>{"<provedor>/<modelo>"}</code> de um provedor configurado; se ficar vazio, o modelo padrão da conta é usado. Sem modelo ou provedor configurado, o modo automático pergunta sempre.</small>
                    </div>
                  )}
                  <small>Vale para sessões novas ou retomadas. Regras próprias em “permissions” na configuração avançada continuam prevalecendo.</small>
                  <label htmlFor="global-instructions">Instruções globais</label>
                  <textarea id="global-instructions" rows={7} placeholder="Preferências aplicadas a todas as sessões" value={globalInstructions} onChange={event => setGlobalInstructions(event.target.value)} />
                  <ChoiceSelect id="opencode-theme" label="Tema da TUI OpenCode" value={ocTheme} onChange={setOcTheme} emptyLabel="Padrão do OpenCode" groups={OPENCODE_THEMES}
                    customLabel="Outro tema (arquivo personalizado)…" customProps={{ maxLength: 80, placeholder: "nome do tema" }} />
                  <small>Essas opções valem para sessões novas ou retomadas; as sessões em execução continuam com a configuração carregada.</small>
                </section>

                <LspSection value={lsp} onChange={setLsp} />

                <AgentsSection config={agents} onChange={setAgents} />

                <AgentTemplatesSection config={agents} onChange={setAgents} />

                <section id="commands-settings" className="settings-card">
                  <div className="quota-header"><h2>Comandos slash</h2><button id="add-command" type="button" className="button ghost small" onClick={() => setCommands(list => [...list, newEntry(list)])}><Icon name="plus" />Adicionar comando</button></div>
                  <p>Crie comandos como <code>/review</code> com um template de prompt e argumentos.</p>
                  <div id="command-list"><EntryList entries={commands} onChange={setCommands} /></div>
                </section>

                <PromptTemplatesSection />

                <SkillsSection value={skills} setValue={setSkills} />

                <MemoriesSection />

                <PluginsSection plugins={plugins} setPlugins={setPlugins} hook={hook} setHook={setHook} clearHook={clearHook} setClearHook={setClearHook}
                  hookStatus={hookStatus} setHookStatus={setHookStatus} presets={HOOK_PRESETS} />

                <McpSection servers={mcpServers} setServers={setMcpServers} builtin={builtin} onToggle={toggleBuiltin} />

                <LanesSection />

                <GoalsSection />

                <RoutinesSection />

                <TokenBudgetSection />

                <section id="github-settings" className="settings-card">
                  <h2>GitHub</h2>
                  <p id="github-status" className={`provider-status${view.github.app?.connected || view.github.configured ? " is-ok" : ""}`}>{view.github.app?.connected ? "Conectado pelo GitHub App" : view.github.configured ? "Token GitHub configurado" : "Sem token GitHub configurado"}</p>
                  {view.github.app?.available && (
                    <p><a id="connect-github" className="button primary small" href="/auth/github-app">{view.github.app.connected ? "Reconectar GitHub" : "Conectar GitHub"}</a>
                      <small> Escolha no GitHub quais repositórios o Harness pode acessar; o token expira sozinho e é renovado automaticamente.</small></p>
                  )}
                  <label htmlFor="github-token">Personal access token</label>
                  <input id="github-token" type="password" autoComplete="new-password" maxLength={4096} placeholder="Deixe em branco para manter o token salvo" value={githubToken} onChange={event => setGithubToken(event.target.value)} />
                  <label className="check-row"><input id="clear-github" type="checkbox" checked={clearGithub} onChange={event => setClearGithub(event.target.checked)} /> Remover o token salvo</label>
                  <small>Use fine-grained PAT com acesso aos repositórios necessários e permissões Contents: read/write, Pull requests: read/write, Checks: read e Actions: read (logs do CI). O token é cifrado no PostgreSQL e montado no executor e no init container apenas quando o clone o exige.</small>
                </section>

                <section id="gitlab-settings" className="settings-card">
                  <h2>GitLab</h2>
                  <p id="gitlab-status" className={`provider-status${view.gitlab.configured ? " is-ok" : ""}`}>{view.gitlab.configured ? "Token GitLab configurado" : "Sem token GitLab configurado"}</p>
                  <ChoiceSelect id="gitlab-url" label="Domínio GitLab" value={gitlabUrl} onChange={setGitlabUrl} emptyLabel="GitLab.com" groups={[]}
                    customLabel="Instância própria (self-hosted)…" customProps={{ type: "url", inputMode: "url", placeholder: "https://gitlab.exemplo.com" }} />
                  <label htmlFor="gitlab-token">Personal access token</label>
                  <input id="gitlab-token" type="password" autoComplete="new-password" maxLength={4096} placeholder="Deixe em branco para manter o token salvo" value={gitlabToken} onChange={event => setGitlabToken(event.target.value)} />
                  <label className="check-row"><input id="clear-gitlab" type="checkbox" checked={clearGitlab} onChange={event => setClearGitlab(event.target.checked)} /> Remover o token salvo</label>
                  <small>Use um token com api e read_repository/write_repository. O domínio aceita GitLab.com ou uma instância self-hosted HTTPS. O token é cifrado no PostgreSQL e só é enviado ao init container durante o clone.</small>
                </section>

                <section id="go-settings" className="settings-card">
                  <h2>OpenCode Go</h2>
                  <p id="go-status" className={`provider-status${view.opencodeGo.configured ? " is-ok" : ""}`}>{view.opencodeGo.configured ? "Chave configurada" : "Sem chave configurada"}</p>
                  <label htmlFor="go-key">API key OpenCode Go</label>
                  <input id="go-key" type="password" autoComplete="new-password" maxLength={4096} placeholder="Deixe em branco para manter a chave salva" value={goKey} onChange={event => setGoKey(event.target.value)} />
                  <label className="check-row"><input id="clear-go" type="checkbox" checked={clearGo} onChange={event => setClearGo(event.target.checked)} /> Remover a chave salva</label>
                </section>

                <GoUsage configured={view.opencodeGo.configured} nonce={usageNonce} />

                <section id="litellm-settings" className="settings-card">
                  <h2>LiteLLM ou OpenAI-compatible</h2>
                  <label htmlFor="litellm-url">URL base</label>
                  <input id="litellm-url" type="url" inputMode="url" placeholder="https://llm.exemplo.com ou http://litellm.namespace.svc:4000" value={liteUrl} onChange={event => setLiteUrl(event.target.value)} />
                  <label htmlFor="litellm-key">API key</label>
                  <input id="litellm-key" type="password" autoComplete="new-password" maxLength={4096} placeholder="Deixe em branco para manter a chave salva" value={liteKey} onChange={event => setLiteKey(event.target.value)} />
                  <label className="check-row"><input id="clear-litellm" type="checkbox" checked={clearLite} onChange={event => setClearLite(event.target.checked)} /> Remover a chave salva</label>
                  <div className="model-label">
                    <label htmlFor="litellm-model-add">Modelos disponíveis nas sessões</label>
                    <button id="discover-models" type="button" className="button ghost small" disabled={discovering} onClick={() => void discover()}><Icon name="refresh-cw" />Buscar no LiteLLM</button>
                  </div>
                  <ModelChecklist value={models} onChange={setModels} discovered={discovered} />
                  <p id="litellm-status" className={`provider-status${!liteMessage && view.litellm.configured ? " is-ok" : ""}`}>{liteMessage || (view.litellm.configured ? "Chave e URL configuradas" : "Configure URL e chave para usar o LiteLLM")}</p>
                </section>

                <CustomProvidersSection providers={customProviders} onChange={list => {
                  setCustomProviders(list);
                  if (defaultModel) {
                    const providerId = defaultModel.slice(0, defaultModel.indexOf("/"));
                    if (providerId && providerId !== "litellm" && providerId !== "opencode-go" && !list.some(provider => provider.id === providerId)) setDefaultModel("");
                  }
                }} />

                <DefaultModelSection value={defaultModel} onChange={setDefaultModel} litellmModels={[...new Set(models.split(/[\n,]+/).map(value => value.trim()).filter(Boolean))]} customProviders={customProviders} />

                <RepositoryDefaultsSection litellmModels={[...new Set(models.split(/[\n,]+/).map(value => value.trim()).filter(Boolean))]} customProviders={customProviders} />

                <NotificationsSection
                  value={telegram}
                  chatId={telegramChatId}
                  enabled={telegramEnabled}
                  token={telegramToken}
                  clearToken={clearTelegram}
                  onToken={setTelegramToken}
                  onChatId={setTelegramChatId}
                  onEnabled={setTelegramEnabled}
                  onClear={setClearTelegram}
                />

                <details id="advanced-settings" className="settings-card">
                  <summary>Configuração avançada OpenCode (JSON)</summary>
                  <p>Use para opções que não aparecem nos editores acima. Agentes, comandos, skills, plugins, tema e MCPs são sincronizados com os campos visuais ao salvar.</p>
                  <label htmlFor="opencode-config">opencode.json</label>
                  <textarea id="opencode-config" rows={14} spellCheck={false} autoCapitalize="off" autoComplete="off" value={rawConfig} onChange={event => setRawConfig(event.target.value)} />
                  <button id="import-advanced" type="button" className="button ghost small" onClick={importAdvanced}><Icon name="refresh-cw" />Importar campos visuais deste JSON</button>
                  <small>Segredos devem usar referências como <code>{"{env:MINHA_VARIAVEL}"}</code> ou <code>{"{file:~/.secrets/chave}"}</code>.</small>
                </details>

                <OpenCodeDoctor />

                <p className="settings-footnote">As chaves são cifradas no PostgreSQL e injetadas em Secrets isolados por sessão.</p>
              </div>
            </div>
          </form>
        )}
      </div>
    </Shell>
  );
}
import { PERMISSION_MODES } from "../app/permission-modes";
