# Produto — Harness Remote

## Missão

Permitir que uma pessoa controle agentes OpenCode rodando em pods Kubernetes **direto do celular**, sem manter o notebook conectado. Cada sessão tem pod e PVC próprios; o trabalho continua no cluster mesmo quando o navegador fecha. O produto entrega a conversa, as aprovações, a entrega (PR/MR), a inspeção (diff, TUI, shell, prévia web) e a visão do fluxo em uma PWA instalável, com clientes desktop Tauri e Android como extras. Uma sessão pode delegar subtarefas limitadas a sessões filhas no cluster e receber o resultado de volta no chat da sessão pai.

## Usuário-alvo

- **Pessoa desenvolvedora que usa agente no dia a dia** e quer disparar, acompanhar e aprovar trabalho pelo celular, entre reuniões ou fora do computador.
- **Times pequenos e empresas** que precisam isolar sessões por identidade (OAuth/OIDC), limitar capacidade por conta, incluindo delegação dentro da capacidade, auditar ações e rodar em cluster dedicado com políticas de rede.
- **Operador individual** em cluster local (minikube/k3s) ou gerenciado, que configura providers, agentes, skills, MCPs e repositórios uma vez por conta.

## Fluxos principais

1. **Entrar e começar:** login OAuth (GitHub, Google opcional, OIDC corporativo), escolher repositório GitHub/GitLab, abrir o workspace existente ou criar uma sessão nova e já entrar na conversa enquanto o executor sobe.
2. **Conversar e aprovar:** chat sincronizado com o OpenCode via SSE, `/comandos`, `@menções`, anexos de imagem, fila de prompts, medidor de contexto e cartões de autorização (também no `/inbox`, companion e Web Push/Telegram). Modos de permissão por conta controlam quando o agente precisa perguntar.
3. **Revisar e voltar:** checkpoints por turno, aba Diff com árvore, escopo por turno, lado a lado, notas e progresso de revisão; “Voltar até aqui” restaura arquivos e trunca a conversa.
4. **Inspecionar a sessão:** TUI real do OpenCode e shell via WebSocket, terminal persistente, prévia web em subdomínio isolado com token curto, VS Code opcional.
5. **Entregar:** o agente chama a tool `create_pull_request`; o gerenciador envia a branch por um pod auxiliar e abre PR/MR sem expor token Git ao agente. Gate de validação determinística anexa evidências reais ao PR.
6. **Acompanhar o fluxo:** quadro Kanban em `/board` com colunas derivadas do estado real e sync opcional com labels de issues; inbox unificado em `/inbox` com aprovações pendentes centralizadas de todas as sessões ativas; tela de PRs com checks/CI; notificações e rotinas agendadas.
7. **Configurar uma vez:** providers (incluindo OpenAI-compatible/LiteLLM), modelos, agentes, comandos, skills, plugins, MCPs e instruções globais por conta, com segredos cifrados no PostgreSQL.
8. **Delegar subtarefas:** a sessão pai (chat ou tool `delegate_task` no MCP) cria sessões filhas com profundidade (padrão 2, configurável por `HARNESS_DELEGATION_MAX_DEPTH`) e concorrência limitadas por `HARNESS_CAPACITY`; o painel *Delegado* mostra cada filha, entrega o resultado no chat do pai de forma idempotente e sinaliza conclusão/falha em `/board` e `/inbox`.

## Fora de escopo (non-goals)

- **Hospedar ou treinar modelos:** o produto usa providers do usuário/empresa; não mede custo de LLM nem substitui gateway de cobrança.
- **Gerenciar múltiplas réplicas do manager:** o desenho atual é uma réplica com estado de processo; alta disponibilidade do manager não é prometida.
- **Coordenação visual de múltiplos agentes na mesma sessão:** subagentes são responsabilidade do OpenCode; o Harness não oferece orquestração gráfica multi-agente. A delegação entre sessões existe (sessão pai → filhas), mas é limitada por profundidade e capacidade, não um orquestrador visual multi-agente.
- **Loja de aplicativos e distribuição assinada de desktop/Android:** os clientes são artefatos de build (APK debug, instaladores Tauri); publicação em loja não faz parte do escopo.
- **Administração completa via UI:** catálogo MCP e revogação de conta são operados por API/CLI; não há suíte de administração nem papéis além de admin/usuário.
- **Guardar segredos em texto claro ou no pod do agente:** qualquer atalho que exponha tokens ao processo do agente ou ao navegador é rejeitado por design.
- **Compatibilidade com versões antigas do OpenCode:** o contrato é fixado e verificado contra a versão pinada; bumps exigem atualização de fixture e homologação.
