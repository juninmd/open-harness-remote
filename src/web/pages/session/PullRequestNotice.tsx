import { Spinner } from "@juninmd/sonido";
import { Icon } from "../../app/Icon";
import type { AgentPullRequest } from "./useAgentPullRequest";

/** What happens after the agent calls create_pull_request: wait for the turn to end, then the manager opens it. */
export function PullRequestNotice({ request, onRetry }: { request: AgentPullRequest; onRetry: () => void }) {
  const failed = request.state === "failed";
  return (
    <div id="pr-notice" className={`queued-notice pr-notice${failed ? " is-failed" : ""}`} role={failed ? "alert" : "status"}>
      {failed ? <Icon name="git-pull-request" /> : <Spinner size={16} label="Abrindo pull request" />}
      <span className="queued-text">
        {failed
          ? `Não foi possível abrir o PR “${request.title}”: ${request.error ?? "erro desconhecido"}`
          : `O agente pediu o PR “${request.title}”. Ao fim deste turno a sessão para, a branch é enviada e o PR abre sozinho.`}
      </span>
      {failed && <button type="button" className="button ghost small" onClick={onRetry}>Abrir manualmente</button>}
    </div>
  );
}
