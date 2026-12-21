import { plural } from "../../app/format";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentMemory, MemoryScope } from "../../../server/memories";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { Icon } from "../../app/Icon";
import { api, errorMessage } from "../../app/api";

type ScopeFilter = "all" | MemoryScope;

const SCOPE_LABEL: Record<MemoryScope, string> = { global: "Global", repository: "Repositório" };
const FILTERS: { value: ScopeFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "global", label: "Globais" },
  { value: "repository", label: "Repositório" },
];

const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Owner-scoped agent memories managed separately from provider settings. */
export function MemoriesSection() {
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [scope, setScope] = useState<MemoryScope>("global");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api<{ memories?: AgentMemory[] }>("/api/memories");
      setMemories(result.memories ?? []);
      setFailure("");
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível carregar as memórias."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const resetEditor = () => {
    setEditingId(null);
    setScope("global");
    setRepositoryUrl("");
    setTitle("");
    setContent("");
    setActive(true);
  };

  const openCreate = () => {
    resetEditor();
    setEditorOpen(true);
    setStatus("");
    setFailure("");
  };

  const openEdit = (memory: AgentMemory) => {
    setEditingId(memory.id);
    setScope(memory.scope);
    setRepositoryUrl(memory.repository_url ?? "");
    setTitle(memory.title);
    setContent(memory.content);
    setActive(memory.active);
    setEditorOpen(true);
    setStatus("");
    setFailure("");
  };

  async function save() {
    setBusy(true);
    setFailure("");
    setStatus("");
    const payload = {
      scope,
      repositoryUrl: scope === "repository" ? repositoryUrl.trim() : null,
      title: title.trim(),
      content: content.trim(),
      active,
    };
    try {
      if (editingId) {
        await api<{ memory: AgentMemory }>(`/api/memories/${encodeURIComponent(editingId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        setStatus("Memória atualizada.");
      } else {
        await api<{ memory: AgentMemory }>("/api/memories", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        setStatus("Memória criada.");
      }
      setEditorOpen(false);
      resetEditor();
      await load();
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível salvar a memória."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(memory: AgentMemory) {
    if (!window.confirm(`Excluir a memória “${memory.title}”?`)) return;
    setBusy(true);
    setFailure("");
    setStatus("");
    try {
      await api(`/api/memories/${encodeURIComponent(memory.id)}`, { method: "DELETE" });
      setStatus("Memória excluída.");
      if (editingId === memory.id) { setEditorOpen(false); resetEditor(); }
      await load();
    } catch (cause) {
      setFailure(errorMessage(cause, "Não foi possível excluir a memória."));
    } finally {
      setBusy(false);
    }
  }

  const visible = useMemo(() => {
    const tokens = normalize(query).split(/\s+/).filter(Boolean);
    return memories.filter(memory => {
      if (scopeFilter !== "all" && memory.scope !== scopeFilter) return false;
      if (!tokens.length) return true;
      const haystack = normalize(`${memory.title} ${memory.content} ${memory.repository_url ?? ""}`);
      return tokens.every(token => haystack.includes(token));
    });
  }, [memories, query, scopeFilter]);

  return (
    <section id="memories-settings" className="settings-card memories-card" aria-labelledby="memories-title">
      <div className="quota-header">
        <div>
          <h2 id="memories-title">Memória do agente</h2>
          <p>Fatos duráveis da sua conta, opcionais, injetados nas instruções ao iniciar ou retomar sessões.</p>
        </div>
        <button id="memory-new" type="button" className="button ghost small" disabled={busy} onClick={openCreate}>
          <Icon name="plus" /><span className="button-label">Nova memória</span>
        </button>
      </div>
      <p id="memory-status" className="provider-status" role="status">
        {loading ? "Carregando memórias…" : failure ? failure : status || `${plural(memories.length, "memória salva", "memórias salvas")} · ${plural(memories.filter(item => item.active).length, "ativa", "ativas")}.`}
      </p>
      {editorOpen && (
        <div className="memory-editor" role="group" aria-label={editingId ? "Editar memória" : "Nova memória"}>
          <ChoiceSelect
            id="memory-scope"
            label="Escopo"
            value={scope}
            onChange={value => setScope(value === "repository" ? "repository" : "global")}
            groups={[{ choices: [
              { value: "global", label: "Global (todas as sessões)" },
              { value: "repository", label: "Por repositório" },
            ] }]}
          />
          {scope === "repository" && (
            <div className="field">
              <label htmlFor="memory-repository">Repositório</label>
              <input
                id="memory-repository"
                type="url"
                inputMode="url"
                maxLength={512}
                placeholder="https://github.com/org/repo.git"
                value={repositoryUrl}
                onChange={event => setRepositoryUrl(event.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="memory-title">Título</label>
            <input id="memory-title" type="text" maxLength={120} placeholder="Ex.: convenções deste repositório" value={title} onChange={event => setTitle(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="memory-content">Conteúdo</label>
            <textarea id="memory-content" rows={4} maxLength={8000} placeholder="O que o agente deve lembrar nas próximas sessões?" value={content} onChange={event => setContent(event.target.value)} />
          </div>
          <label className="check-row">
            <input id="memory-active" type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />
            Ativa (injetada nas novas sessões e ao retomar)
          </label>
          <div className="memory-editor-actions">
            <button id="memory-save" type="button" className="button primary small" disabled={busy || !title.trim() || !content.trim()} onClick={() => void save()}>
              <Icon name="check" /><span className="button-label">{editingId ? "Salvar alterações" : "Salvar memória"}</span>
            </button>
            <button id="memory-cancel" type="button" className="button ghost small" disabled={busy} onClick={() => { setEditorOpen(false); resetEditor(); }}>
              <span className="button-label">Cancelar</span>
            </button>
          </div>
          <small>Segredos conhecidos são redigidos automaticamente antes de salvar e ao injetar as instruções.</small>
        </div>
      )}
      <div className="memory-toolbar">
        <label className="memory-search" htmlFor="memory-search">
          <Icon name="search" />
          <input id="memory-search" type="search" placeholder="Buscar nas memórias" aria-label="Buscar nas memórias" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <div id="memory-scope-filter" className="segmented" role="group" aria-label="Filtrar memórias por escopo">
          {FILTERS.map(item => (
            <button key={item.value} type="button" data-memory-scope={item.value} aria-pressed={scopeFilter === item.value} onClick={() => setScopeFilter(item.value)}>
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <ul id="memory-list" className="memory-list" aria-label="Memórias do agente">
        {visible.map(memory => (
          <li key={memory.id} className={`memory-item${memory.active ? "" : " is-paused"}`} data-scope={memory.scope} data-memory-id={memory.id}>
            <div className="memory-copy">
              <div className="memory-head">
                <strong>{memory.title}</strong>
                <span className="memory-scope-tag">{SCOPE_LABEL[memory.scope]}</span>
                {!memory.active && <span className="memory-scope-tag">Pausada</span>}
              </div>
              {memory.scope === "repository" && memory.repository_url && <small className="memory-repo">{memory.repository_url}</small>}
              <p>{memory.content}</p>
            </div>
            <div className="memory-actions">
              <button type="button" className="button ghost small" aria-label={`Editar ${memory.title}`} disabled={busy} onClick={() => openEdit(memory)}>
                <Icon name="pencil" /><span className="button-label">Editar</span>
              </button>
              <button type="button" className="button danger small" aria-label={`Excluir ${memory.title}`} disabled={busy} onClick={() => void remove(memory)}>
                <Icon name="trash" /><span className="button-label">Excluir</span>
              </button>
            </div>
          </li>
        ))}
      </ul>
      {!loading && visible.length === 0 && (
        <p id="memory-empty" className="muted">
          {memories.length ? "Nenhuma memória combina com o filtro." : "Nenhuma memória salva. Crie a primeira para orientar suas próximas sessões."}
        </p>
      )}
    </section>
  );
}
