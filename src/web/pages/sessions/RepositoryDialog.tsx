import { Spinner } from "@juninmd/sonido";
import type { Session } from "../../../server/sessions";
import { Icon } from "../../app/Icon";
import { PickerDialog } from "../../app/PickerDialog";
import { PICKER_EMPTY, PICKER_ITEM, PICKER_NEW, PICKER_ROW } from "../../app/ui";
import { filterChoices, findReusable, type RepositoryChoice } from "../../app/repositories";

/** Modal repository search: last-used first, a tap opens (or creates) its workspace. */
export function RepositoryDialog({ open, onOpenChange, choices, loaded, status, sessions, busy, full, opening, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  choices: RepositoryChoice[];
  loaded: boolean;
  status: string;
  sessions: Session[];
  busy: boolean;
  full: boolean;
  opening: string;
  onPick: (choice: RepositoryChoice | undefined, forceNew?: boolean) => void;
}) {
  const pick = (choice: RepositoryChoice | undefined, forceNew = false) => { onOpenChange(false); onPick(choice, forceNew); };
  return (
    <PickerDialog open={open} onOpenChange={onOpenChange} title="Escolher repositório" label="Buscar repositório" placeholder="Buscar repositório" searchId="repository-search" listId="repository-list"
      onSubmit={query => { const [only, ...rest] = filterChoices(choices, query); if (only && !rest.length) pick(only); }}>
      {query => {
        const shown = filterChoices(choices, query);
        return (
          <>
            {!query && (
              <li>
                <button type="button" className={PICKER_ROW} disabled={busy || full} onClick={() => pick(undefined)}>
                  <span><strong>Sem repositório</strong><small>workspace vazio</small></span>
                  {opening === "none" && <Spinner size={16} label="Abrindo" />}
                </button>
              </li>
            )}
            {!loaded && <li className={PICKER_EMPTY}><Spinner size={16} label="Carregando repositórios" /> Carregando repositórios…</li>}
            {loaded && !shown.length && <li className={PICKER_EMPTY}>{query ? `Nenhum repositório corresponde a “${query}”.` : status}</li>}
            {shown.map(choice => {
              const existing = findReusable(sessions, choice);
              return (
                <li key={choice.value} className={PICKER_ITEM}>
                  <button type="button" className={PICKER_ROW} disabled={busy || (!existing && full)} onClick={() => pick(choice)}>
                    <span><strong>{choice.repo.fullName}</strong><small>{existing ? (existing.state === "stopped" ? "workspace parado · retomar" : "workspace ativo · abrir") : choice.repo.private ? "privado · novo workspace" : "público · novo workspace"}</small></span>
                    {opening === choice.value ? <Spinner size={16} label="Abrindo" /> : <Icon name={existing ? "play" : "plus"} className="icon" />}
                  </button>
                  {existing && !full && (
                    <button type="button" className={PICKER_NEW} disabled={busy} aria-label={`Nova sessão em ${choice.repo.fullName}`} title="Nova sessão neste repositório" onClick={() => pick(choice, true)}><Icon name="plus" /></button>
                  )}
                </li>
              );
            })}
          </>
        );
      }}
    </PickerDialog>
  );
}
