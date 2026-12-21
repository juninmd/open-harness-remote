import { useEffect, useRef, useState } from "react";
import { Button } from "@juninmd/sonido";
import type { Session } from "../../../server/sessions";
import { api, errorMessage, postJson } from "../../app/api";
import { ChoiceSelect } from "../../app/ChoiceSelect";
import { Icon } from "../../app/Icon";
import { recallChoice, rememberChoice } from "../../app/last-choice";
import { DEFAULT_REPOSITORY_STATUS, findReusable, loadRepositories, orderChoices, type RepositoryChoice, type RepositoryGroups } from "../../app/repositories";
import { navigate, useLocation } from "../../app/router";
import { useJson } from "../../app/useJson";
import { RepositoryDialog } from "./RepositoryDialog";

const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

const HELP = "m-0 text-[0.8125rem] text-fg-faint";

/** Picking a repository is the whole flow: reuse its workspace if one exists, otherwise create it, then open the conversation. */

export function CreateForm({ full, creating, onCreating, onError, sessions }: {
  full: boolean;
  creating: boolean;
  onCreating: (value: boolean) => void;
  onError: (message: string) => void;
  sessions: Session[];
}) {
  const { params } = useLocation();
  const attempt = useRef<{ body: string; id: string } | undefined>(undefined);
  const [groups, setGroups] = useState<RepositoryGroups>({ choices: [], status: DEFAULT_REPOSITORY_STATUS, connectGithub: false });
  const [loaded, setLoaded] = useState(false);
  const [picking, setPicking] = useState(false);
  const [baseBranch, setBaseBranch] = useState("");
  const [status, setStatus] = useState("");
  const [opening, setOpening] = useState("");

  useEffect(() => {
    let cancelled = false;
    void loadRepositories().then(result => { if (!cancelled) { setGroups(result); setLoaded(true); } });
    return () => { cancelled = true; };
  }, []);
  // `?new` (from the command palette) opens the picker once, then leaves the URL clean so Esc really closes it.
  const wantsNew = params.has("new");
  useEffect(() => { if (wantsNew) { setPicking(true); navigate("/", { replace: true }); } }, [wantsNew]);

  const lastUsed = recallChoice("repository");
  const choices = orderChoices(groups.choices, lastUsed);
  const recent = choices.find(choice => choice.value === lastUsed);
  const recentWorkspace = recent && findReusable(sessions, recent);
  // The branch list belongs to one repository, so the override only applies to the shortcut repository.
  const target = recent ?? choices[0];
  const branchTarget = target?.value;
  const [branchesOpen, setBranchesOpen] = useState(false);
  // Listing branches costs provider calls, so it only runs once the field is opened.
  const branches = useJson<{ branches: string[] }>(branchTarget && branchesOpen ? `/api/repository/branches?repository=${encodeURIComponent(branchTarget)}` : undefined);
  useEffect(() => { setBaseBranch(""); }, [branchTarget]);
  const branchInvalid = Boolean(baseBranch.trim()) && (!BRANCH.test(baseBranch.trim()) || baseBranch.includes(".."));

  async function open(choice: RepositoryChoice | undefined, forceNew = false) {
    if (creating) return;
    const existing = choice && !forceNew ? findReusable(sessions, choice) : undefined;
    if ((!existing || existing.state === "stopped") && full) {
      onError("Todas as vagas do ambiente estão em uso. Pare ou arquive uma sessão para continuar.");
      return;
    }
    const branch = choice && choice.value === branchTarget ? baseBranch.trim() : "";
    if (!existing && branch && branchInvalid) {
      onError("Informe uma branch base válida.");
      return;
    }
    onCreating(true);
    setOpening(choice?.value ?? "none");
    onError("");
    try {
      let target = existing?.id;
      if (existing) {
        setStatus(existing.state === "stopped" ? "Retomando o workspace…" : "Abrindo o workspace…");
        if (existing.state === "stopped") await api(`/api/sessions/${existing.id}/resume`, { method: "POST" });
      } else {
        setStatus("Criando o workspace…");
        const body = JSON.stringify({ title: "", repository: choice?.value ?? "", baseBranch: branch });
        if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() };
        target = (await postJson<{ id: string }>("/api/sessions", JSON.parse(body) as unknown, { headers: { "Idempotency-Key": attempt.current.id } })).id;
        attempt.current = undefined;
      }
      if (choice) rememberChoice("repository", choice.value);
      // The executor keeps starting while the user already writes the prompt in the conversation.
      navigate(`/session?id=${encodeURIComponent(target!)}`);
    } catch (failure) {
      onError(errorMessage(failure, "Falha ao acessar o gerenciador."));
      setStatus("");
      setOpening("");
      onCreating(false);
    }
  }

  return (
    <section className="create-panel" aria-labelledby="create-title">
      <div className="create-copy">
        <span className="create-mark" aria-hidden="true"><Icon name="sparkles" /></span>
        <div>
          <h2 id="create-title">Em que vamos trabalhar?</h2>
          <p>Escolha um repositório. O workspace abre em segundos; o modelo e o prompt você define na conversa.</p>
        </div>
      </div>
      <div id="create" className="create-actions">
        <div className="create-button-row">
          <Button className="sn-button--lg" variant="primary" id="repository-open" disabled={creating} loading={Boolean(opening) && opening !== recent?.value} iconStart={<Icon name="search" />} onClick={() => setPicking(true)}>Escolher repositório</Button>
          {recent && (
            <Button className="sn-button--lg" variant="secondary" disabled={creating || (!recentWorkspace && full)} loading={opening === recent.value} onClick={() => void open(recent)}>
              {recentWorkspace ? "Continuar em" : "Novo em"} {recent.repo.fullName}
            </Button>
          )}
        </div>
        <p id="repository-status" className={HELP}>{loaded ? groups.status : ""}</p>
        {groups.connectGithub && <p><Button id="connect-github" variant="primary" size="sm" href="/auth/github-app">Conectar GitHub</Button></p>}
        {target && (
          <details className="create-branch" id="base-branch-field" onToggle={event => setBranchesOpen(event.currentTarget.open)}>
            <summary>Branch base{baseBranch ? `: ${baseBranch}` : ` (${target.repo.defaultBranch || "padrão do repositório"})`}</summary>
            <div className="create-branch-body">
              <ChoiceSelect key={branchTarget} id="base-branch" label="Branch base" hint={`Vale para a próxima sessão nova em ${target.repo.fullName}; outros repositórios usam o padrão.`} value={baseBranch} onChange={setBaseBranch} error={branchInvalid ? "Branch inválida." : undefined}
                emptyLabel={`Padrão do repositório${target.repo.defaultBranch ? ` (${target.repo.defaultBranch})` : ""}`}
                groups={[{ choices: (branches.data?.branches ?? []).filter(name => name !== target.repo.defaultBranch).map(value => ({ value })) }]}
                customLabel="Outra branch…"
                customProps={{ maxLength: 200, placeholder: "nome da branch" }} placeholder={branches.loading ? "Carregando branches…" : "Buscar branch"} />
              {branches.error && <small className={HELP} role="status">{branches.error} Digite a branch manualmente.</small>}
            </div>
          </details>
        )}
        <small id="create-status" className={HELP} role="status">{status}</small>
      </div>
      <RepositoryDialog open={picking} onOpenChange={setPicking} choices={choices} loaded={loaded} status={groups.status} sessions={sessions} busy={creating} full={full} opening={opening} onPick={(choice, forceNew) => void open(choice, forceNew)} />
    </section>
  );
}
