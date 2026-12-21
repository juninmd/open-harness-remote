/** Structured causes for a session that failed to start or was stopped by an error. */
export type SessionFailureCode =
  | "timeout"
  | "image_pull"
  | "unschedulable"
  | "credential"
  | "provisioning"
  | "workspace"
  | "unknown";

type FailureMeta = { label: string; hint: string };

export const FAILURE_CODE_META: Record<SessionFailureCode, FailureMeta> = {
  timeout: {
    label: "Tempo limite ao iniciar",
    hint: "O executor não ficou pronto a tempo. Verifique a imagem do runner e tente iniciar novamente.",
  },
  image_pull: {
    label: "Falha ao baixar imagem",
    hint: "Confira a imagem do runner, o pull secret do GHCR e a conectividade do cluster.",
  },
  unschedulable: {
    label: "Sem vaga no cluster",
    hint: "Nenhum nó atende aos recursos ou às restrições de agendamento da sessão.",
  },
  credential: {
    label: "Credencial ausente ou inválida",
    hint: "Revise o token GitHub/GitLab e as chaves dos providers nas configurações.",
  },
  provisioning: {
    label: "Falha ao provisionar executor",
    hint: "O Kubernetes recusou ou não respondeu ao provisionamento. Tente retomar a sessão.",
  },
  workspace: {
    label: "Workspace com pendências",
    hint: "Publique ou remova alterações locais antes de arquivar a sessão.",
  },
  unknown: {
    label: "Falha no executor",
    hint: "Consulte os detalhes e tente novamente.",
  },
};

export function failureCodeMeta(code: string | null | undefined): FailureMeta | undefined {
  return code ? FAILURE_CODE_META[code as SessionFailureCode] : undefined;
}
