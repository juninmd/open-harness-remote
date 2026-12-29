import { Fragment, useEffect, useState } from "react";
import type { Session } from "../../../server/sessions";
import { errorMessage, postJson } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { groupByFavorites } from "../../app/favorites";
import { Icon } from "../../app/Icon";
import { splitModel, useModelOptions } from "../../app/models";
import { useFavoriteModels } from "../../app/useFavoriteModels";
import { formatNumber, repoLabel } from "../../app/format";
import { formatCompact, contextPercent, breakdownEntries } from "../../app/context-usage";
import { AcceptanceCriteriaPanel } from "./AcceptanceCriteriaPanel";
import { TodoPanel } from "./TodoPanel";
import type { Todo } from "./todos";
import { permissionModeMeta, type PermissionMode } from "../../app/permission-modes";
import { stateMetaLabel, type ContextUsage } from "./types";

type Props = {
  open: boolean;
  session: Session | undefined;
  sessionId: string;
  model: string | null;
  permissionMode?: PermissionMode;
  context: ContextUsage | null;
  diffCount: number | null;
  todos?: Todo[];
  onClose: () => void;
  onModelChanged: (model: string) => void;
  onError: (message: string) => void;
};

export function Inspector({ open, session, sessionId, model, permissionMode, context, diffCount, todos = [], onClose, onModelChanged, onError }: Props) {
  const [requested, setRequested] = useState(false);

  useEffect(() => { if (open) setRequested(true); }, [open]);
  const models = useModelOptions(requested && Boolean(sessionId));

  const { favorites } = useFavoriteModels();
  const options = [...new Set([...models.values, ...(model ? [model] : [])])];
  const { starred, rest } = groupByFavorites(options, favorites);
  const selectValue = model ?? models.defaultModel ?? "";

  async function change(value: string) {
    const target = splitModel(value);
    if (!sessionId || !target) return;
    try {
      await postJson(`/api/sessions/${sessionId}/model`, target);
      onModelChanged(value);
      onError("");
    } catch (failure) {
      onError(errorMessage(failure, "Não foi possível trocar o modelo."));
    }
  }

  const groups: { title: string; rows: [string, string][] }[] = session
    ? [
        {
          title: "Ambiente",
          rows: [
            ["Repositório", session.repository_url ? repoLabel(session.repository_url) : "Workspace efêmero"],
            ["Branch de trabalho", session.work_branch ?? "—"],
            ["Pull request", session.github_pr_url ? `#${session.github_pr_number}` : "—"],
          ],
        },
        {
          title: "Sessão",
          rows: [
            ["Estado", stateMetaLabel(session.state)],
            ["Modelo", model ?? "—"],
            ["Permissão", permissionMode ? permissionModeMeta(permissionMode).label : "—"],
            ["Última atividade", session.last_activity_at ? new Date(session.last_activity_at).toLocaleString("pt-BR") : "—"],
            ["Último resume", session.last_resumed_at ? new Date(session.last_resumed_at).toLocaleString("pt-BR") : "—"],
          ],
        },
        {
          title: "Contexto",
          rows: [
            ["Tamanho", context?.limit ? `${formatNumber(context.limit)} tokens` : "—"],
            ["Usado", context ? `${formatNumber(context.used)} tokens${context.limit ? ` · ${contextPercent(context.used, context.limit)}%` : ""}` : "—"],
            ["Restante", context?.remaining != null ? `${formatNumber(context.remaining)} tokens` : "—"],
            ...breakdownEntries(context?.breakdown).map(({ label, value }) => [label, `${formatCompact(value)} tokens`] as [string, string]),
          ],
        },
        {
          title: "Revisão",
          rows: [["Arquivos no diff", diffCount === null ? "—" : String(diffCount)]],
        },
      ]
    : [{ title: "Sessão", rows: [["Sessão", "Carregando…"]] }];

  return (
    <aside id="inspector" className="inspector" aria-label="Inspector da sessão" hidden={!open}>
      <div className="inspector-heading">
        <h2>Contexto</h2>
        <button id="inspector-close" type="button" className="icon-button" aria-label="Fechar inspector" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div id="inspector-fields" className="inspector-fields">
        <TodoPanel todos={todos} />
        <AcceptanceCriteriaPanel sessionId={session?.id === sessionId ? sessionId : ""} onError={onError} />
        {groups.map(group => (
          <section key={group.title} className="inspector-section">
            <h3>{group.title}</h3>
            <dl>
              {group.rows.map(([label, value]) => (
                <Fragment key={label}>
                  <dt>{label}</dt>
                  <dd>{value || "—"}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <section className="inspector-section inspector-model">
        <h3>Modelo desta conversa</h3>
        <ChoiceSelect id="inspector-model" label="Modelo desta conversa" hideLabel value={options.length ? selectValue : ""}
          placeholder={!models.loaded ? "Carregando modelos…" : options.length === 0 ? "Nenhum modelo configurado em Providers" : "Buscar modelo"}
          groups={[
            ...(starred.length ? [{ label: "Favoritos", choices: starred.map(value => ({ value })) }] : []),
            ...(rest.length ? [{ label: starred.length ? "Todos os modelos" : "Modelos", quiet: true, choices: rest.map(value => ({ value })) }] : []),
          ]}
          onChange={value => { if (value) void change(value); }} />
        <small className="muted">Trocar o modelo vale para as próximas respostas desta sessão. Os modelos vêm da configuração de providers (LiteLLM/modelo padrão).</small>
      </section>
    </aside>
  );
}
