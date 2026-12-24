# Automação de PR, rotinas e planejamento de backlog

Tudo roda no manager e reutiliza a infraestrutura de sessão (pod + PVC): o agente continua **sem token Git**, e o manager faz o push e abre/atualiza o PR/MR quando o turno termina. Não há dependência nova.

## Loop autônomo de PR (`/api/sessions/:id/acceptance-criteria`)

Sessões com `github_pr_url` e `github_pr_number` são observadas periodicamente quando as credenciais GitHub/GitLab da conta estão configuradas:

- **CI vermelho:** o manager lê os jobs/etapas que falharam do GitHub Actions (ou o pipeline do GitLab) e envia um prompt de correção para a mesma sessão. O agente só commita; o manager publica a branch.
- **Revisão (`changes_requested`):** comentários de revisão são agrupados por fingerprint; o mesmo conjunto não é processado duas vezes, e comentários novos geram um novo prompt.
- **Spec compliance / critérios de aceite:** guarde os critérios da sessão com
  `PUT /api/sessions/:id/acceptance-criteria` `{"criteria":"- [ ] login funciona\n- [ ] testes passam"}`.
  O diff do PR é verificado por um LLM configurado na conta (LiteLLM/OpenAI-compatible). Sem LLM, a verificação falha de modo seguro e informa o motivo. Critérios não cumpridos voltam ao agente com o motivo e a tabela de evidências anexada.
- **Aprovação:** notifica o usuário uma vez por commit aprovado.
- **Revisão automática de código:** cada `headSha` é revisado uma única vez; o diff gera achados estruturados (`blocker`, `warning`, `suggestion`) publicados como review no GitHub ou nota/aprovação no GitLab, com decisão registrada na auditoria (`pr.review` e `pr.approval`). A aprovação automática é opt-in (`HARNESS_PR_AUTO_APPROVE=1`, desligada por padrão) e só ocorre com validação determinística `passed`, zero blockers, diff dentro de `maxLines` e arquivos permitidos — caminhos sensíveis (`.github/workflows/**`, `migrations/**`, `Dockerfile`, `deploy/**`) exigem entrada explícita em `allowedPaths`; qualquer outro caso degrada para `comment` ou `request_changes` com o motivo.
- **Conflitos de merge:** PRs com conflito (GitHub `mergeable=false`/`mergeable_state=dirty`, GitLab `has_conflicts`) recebem um prompt de rebase assim que o commit/base muda; o manager publica com `git push --force-with-lease`, sem `--force`.
- **Orçamento de tentativas e escalonamento:** cada sessão/evento tem seu contador. Ao esgotar `max_retries` (ou a janela `escalate_after`), a automação não reenvia mais: envia uma notificação push de escalonamento para o dono da sessão.

Reações padrão (`GET /api/automation/reactions`):

| Evento | Ação | Limite | Escalonar após |
| --- | --- | --- | --- |
| `ci_failed` | reenviar | 3 | 30m |
| `changes_requested` | reenviar | 2 | 1h |
| `validation_failed` | reenviar | 2 | — |
| `approved` / `agent_stuck` | notificar | — | — |

Ajuste com `HARNESS_PR_REACTIONS` (JSON com os mesmos campos, por exemplo `{"ci_failed":{"action":"reinvoke","max_retries":2,"escalate_after":"20m"}}`). Desligue o loop com `HARNESS_PR_AUTOMATION=0`; o intervalo padrão é 60 s (`HARNESS_PR_AUTOMATION_INTERVAL_MS`, mínimo 500 ms).

## Rotinas agendadas (`/api/routines`)

Uma rotina é um prompt + repositório + expressão cron de **cinco campos** (minuto hora dia-do-mês mês dia-da-semana; aceita listas, intervalos, passos e nomes como `mon-fri`/`JAN-MAR`). Cada ocorrência cria uma sessão nova com a mesma infraestrutura, envia o prompt quando o executor fica ocioso e, ao final do turno, para a sessão.

- `openPr` ligado: o manager publica a branch e abre o PR/MR ao final (`mode: create`). Se o agente também pedir o PR com `create_pull_request`, vale o pedido do agente (título, descrição e evidências de validação dele) e a rotina só para a sessão, para a branch não ser publicada duas vezes. Se o pedido do agente falhar (por exemplo, no push), a rotina não tenta de novo: a conversa mostra o erro e o botão "Abrir manualmente".
- `openPr` desligado: a sessão apenas para e a branch fica no PVC, sem push nem PR; o pedido de PR pelo agente (`create_pull_request`) é recusado para rotinas com a opção desligada.
- `enabled: false` mantém a rotina cadastrada sem disparar; `deadlineAt` desativa a rotina depois do prazo.
- `priority` (`none`, `low`, `medium`, `high`, `urgent`) ordena a fila de disparos.

```http
POST /api/routines
{
  "title": "Revisar dependências",
  "prompt": "Rode a suíte de testes, atualize dependências com falha e deixe o workspace limpo.",
  "repository": "github:acme/widgets",
  "cronExpression": "0 9 * * 1-5",
  "openPr": true,
  "priority": "high"
}
```

Endpoints: `GET /api/routines`, `GET /api/routines/templates` (receitas de manutenção embutidas e editáveis: limpeza de código morto, triagem de testes instáveis, atualização de documentação e higiene de dependências/segurança), `PUT /api/routines/:id` (edição parcial), `PUT /api/routines/:id/schedule` (exige `cronExpression`; `openPr` omitido preserva o valor atual), `POST /api/routines/:id/run-now` e `DELETE /api/routines/:id`. Toda alteração entra no log de auditoria. Em Configurações → Rotinas agendadas é possível listar, pausar, ativar, executar na hora, excluir e criar rotinas a partir das receitas.

### Fila e backpressure

Os disparos passam por uma fila limitada (`HARNESS_ROUTINE_QUEUE_SIZE`, padrão 10, `GET /api/automation/queue` mostra profundidade e ocupação). Erro de capacidade (sem vaga no cluster ou quota da conta) **não** avança `next_run_at`: a ocorrência continua na fila e é repetida no próximo ciclo. Outros erros avançam o agendamento para não martelar uma rotina quebrada. O intervalo padrão é 60 s (`HARNESS_ROUTINE_INTERVAL_MS`, mínimo 500 ms); desligue com `HARNESS_ROUTINES=0`.

## Planejamento de backlog (`/api/automation/plan` e `/api/automation/validate-plan`)

- `POST /api/automation/plan` recebe `{"goal":"...","description":"...","expand":false}` e devolve um plano heurístico de até 5 etapas (ou expande a descrição curta via LLM da conta quando `expand: true`), mais as tarefas geradas, ondas de execução e achados de validação.
- `POST /api/automation/validate-plan` recebe `{"goal":"...","tasks":[{"title":"...","order":1,"dependsOn":[2],"relevantFiles":["a.ts"],"acceptanceCriteria":["..."],"verifyCommand":"bun test"}],"context":"..."}` e devolve `passed`, `findings`, `refinedIssues` opcional e `waves`.

As checagens determinísticas detectam ciclos de dependência (Kahn), arquivos tocados por duas ou mais tarefas (risco de conflito de merge), ordem em ondas paralelas e tarefas sem critério de verificação. A revisão por LLM é opcional/best-effort: sem LiteLLM configurado, o endpoint continua respondendo com as checagens estáticas; achados de severidade `high` forçam `passed: false`.
