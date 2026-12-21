import { appendEvidenceToPrBody, formatValidationEvidence } from "./pr-evidence";
import { ProviderConfigurationError } from "./providers";
import { SessionError, type Session } from "./sessions";
import { redactSecrets } from "./utils/secret-redactor";
import { failedValidationResult, type ValidationRunResult } from "./validation";
import type { ValidationPhase } from "./validation-store";

export const PR_TITLE_MAX = 256;
export const PR_BODY_MAX = 8000;

export type PullRequestInput = { title: string; body: string };

/** Shared by the manual route and the agent tool: the same limits apply whoever asks. */
export function parsePullRequestInput(input: unknown): PullRequestInput {
  const fields = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const title = typeof fields.title === "string" ? fields.title.trim() : "";
  const body = typeof fields.body === "string" ? fields.body : "";
  if (!title || title.length > PR_TITLE_MAX || body.length > PR_BODY_MAX) {
    throw new SessionError(400, "Informe um título de até 256 caracteres e uma descrição de até 8 mil caracteres.");
  }
  return { title, body };
}

type OpenerDeps = {
  sessions: { createPullRequest(id: string, owner: string, create: (session: Session) => Promise<{ number: number; url: string }>): Promise<Session> };
  providers: {
    runnerEnvironment(owner: string, repositoryUrl: string, defaultBranch: string, workBranch: string): Promise<{ env: Record<string, string> } | undefined>;
    createPullRequest(owner: string, repositoryUrl: string, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }>;
  };
  executor: {
    pushBranch(id: string, provider: { env: Record<string, string> }): Promise<unknown>;
    validateWorkspace?(id: string): Promise<{ validation: ValidationRunResult; baseline?: ValidationRunResult }>;
  };
  validations?: {
    record(sessionId: string, owner: string, phase: ValidationPhase, result: ValidationRunResult): Promise<unknown>;
  };
};

/** Pushes the stopped session's branch and opens the PR/MR; idempotent once the PR exists. */
export function pullRequestOpener({ sessions, providers, executor, validations }: OpenerDeps) {
  return (id: string, owner: string, { title, body }: PullRequestInput) => sessions.createPullRequest(id, owner, async current => {
    const provider = await providers.runnerEnvironment(owner, current.repository_url!, current.default_branch!, current.work_branch!);
    if (!provider) throw new ProviderConfigurationError("As credenciais Git não estão disponíveis para enviar a branch.");

    let finalBody = body;
    if (executor.validateWorkspace && validations) {
      let validation: ValidationRunResult;
      let baseline: ValidationRunResult | undefined;
      try {
        const outcome = await executor.validateWorkspace(current.id);
        validation = outcome.validation;
        baseline = outcome.baseline;
      } catch (failure) {
        const detail = failure instanceof Error ? failure.message : "erro desconhecido";
        validation = failedValidationResult(detail);
      }
      try {
        if (baseline) await validations.record(current.id, owner, "baseline", baseline);
        await validations.record(current.id, owner, "validation", validation);
      } catch { /* Missing persistence must not block the PR; the evidence still goes in the body. */ }
      finalBody = appendEvidenceToPrBody(body, formatValidationEvidence(validation, baseline), PR_BODY_MAX);
    }

    try { await executor.pushBranch(current.id, provider); }
    catch (failure) {
      const detail = redactSecrets(failure instanceof Error ? failure.message : "erro desconhecido");
      throw new SessionError(502, `Não foi possível enviar a branch da sessão: ${detail}`);
    }
    return providers.createPullRequest(owner, current.repository_url!, current.work_branch!, current.default_branch!, title, finalBody);
  });
}
