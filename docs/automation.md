# Automação de PR, rotinas e planejamento de backlog

Tudo roda no manager e reutiliza a infraestrutura de sessão (pod + PVC): o agente continua **sem token Git**, e o manager faz o push e abre/atualiza o PR/MR quando o turno termina. Não há dependência nova.

## Loop autônomo de PR (`/api/sessions/:id/acceptance-criteria`)

Sessões com `github_pr_url` e `github_pr_number` são observadas periodicamente quando as credenciais GitHub/GitLab da conta estão configuradas:

- **CI vermelho:** o manager lista **todos** os workflows do commit, baixa o log dos jobs que falharam (GitHub Actions ou GitLab), separa a etapa que falhou e as linhas de erro com contexto, remove credenciais e envia o trecho para a mesma sessão. O agente só commita; o manager publica a branch. Sem permissão de Actions no token, usa as anotações dos checks. O token do GitHub precisa de Actions: read para os logs.
- **CI bloqueado por cobrança ou cota:** quando o provedor recusa iniciar o job (anotação do GitHub Actions em um job sem etapas, ou `ci_quota_exceeded` no GitLab), o dono recebe um aviso por commit e nenhuma sessão é retomada nem tentativa é gasta. A validação fica `blocked`, que nunca conta como aprovada. O GitHub não tem código para esse caso; a detecção depende do texto da anotação, e um texto desconhecido segue como falha comum.
- **Revisão (`changes_requested`):** o texto geral de cada pedido de mudança em vigor e os comentários nas linhas são agrupados por fingerprint; o mesmo conjunto não é processado duas vezes, e comentários novos geram um novo prompt. Só entram autores com papel no repositório (`OWNER`, `MEMBER`, `COLLABORATOR`), GitHub Apps instalados e, no GitLab, membros com acesso Developer ou maior: em repositório público qualquer pessoa pode comentar, e esse texto vira prompt. Um pedido sem texto aproveitável avisa o dono.
- **Spec compliance / critérios de aceite:** edite os critérios da sessão no Inspector, em "Critérios de aceite" (inclusive no celular), ou guarde com
  `PUT /api/sessions/:id/acceptance-criteria` `{"criteria":"- [ ] login funciona\n- [ ] testes passam"}`.
  O diff do PR é verificado pelo modelo da conta (veja "Modelo usado" abaixo). Sem LLM, a verificação falha de modo seguro e informa o motivo. Critérios não cumpridos voltam ao agente com o motivo e a tabela de evidências anexada.
- **Aprovação:** notifica o usuário uma vez por commit aprovado.
- **Revisão automática de código:** o modelo da conta lê o diff de cada `headSha` uma única vez e devolve achados (`blocker`, `warning`, `suggestion`); não há regras fixas no código. Cada achado precisa citar o trecho exato: o que não está no diff é descartado, e a linha publicada vem de onde o trecho foi encontrado. Os bloqueantes passam por uma segunda leitura que tenta refutá-los. O resultado é publicado como review no GitHub (ou comentário, quando o GitHub recusa um veredito do próprio autor) ou nota/aprovação no GitLab, e registrado na auditoria (`pr.review` e `pr.approval`). Sem modelo configurado nada é publicado; uma revisão que falha é repetida até 3 vezes e nunca vira aprovação.
- **Aprovação automática:** é opt-in (`HARNESS_PR_AUTO_APPROVE=1`, desligada por padrão) e só ocorre com CI `passed`, zero blockers, todos os arquivos lidos, diff dentro de `maxLines` e arquivos permitidos — caminhos sensíveis (`.github/workflows/**`, `migrations/**`, `Dockerfile`, `deploy/**`) exigem entrada explícita em `allowedPaths`; qualquer outro caso degrada para `comment` ou `request_changes` com o motivo. Se o CI ainda estiver rodando na primeira revisão, a decisão é refeita quando ele termina, sem chamar o modelo de novo. O diff é tratado como dado não confiável, mas um modelo ainda pode errar: ligue só onde uma aprovação indevida seja reversível.
- **Conflitos de merge:** PRs com conflito (GitHub `mergeable=false`/`mergeable_state=dirty`, GitLab `has_conflicts`) recebem um prompt de rebase assim que o commit/base muda; o manager publica com `git push --force-with-lease`, sem `--force`.
- **Orçamento de tentativas e escalonamento:** cada sessão/evento tem seu contador. Ao esgotar `max_retries` (ou a janela `escalate_after`), a automação não reenvia mais: envia uma notificação push de escalonamento para o dono da sessão.

O que já foi revisado, avisado e tentado fica em `harness_pr_automation_state`, então reiniciar o manager não republica revisões nem renova tentativas.

**Modelo usado:** o modelo padrão da conta (LiteLLM, OpenCode Go ou provedor customizado); se ele não puder ser usado, o primeiro modelo do LiteLLM.

Reações padrão (`GET /api/automation/reactions`):

| Evento | Ação | Limite | Escalonar após |
| --- | --- | --- | --- |
| `ci_failed` | reenviar | 3 | 30m |
| `changes_requested` | reenviar | 2 | 1h |
| `validation_failed` | reenviar | 2 | — |
| `approved` / `agent_stuck` | notificar | — | — |

Ajuste com `HARNESS_PR_REACTIONS` (JSON com os mesmos campos, por exemplo `{"ci_failed":{"action":"reinvoke","max_retries":2,"escalate_after":"20m"}}`). Desligue o loop com `HARNESS_PR_AUTOMATION=0`; o intervalo padrão é 60 s (`HARNESS_PR_AUTOMATION_INTERVAL_MS`, mínimo 500 ms).

## Limite diário de tokens (`/api/token-budget`)

Em Configurações → Limite de tokens cada conta define quantos tokens pode usar por dia, no próprio fuso. Ao passar do percentual de aviso (padrão 80%) o dono recebe uma notificação; em 100%, outra, e o que começa sozinho para até a meia-noite: automação de PR, conflitos de merge, rotinas e metas de CI. Rotinas e metas vencidas continuam na agenda e rodam depois. Conversas, "executar agora" e turnos em andamento não são interrompidos, portanto o uso pode passar do limite.

- `GET /api/token-budget`: limite, uso de hoje, pausa e horário de reinício.
- `PUT /api/token-budget` `{"dailyTokens":5000000,"warnPercent":80,"timeZone":"America/Sao_Paulo"}`; `dailyTokens: null` remove o limite (padrão).
- `POST /api/token-budget/extend` `{"percent":50}`: libera mais tokens só hoje.

O total soma entrada, saída, raciocínio e cache das sessões (lido do OpenCode a cada 60 s, `HARNESS_TOKEN_USAGE_INTERVAL_MS`, e ao parar a sessão) e das chamadas do manager (revisões, critérios de aceite, planos). Fica de fora o classificador de permissões. Sessões em execução só são lidas em contas com limite; ao criar um limite no meio do dia, sessões que já pararam entram se foram paradas por esta versão.

Para liberar uma conta na hora, use o botão "Liberar +50% hoje" ou remova o limite. Para desfazer a versão, volte a imagem anterior: as migrações 027 e 028 só criam tabelas novas.

## Rotinas agendadas (`/api/routines`)

Uma rotina é um prompt + repositório + expressão cron de **cinco campos** (minuto hora dia-do-mês mês dia-da-semana; aceita listas, intervalos, passos e nomes como `mon-fri`/`JAN-MAR`). O horário segue `timeZone` (nome IANA, como `America/Sao_Paulo`): a tela envia o fuso de quem cria a rotina. Sem `timeZone`, inclusive nas rotinas criadas antes desse campo, vale o relógio do servidor, até alguém tocar em "Usar o meu fuso" ou enviar o campo no `PUT`. Na mudança de horário de verão, um horário que não existe roda logo depois e um que se repete roda uma vez. Cada ocorrência cria uma sessão nova com a mesma infraestrutura, envia o prompt quando o executor fica ocioso e, ao final do turno, para a sessão.

- `openPr` ligado: o manager publica a branch e abre o PR/MR ao final (`mode: create`). Se o agente também pedir o PR com `create_pull_request`, vale o pedido do agente (título, descrição e evidências de validação dele) e a rotina só para a sessão, para a branch não ser publicada duas vezes. Se o pedido do agente falhar (por exemplo, no push), a rotina não tenta de novo: a conversa mostra o erro e o botão "Abrir manualmente".
- `openPr` desligado: a sessão apenas para e a branch fica no PVC, sem push nem PR; o pedido de PR pelo agente (`create_pull_request`) é recusado para rotinas com a opção desligada.
- `enabled: false` mantém a rotina cadastrada sem disparar; `deadlineAt` desativa a rotina depois do prazo.
- `maxMinutes` (5 a 1440) e `maxTokens` (a partir de 1.000) limitam cada execução; omitidos ou `null`, não há limite. Ao passar de um deles, a sessão é parada e a execução conta como falha. Os tokens são contados como no limite diário, a partir do uso já registrado, então a execução pode passar um pouco do valor.
- `priority` (`none`, `low`, `medium`, `high`, `urgent`) ordena a fila de disparos.

```http
POST /api/routines
{
  "title": "Revisar dependências",
  "prompt": "Rode a suíte de testes, atualize dependências com falha e deixe o workspace limpo.",
  "repository": "github:acme/widgets",
  "cronExpression": "0 9 * * 1-5",
  "timeZone": "America/Sao_Paulo",
  "openPr": true,
  "maxMinutes": 60,
  "maxTokens": 500000,
  "priority": "high"
}
```

Endpoints: `GET /api/routines`, `GET /api/routines/templates` (receitas de manutenção embutidas e editáveis: limpeza de código morto, triagem de testes instáveis, atualização de documentação e higiene de dependências/segurança), `PUT /api/routines/:id` (edição parcial), `PUT /api/routines/:id/schedule` (exige `cronExpression`; `openPr` omitido preserva o valor atual), `POST /api/routines/:id/run-now` e `DELETE /api/routines/:id`. Toda alteração entra no log de auditoria. Em Configurações → Rotinas agendadas é possível listar, editar (título, agendamento, prompt, prioridade, PR ao final e limites), pausar, ativar, executar na hora, excluir e criar rotinas a partir das receitas.

### Execuções e pausa por falha

Cada disparo fica registrado em `harness_routine_runs` com resultado e motivo; `GET /api/routines/runs` devolve as mais recentes e o histórico da tela usa a mesma lista. Contam como falha: a sessão não pôde ser criada, o turno terminou com erro (modelo indisponível, saldo insuficiente), o PR não saiu ou um limite foi atingido. Uma interrupção feita por você não conta, e uma execução que dá certo zera a contagem.

Depois de `HARNESS_ROUTINE_MAX_FAILURES` falhas seguidas (padrão 3, de 1 a 100) a rotina é pausada, com o motivo na tela, e você recebe um aviso. Ativar de novo apaga o motivo e recomeça a contagem. Falta de vaga ou de quota não conta: a ocorrência continua na fila.

Para operar: `harness_routines_paused` mostra as rotinas pausadas e `harness_routine_runs{status}` as execuções por resultado. Para desfazer a versão, volte a imagem anterior: a migração 029 só cria uma tabela e colunas opcionais.

### Fila e backpressure

Os disparos passam por uma fila limitada (`HARNESS_ROUTINE_QUEUE_SIZE`, padrão 10, `GET /api/automation/queue` mostra profundidade e ocupação). Erro de capacidade (sem vaga no cluster ou quota da conta) **não** avança `next_run_at`: a ocorrência continua na fila e é repetida no próximo ciclo. Outros erros avançam o agendamento para não martelar uma rotina quebrada. O intervalo padrão é 60 s (`HARNESS_ROUTINE_INTERVAL_MS`, mínimo 500 ms); desligue com `HARNESS_ROUTINES=0`.

## Planejamento de backlog (`/api/automation/plan` e `/api/automation/validate-plan`)

- `POST /api/automation/plan` recebe `{"goal":"...","description":"...","expand":false}` e devolve um plano heurístico de até 5 etapas (ou expande a descrição curta via LLM da conta quando `expand: true`), mais as tarefas geradas, ondas de execução e achados de validação.
- `POST /api/automation/validate-plan` recebe `{"goal":"...","tasks":[{"title":"...","order":1,"dependsOn":[2],"relevantFiles":["a.ts"],"acceptanceCriteria":["..."],"verifyCommand":"bun test"}],"context":"..."}` e devolve `passed`, `findings`, `refinedIssues` opcional e `waves`.

As checagens determinísticas detectam ciclos de dependência (Kahn), arquivos tocados por duas ou mais tarefas (risco de conflito de merge), ordem em ondas paralelas e tarefas sem critério de verificação. A revisão por LLM é opcional/best-effort: sem LiteLLM configurado, o endpoint continua respondendo com as checagens estáticas; achados de severidade `high` forçam `passed: false`.
