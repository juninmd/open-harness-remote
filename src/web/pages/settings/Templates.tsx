import { plural } from "../../app/format";
import { useCallback, useEffect, useState } from "react";
import type { AgentTemplate } from "../../../server/agent-templates";
import type { PromptTemplate } from "../../../server/prompt-templates";
import { api, errorMessage, postJson } from "../../app/api";
import { Icon } from "../../app/Icon";
import type { AgentConfig } from "./Agents";

function templateAgent(existing: AgentConfig[string] | undefined, template: AgentTemplate): AgentConfig[string] {
  return {
    ...existing,
    description: template.description,
    mode: typeof existing?.mode === "string" && existing.mode ? existing.mode : "subagent",
    prompt: template.instructions,
  };
}

/** Curated agent templates that drop an OpenCode agent definition into the account config. */
export function AgentTemplatesSection({ config, onChange }: { config: AgentConfig; onChange: (config: AgentConfig) => void }) {
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ templates: AgentTemplate[] }>("/api/settings/agent-templates");
      setTemplates(result.templates);
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar os templates de agentes."));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const apply = (template: AgentTemplate) => {
    onChange({ ...config, [template.slug]: templateAgent(config[template.slug], template) });
    setStatus(`Agente “${template.slug}” preparado com o template ${template.name}. Salve a configuração para aplicar.`);
    setError("");
  };

  return (
    <section id="templates-settings" className="settings-card">
      <div className="quota-header">
        <h2>Templates de agentes</h2>
        <button type="button" className="button ghost small" disabled={busy} onClick={() => void load()}><Icon name="refresh-cw" />Atualizar</button>
      </div>
      <p>Adicione um agente especializado ao OpenCode a partir de instruções curadas. O prompt fica salvo na sua configuração de agentes e pode ser ajustado no JSON avançado.</p>
      <p id="agent-templates-status" className="provider-status" role={error ? "alert" : "status"}>{error || status}</p>
      <div id="agent-templates-list" className="catalog-list">
        {templates.map(template => {
          const applied = typeof config[template.slug]?.prompt === "string" && config[template.slug]?.prompt === template.instructions;
          const open = expanded.has(template.slug);
          return (
            <article key={template.slug} className="catalog-item">
              <div>
                <strong>{template.name}</strong>
                <small>{template.description}</small>
                <small className="catalog-meta">{`${template.slug}${template.category ? ` · ${template.category}` : ""}${template.skills.length ? ` · ${plural(template.skills.length, "skill sugerida", "skills sugeridas")}` : ""}`}</small>
              </div>
              <div className="catalog-actions">
                <button type="button" className="quiet" disabled={applied} onClick={() => apply(template)}>
                  {applied ? "Adicionado" : "Usar template"}
                </button>
                <button type="button" className="quiet" aria-expanded={open} onClick={() => setExpanded(current => {
                  const next = new Set(current);
                  if (next.has(template.slug)) next.delete(template.slug); else next.add(template.slug);
                  return next;
                })}>{open ? "Ocultar" : "Ver instruções"}</button>
              </div>
              {open && <pre className="template-preview">{template.instructions}</pre>}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** CRUD for saved prompt snippets, usable with the built-in read-only prompts as a base. */
export function PromptTemplatesSection() {
  const [items, setItems] = useState<PromptTemplate[]>([]);
  const [editing, setEditing] = useState<string>();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api<{ prompts: PromptTemplate[] }>("/api/prompts", { cache: "no-store" });
      setItems(result.prompts);
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível carregar os prompts salvos."));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const reset = () => {
    setEditing(undefined);
    setTitle(""); setDescription(""); setContent(""); setCategory("");
  };

  const edit = (item: PromptTemplate) => {
    if (item.builtin) {
      setEditing(undefined);
      setTitle(item.title);
      setDescription(item.description);
      setContent(item.content);
      setCategory(item.category);
      setStatus("Prompt embutido copiado para o formulário; salve como um novo prompt.");
      return;
    }
    setEditing(item.id);
    setTitle(item.title);
    setDescription(item.description);
    setContent(item.content);
    setCategory(item.category);
    setStatus(`Editando “${item.title}”.`);
  };

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const body = { title, description, content, category };
      if (editing) await api<{ prompt: PromptTemplate }>(`/api/prompts/${encodeURIComponent(editing)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      else await postJson<{ prompt: PromptTemplate }>("/api/prompts", body);
      setStatus(editing ? "Prompt atualizado." : "Prompt salvo.");
      reset();
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível salvar o prompt."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: PromptTemplate) => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/prompts/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      if (editing === item.id) reset();
      setStatus(`Prompt “${item.title}” removido.`);
      await load();
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível remover o prompt."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="prompts-settings" className="settings-card">
      <h2>Prompts salvos</h2>
      <p>Guarde instruções reutilizáveis para copiar na conversa ou transformar em comando. Prompts embutidos são somente leitura e podem ser duplicados no formulário.</p>
      <p id="prompts-status" className="provider-status" role={error ? "alert" : "status"}>{error || status}</p>
      <div id="prompt-templates-list" className="catalog-list">
        {items.map(item => (
          <article key={item.id} className="catalog-item">
            <div>
              <strong>{item.title}</strong>
              <small>{item.description || "Sem descrição."}</small>
              <small className="catalog-meta">{`${item.builtin ? "Embutido" : "Salvo"}${item.category ? ` · ${item.category}` : ""} · ${item.content.length} caracteres`}</small>
            </div>
            <div className="catalog-actions">
              <button type="button" className="quiet" disabled={busy} onClick={() => edit(item)}>{item.builtin ? "Copiar" : "Editar"}</button>
              {!item.builtin && <button type="button" className="quiet" disabled={busy} onClick={() => void remove(item)}>Remover</button>}
            </div>
          </article>
        ))}
      </div>
      <div className="editor-grid">
        <label className="editor-field">
          Título do prompt
          <input id="prompt-title" maxLength={100} value={title} onChange={event => setTitle(event.target.value)} />
        </label>
        <label className="editor-field">
          Categoria
          <input id="prompt-category" maxLength={50} value={category} onChange={event => setCategory(event.target.value)} />
        </label>
      </div>
      <label htmlFor="prompt-description">Descrição</label>
      <input id="prompt-description" maxLength={300} value={description} onChange={event => setDescription(event.target.value)} />
      <label htmlFor="prompt-content">Conteúdo do prompt</label>
      <textarea id="prompt-content" rows={5} maxLength={20000} value={content} onChange={event => setContent(event.target.value)} />
      <div className="catalog-search">
        <button id="prompt-save" type="button" className="button primary small" disabled={busy || !title.trim() || !content.trim()} onClick={() => void save()}>
          <Icon name="check" />{editing ? "Salvar alterações" : "Salvar prompt"}
        </button>
        {editing && <button type="button" className="button ghost small" disabled={busy} onClick={reset}>Cancelar edição</button>}
      </div>
    </section>
  );
}
