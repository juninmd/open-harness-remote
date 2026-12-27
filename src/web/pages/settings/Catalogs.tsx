import { plural } from "../../app/format";
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, errorMessage } from "../../app/api";
import { CompanyMcps, type CompanyCatalog } from "./CompanyMcps";
import { McpHealthCheck } from "./McpHealth";
import { Icon } from "../../app/Icon";
import { BUILTIN_MCPS, parsedObject, splitLines, useCatalogSearch, type BuiltinId, type BuiltinState } from "./helpers";

function CatalogCard({ title, description, meta, builtin, children }: { title: string; description: string; meta?: string; builtin?: boolean; children?: ReactNode }) {
  return (
    <article className={`catalog-item${builtin ? " catalog-builtin" : ""}`}>
      <div>
        <strong>{title}</strong>
        <small>{description}</small>
        {meta !== undefined && <small className="catalog-meta">{meta}</small>}
      </div>
      {children}
    </article>
  );
}

function SearchRow({ id, buttonId, placeholder, query, setQuery, busy, run }: {
  id: string; buttonId: string; placeholder: string; query: string; setQuery: (value: string) => void; busy: boolean; run: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); run(); }
  };
  return (
    <div className="catalog-search">
      <input id={id} type="search" maxLength={100} placeholder={placeholder} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={onKeyDown} />
      <button id={buttonId} type="button" className="button ghost small" disabled={busy} onClick={run}><Icon name="search" />Pesquisar</button>
    </div>
  );
}

function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

type McpServer = { name: string; title: string; description: string; version: string; repositoryUrl: string; websiteUrl: string; remotes: { url: string; requiresSecret: boolean }[] };

export function McpSection({ servers, setServers, builtin, onToggle }: {
  servers: string;
  setServers: (value: string) => void;
  builtin: BuiltinState;
  onToggle: (id: BuiltinId, enabled: boolean) => void;
}) {
  const catalog = useCatalogSearch<{ servers: McpServer[] }, McpServer>({
    minLength: 3,
    path: "/api/settings/catalog/mcps",
    loading: "Pesquisando no registro oficial MCP…",
    failure: "Não foi possível pesquisar servidores MCP.",
    select: result => result.servers.filter(server => server.remotes.length > 0),
    done: items => `${plural(items.length, "servidor remoto compatível", "servidores remotos compatíveis")}. Confira as permissões OAuth antes do primeiro uso.`,
  });
  const [company, setCompany] = useState<CompanyCatalog>({ policy: "open", items: [], configured: {} });
  const loadCompany = useCallback(async () => {
    try { setCompany(await api<CompanyCatalog>("/api/mcp/catalog", { cache: "no-store" })); } catch { /* the registry search still works without the company list */ }
  }, []);
  useEffect(() => { void loadCompany(); }, [loadCompany]);
  const curated = company.policy === "curated";
  const add = (server: McpServer) => {
    const remote = server.remotes[0];
    if (!remote) return;
    try {
      const parsed = parsedObject(servers, "Servidores MCP");
      const baseName = `registry-${server.name.split(/[/.]/).filter(Boolean).at(-1)?.toLowerCase().replace(/[^a-z0-9_-]/g, "-") || "server"}`;
      let id = baseName;
      let suffix = 2;
      while (Object.hasOwn(parsed, id)) id = `${baseName}-${suffix++}`;
      parsed[id] = { type: "remote", url: remote.url };
      setServers(JSON.stringify(parsed, null, 2));
      catalog.markAdded(server.name);
    } catch (failure) {
      catalog.setStatus(errorMessage(failure));
    }
  };
  return (
    <section id="mcp-settings" className="settings-card">
      <h2>Marketplace de MCPs</h2>
      <p>Selecione integrações recomendadas ou pesquise no registro oficial MCP. Autenticação OAuth de GitHub e GitLab acontece no OpenCode da sessão depois de ativar o servidor.</p>
      <div id="builtin-mcps" className="catalog-list">
        {BUILTIN_MCPS.map(item => (
          <CatalogCard key={item.id} builtin title={item.title} description={item.description}>
            <label className="catalog-toggle">
              <input type="checkbox" data-mcp-builtin={item.id} aria-label={`Ativar ${item.title}`} checked={builtin[item.id]} onChange={event => onToggle(item.id, event.target.checked)} />
              Ativo
            </label>
          </CatalogCard>
        ))}
      </div>
      <CompanyMcps catalog={company} servers={servers} setServers={setServers} reload={loadCompany} />
      {!curated && <SearchRow id="mcp-search" buttonId="search-mcps" placeholder="Pesquisar servidores MCP" query={catalog.query} setQuery={catalog.setQuery} busy={catalog.busy} run={() => void catalog.run()} />}
      <p id="mcp-catalog-status" className="provider-status" role="status">{curated ? "" : catalog.status}</p>
      <div id="mcp-catalog" className="catalog-list">
        {(curated ? [] : catalog.items).map(server => {
          const remote = server.remotes[0]!;
          const sourceUrl = server.repositoryUrl || server.websiteUrl;
          const done = catalog.added.has(server.name);
          return (
            <CatalogCard key={server.name} title={server.title} description={server.description} meta={`${server.name} · v${server.version}${remote.requiresSecret ? " · requer credencial adicional" : " · HTTPS remoto"}`}>
              <button type="button" className="quiet" disabled={remote.requiresSecret || done} onClick={() => add(server)}>
                {done ? "Adicionado" : remote.requiresSecret ? "Requer credencial" : "Adicionar"}
              </button>
              {sourceUrl && <SourceLink href={sourceUrl}>{server.repositoryUrl ? "Repositório" : "Site"}</SourceLink>}
            </CatalogCard>
          );
        })}
      </div>
      <details>
        <summary>Servidores MCP personalizados</summary>
        <p>Configuração avançada para servidores locais ou remotos. Use referências <code>{"{env:VAR}"}</code> ou <code>{"{file:caminho}"}</code> para segredos.</p>
        <label htmlFor="mcp-servers">mcp.servers</label>
        <textarea id="mcp-servers" rows={10} spellCheck={false} autoCapitalize="off" autoComplete="off" value={servers} onChange={event => setServers(event.target.value)} />
      </details>
      <McpHealthCheck servers={servers} builtin={builtin} />
    </section>
  );
}

type Skill = { name: string; description: string; stars: number; repositoryUrl: string };

export function SkillsSection({ value, setValue }: { value: string; setValue: (value: string) => void }) {
  const catalog = useCatalogSearch<{ skills: Skill[] }, Skill>({
    minLength: 2,
    path: "/api/settings/catalog/skills",
    loading: "Pesquisando repositórios com os tópicos opencode-skills e agent-skills…",
    failure: "Não foi possível pesquisar skills.",
    select: result => result.skills,
    done: items => `${plural(items.length, "repositório encontrado", "repositórios encontrados")}. Skills orientam o agente: leia o código-fonte antes de adicionar.`,
  });
  const add = (skill: Skill) => {
    const current = splitLines(value);
    if (!current.includes(skill.repositoryUrl)) current.push(skill.repositoryUrl);
    setValue(current.join("\n"));
    catalog.markAdded(skill.repositoryUrl);
    catalog.setStatus("Repositório adicionado abaixo. Ele é clonado (público, sem credenciais) ao iniciar ou retomar a sessão; salve para aplicar.");
  };
  return (
    <section id="skills-settings" className="settings-card">
      <h2>Skills</h2>
      <p>Adicione um repositório GitHub público (clonado na sessão e fixado no primeiro clone), um diretório do workspace ou uma URL de catálogo HTTP. Em uma conversa, invoque pelo identificador com <code>@nome-da-skill</code>.</p>
      <SearchRow id="skill-search" buttonId="search-skills" placeholder="Pesquisar skills no GitHub" query={catalog.query} setQuery={catalog.setQuery} busy={catalog.busy} run={() => void catalog.run()} />
      <p id="skill-catalog-status" className="provider-status" role="status">{catalog.status}</p>
      <div id="skill-catalog" className="catalog-list">
        {catalog.items.map(skill => (
          <CatalogCard key={skill.repositoryUrl} title={skill.name} description={skill.description} meta={`★ ${skill.stars} · GitHub`}>
            <SourceLink href={skill.repositoryUrl}>Código-fonte</SourceLink>
            <button type="button" className="quiet" disabled={catalog.added.has(skill.repositoryUrl)} onClick={() => add(skill)}>
              {catalog.added.has(skill.repositoryUrl) ? "Adicionado" : "Adicionar repositório"}
            </button>
          </CatalogCard>
        ))}
      </div>
      <label htmlFor="skills-list">Um repositório GitHub, pasta ou URL de catálogo por linha</label>
      <textarea id="skills-list" rows={5} placeholder={"https://github.com/owner/repo\n.opencode/skills\nhttps://exemplo.com/.well-known/skills/"} value={value} onChange={event => setValue(event.target.value)} />
    </section>
  );
}

type Plugin = { name: string; version: string; description: string; publisher: string; weeklyDownloads: number; repositoryUrl: string };

export function PluginsSection({ plugins, setPlugins, hook, setHook, clearHook, setClearHook, hookStatus, setHookStatus, presets }: {
  plugins: string;
  setPlugins: (value: string) => void;
  hook: string;
  setHook: (value: string) => void;
  clearHook: boolean;
  setClearHook: (value: boolean) => void;
  hookStatus: string;
  setHookStatus: (value: string) => void;
  presets: { guard: string; audit: string };
}) {
  const catalog = useCatalogSearch<{ plugins: Plugin[] }, Plugin>({
    minLength: 2,
    path: "/api/settings/catalog/plugins",
    loading: "Pesquisando pacotes npm com a palavra-chave opencode-plugin…",
    failure: "Não foi possível pesquisar plugins.",
    select: result => result.plugins,
    done: items => `${plural(items.length, "pacote encontrado", "pacotes encontrados")}. O catálogo npm não audita segurança nem manutenção.`,
  });
  const add = (plugin: Plugin) => {
    const packageId = `${plugin.name}@${plugin.version}`;
    const current = splitLines(plugins);
    if (!current.includes(packageId)) current.push(packageId);
    setPlugins(current.join("\n"));
    catalog.markAdded(packageId);
  };
  const preset = (text: string, status: string) => { setHook(text); setClearHook(false); setHookStatus(status); };
  return (
    <section id="extensions-settings" className="settings-card">
      <h2>Marketplace de plugins</h2>
      <p>Pesquise pacotes npm e adicione uma versão fixada, ou informe um pacote, caminho local ou repositório Git compatível com OpenCode. Plugins executam código no servidor OpenCode da sessão; confira o publicador e o código-fonte antes de instalar.</p>
      <SearchRow id="plugin-search" buttonId="search-plugins" placeholder="Pesquisar plugins OpenCode" query={catalog.query} setQuery={catalog.setQuery} busy={catalog.busy} run={() => void catalog.run()} />
      <p id="plugin-catalog-status" className="provider-status" role="status">{catalog.status}</p>
      <div id="plugin-catalog" className="catalog-list">
        {catalog.items.map(plugin => {
          const packageId = `${plugin.name}@${plugin.version}`;
          return (
            <CatalogCard key={packageId} title={plugin.name} description={plugin.description} meta={`v${plugin.version} · publicador ${plugin.publisher} · ${plugin.weeklyDownloads.toLocaleString("pt-BR")} downloads/semana`}>
              {plugin.repositoryUrl && <SourceLink href={plugin.repositoryUrl}>Código-fonte</SourceLink>}
              <button type="button" className="quiet" disabled={catalog.added.has(packageId)} onClick={() => add(plugin)}>
                {catalog.added.has(packageId) ? "Adicionado" : "Instalar versão fixada"}
              </button>
            </CatalogCard>
          );
        })}
      </div>
      <label htmlFor="plugins-list">Pacotes ou referências de plugin (um por linha)</label>
      <textarea id="plugins-list" rows={5} placeholder="opencode-plugin-exemplo@1.2.3" value={plugins} onChange={event => setPlugins(event.target.value)} />
      <p><strong>Hooks</strong> são registrados pelos plugins. Adicione aqui um plugin que implemente o hook desejado; o OpenCode carrega os plugins no início da sessão.</p>
      <label htmlFor="hook-plugin">Plugin de hooks (TypeScript)</label>
      <textarea id="hook-plugin" rows={9} spellCheck={false} placeholder={'export const HarnessHooks = async () => ({ "tool.execute.before": async (input: any) => { /* ... */ } })'} value={hook} onChange={event => setHook(event.target.value)} />
      <div className="catalog-search">
        <button id="hook-preset-guard" type="button" className="button ghost small" onClick={() => preset(presets.guard, "Preset de proteção carregado. Salve para aplicar.")}>Preset: bloquear .env/segredos</button>
        <button id="hook-preset-audit" type="button" className="button ghost small" onClick={() => preset(presets.audit, "Preset de auditoria carregado. Salve para aplicar.")}>Preset: auditar comandos</button>
        <button id="hook-preset-clear" type="button" className="button ghost small" onClick={() => { setHook(""); setClearHook(true); setHookStatus("Hooks serão removidos ao salvar."); }}>Limpar hooks</button>
      </div>
      <p id="hook-plugin-status" className="provider-status" role="status">{hookStatus}</p>
      <label className="check-row"><input id="clear-hook-plugin" type="checkbox" checked={clearHook} onChange={event => setClearHook(event.target.checked)} /> Remover o plugin de hooks salvo</label>
      <small>O plugin é gravado em <code>~/.config/opencode/plugins/harness-hooks.ts</code> no executor de cada sessão nova ou retomada. Ele executa código com as permissões do OpenCode — revise antes de ativar.</small>
    </section>
  );
}
