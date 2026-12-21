# Controle remoto de sessões do OpenCode

**Estado** Aprovado pelo autor  
**Data** 2026-12-04

## Visão geral

Uma aplicação de uso pessoal para iniciar, acompanhar e retomar sessões do OpenCode no Kubernetes. O usuário escolhe entre chat web, TUI remota ou as duas juntas. Uma sessão no cluster continua trabalhando quando o notebook fecha e pode ser retomada pelo celular.

## O problema

No Vibe Code, falhas no parser interrompiam a interface, o layout dificultava o uso no celular e a lista de sessões deixava dúvidas sobre o que ainda estava rodando. O usuário também precisava saber quantas sessões podia manter abertas para limitar a carga da VM e a concorrência no uso de modelos.

## Objetivos

- Usar uma conversa compartilhada entre chat e TUI. Mensagens, respostas e pedidos de aprovação devem aparecer nas duas interfaces. Alternar a visualização ou reconectar deve preservar o histórico sem duplicar turnos.
- Mostrar o ambiente e o worktree de cada sessão, distinguir execução, parada e arquivamento e indicar quando o agente está trabalhando, aguardando interação ou ocioso.
- Aplicar um limite de sessões ativas por ambiente e mostrar quais ocupam vagas. O limite deve valer para tentativas simultâneas, inclusive pela TUI quando ela cria sessões gerenciadas.
- Mostrar uso de contexto e distância estimada até a compactação quando houver dados suficientes. Com OpenCode Go ativado, mostrar a quota da assinatura e a renovação de cada janela. Permitir também configurar um provedor compatível com OpenAI, como LiteLLM.
- Gerenciar agentes, skills, plugins, hooks, servidores MCP e instruções globais pela interface. Oferecer marketplace de MCPs e plugins, Playwright por padrão, GitHub e GitLab após configurar o acesso, Context7 opcional e LSPs sob demanda.
- Usar GitHub como login padrão e oferecer Google. O acesso a repositórios tem autorização própria, incluindo GitLab de domínio personalizado.

## Limites da primeira entrega

- A primeira entrega cobre execução remota com interface web responsiva. GCP e suporte a outros agentes, como Claude Code, são expansões futuras.
- Web/PWA, Tauri e Android acessam o mesmo serviço remoto. Tauri empacota a interface web, com validação no navegador móvel antes do empacotamento. O detalhamento da ordem também cobre gerenciamento de worktrees e branches, PRs/MRs e pipelines, navegador de preview, voz, comandos com `/`, menções com `@`, skins, ferramentas do ambiente e atualização do OpenCode.

## Questões em aberto

- Qual versão do OpenCode passa no teste bidirecional, e até onde a interface oficial atende ao uso no celular e à exibição lado a lado?
- Como a sessão responde a envios simultâneos, e quais dados são recuperáveis quando um pod é substituído durante um turno?
- Quais versões e configurações do GitLab self-managed permitem habilitar o MCP na instância do usuário?

## Jornadas críticas

### Continuar no celular

Com uma sessão ativa no Kubernetes, o usuário começa uma tarefa no desktop, fecha o notebook e abre a sessão pelo celular. A conversa volta com o mesmo histórico, o estado atual da execução e qualquer pedido de interação pendente.

### Alternar entre chat e TUI

Com as duas interfaces abertas na mesma sessão, o usuário envia uma mensagem pela TUI e a seguinte pelo chat. Ambas aparecem em ordem nas duas telas, e o usuário pode ocultar qualquer uma delas e voltar a abri-la durante a conversa.

### Administrar a capacidade da VM

Com todas as vagas ocupadas, o usuário tenta abrir outra sessão. A aplicação informa que o limite foi atingido e mostra quais sessões contam. Ao parar uma sessão, a vaga fica disponível e o histórico permanece acessível.

### Acompanhar uso e compactação

Com o OpenCode Go ativo, o usuário verifica separadamente a quota da assinatura e o contexto da sessão. Depois de uma compactação, o medidor de contexto reflete o novo uso. Se faltar informação do modelo, o medidor informa que a estimativa está indisponível.

## Plano técnico

### Sessão compartilhada

O primeiro protótipo usa o chat web oficial e a TUI nativa ligados ao mesmo servidor OpenCode. O gerenciador identifica o ambiente e a sessão, autentica o acesso, aplica o limite de vagas e encaminha cada interface ao executor correspondente. O OpenCode mantém o histórico e o estado da conversa. O protótipo verifica envio nos dois sentidos, ordenação, aprovação, cancelamento, reconexão e uso das duas interfaces na mesma tela. A decisão sobre um chat próprio volta ao autor se os clientes oficiais não atenderem a esses testes.

| Caso | Evidência ou critério pendente |
| --- | --- |
| Chat e TUI na mesma sessão | Comprovado com a v2.4.4, obtida do canal estável. As mensagens apareceram nas duas interfaces e uma aprovação iniciada na TUI foi concedida pelo chat móvel emulado. |
| Reconexão | Comprovada com LiteLLM após desconexão do navegador durante o turno. A conversa voltou sem duplicação. |
| Cancelamento, exibição simultânea e admissão | Validar cancelamento sem trocar o ID gerenciado, visualização lado a lado e criação ou troca de sessão restrita pelo gerenciador. Se o cliente oficial impedir esse controle, devolver a escolha ao autor. |

Registrar a versão exata por execução do teste do canal estável. O manifesto, o acesso e a evidência dos provedores estão no [protótipo](../../prototypes/opencode/README.md).

```mermaid
flowchart LR
    C["Chat web oficial"] --> G["Gerenciador de sessões"]
    T["TUI nativa"] --> G
    G --> K["Pod exclusivo da sessão no Kubernetes"]
    K --> V["PVC da sessão"]
    G --> A["Registro e histórico de sessões arquivadas"]
    G --> R["GitHub ou GitLab"]
```

### Executor e armazenamento

No Kubernetes, cada sessão gerenciada tem seu próprio pod e um PVC dedicado. O pod roda o OpenCode no worktree da sessão e pode ter limites próprios de CPU e memória. O PVC guarda o worktree e o estado necessário para retomar a conversa. Ao parar a sessão, o gerenciador remove o pod, libera a vaga e mantém o PVC. Para retomar, reserva uma vaga e inicia um novo pod com o mesmo PVC. Após falha do executor, a interface recupera o estado disponível no volume e informa quando o turno foi interrompido.

O gerenciador será escrito em TypeScript e executado com Bun. A interface também será escrita em TypeScript. O PostgreSQL existente no cluster guarda o registro das sessões, as reservas de vagas e o histórico arquivado. O gerenciador precisa reservar a vaga antes de provisionar o pod e reconciliar a reserva com o estado real do executor após uma falha. O protótipo verifica que a TUI não pode criar uma nova sessão gerenciada fora desse controle.

A admissão obtém um bloqueio transacional da linha do ambiente no PostgreSQL, verifica a capacidade e grava `starting`. A chave UUID de criação é única por ambiente. Reenvio com o mesmo título devolve a sessão existente. O reconciliador bloqueia a linha da sessão antes de atuar. Cria PVC e pod consumidor sem aguardar o vínculo do PVC em `WaitForFirstConsumer`, e confirma a prontidão antes de marcar `running`. Parar marca `stopping`, solicita exclusão com precondição de UID e só libera a vaga ao confirmar que o pod desapareceu. Retomar uma sessão `stopped` reserva vaga e monta o mesmo PVC. Verificar falhas entre criação de PVC e pod, reinício durante parada e tentativa de atuar sobre recurso de outro dono.

O teste usou uma vaga, com request de 100m CPU e 256 MiB de RAM e limites de 1 CPU e 768 MiB para o executor. A classe `local-path` compartilha o disco do nó. Contabilizar PVCs retidos e medir espaço, memória e CPU sob carga representativa antes de configurar limiares para uso regular. Recuperação da sessão após substituir o pod depende do disco do nó permanecer acessível. Validar restauração do PostgreSQL e recuperação fora da VM separadamente.

### Acesso remoto

Autenticar o usuário e autorizar cada sessão nas rotas HTTP e WebSocket, inclusive durante reconexão. Validar no Traefik o transporte do chat e do terminal. Limitar o RBAC do gerenciador ao namespace e aos recursos necessários. O executor tem identidade própria, acesso de rede e credenciais só para as integrações autorizadas. Testar acesso sem login e acesso a uma sessão alheia antes da exposição remota.

#### Intermediário da TUI

Um teste histórico do protótipo confirmou que `/new` podia criar uma segunda conversa no mesmo pod e contornar a admissão do gerenciador. A versão atual substitui o acesso direto por um proxy autenticado e restrito ao ID gerenciado: a listagem devolve apenas essa conversa, e criação, fork, exclusão e acesso a outra conversa são recusados. Os testes de `conversation-proxy` cobrem esses bloqueios e o filtro de eventos. O WebSocket também valida origem, login, proprietário e UID do pod e fecha ao revogar a autorização. Ainda falta repetir a jornada de `/new` na TUI OpenCode 2.4.5 real no cluster para confirmar que o cliente não encontra outro caminho de criação. [Evidência e configuração de teste](../../README.md) · [relatório de homologação](../homologation.md)

O login do gerenciador e a credencial interna do executor são separados. A aplicação já oferece as visualizações chat, TUI e lado a lado; a cobertura unitária limita as operações e os eventos conhecidos ao ID gerenciado. A jornada real ainda não está homologada: confirmar na TUI implantada aprovação, cancelamento, reconexão durante geração e ausência de caminhos alternativos de criação na paleta. [Protótipo do intermediário](../../prototypes/opencode/README.md#intermediário-da-conversa) · [teste do proxy](../../test/conversation-proxy.test.ts)

### Arquivamento automático

Uma sessão fica elegível para arquivamento após ter um PR no GitHub ou MR no GitLab associado e completar 24 horas sem atividade. A contagem começa depois do mais recente entre a abertura do PR/MR e a última atividade. Consultar o histórico não reinicia a contagem. Enviar uma mensagem, responder a uma aprovação ou executar trabalho reinicia a contagem.

Antes de limpar o PVC, o gerenciador deve confirmar que a sessão não está executando um turno nem aguardando interação, que o worktree não tem alterações locais ou commits ainda não publicados e que o histórico foi preservado fora do volume. Esses critérios são uma proposta para evitar perder trabalho feito após abrir o PR/MR. Se uma verificação falhar, a sessão continua disponível e a interface indica o motivo. A limpeza deve ser retomável após falha e voltar a verificar a elegibilidade se houver nova atividade. A política da classe de armazenamento precisa ser verificada para confirmar que remover o PVC libera também o volume subjacente. [Volumes persistentes do Kubernetes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)

Depois da limpeza, a sessão arquivada continua na lista com histórico e link do PR/MR. Retomar trabalho a partir da branch remota é uma operação nova, pois o ambiente original foi removido.

O arquivamento reserva uma transição exclusiva antes de interromper o executor. Um turno ativo ou aprovação pendente bloqueia o pedido e aparece como motivo na interface. Com o worktree estável, verificar alterações locais e commits não publicados. Gravar o histórico no PostgreSQL e conferir a identidade do PVC antes de pedir a remoção com precondição de UID. Reconciliar finalizers e verificar a remoção do PV e a liberação de armazenamento antes de concluir. Testar retomada simultânea, falhas após gravar o histórico e após pedir exclusão, e preservação de volumes alheios.

A lista destaca sessões paradas que ainda retêm um PVC. O lembrete mostra há quanto tempo a sessão está parada, se há um PR/MR vinculado e se existe algum impedimento para limpar o volume. O usuário pode retomar a sessão ou pedir o arquivamento. O arquivamento manual encerra qualquer executor ainda associado, preserva o histórico e aplica as mesmas verificações de preservação de trabalho antes de liberar o volume. A janela de 24 horas e a existência de PR/MR são critérios do arquivamento automático. A frequência e o canal dos lembretes seguem em aberto.

## Alternativas consideradas

| Alternativa | Avaliação e decisão |
| --- | --- |
| Chat próprio pela API do OpenCode com TUI nativa | Daria controle sobre a interface móvel, o layout lado a lado e os medidores, com custo de manter a renderização dos eventos e a recuperação do histórico. O autor escolheu testar primeiro o chat oficial. A decisão volta à pauta se o protótipo não atender ao fluxo aprovado. |
| Chat derivado da saída do terminal | Reaproveitaria a exibição do terminal, mas dependeria de interpretar texto e estados de tela para reconstruir mensagens e aprovações. O brief aponta risco de repetir as falhas de parser do Vibe Code. |
| Conversas espelhadas entre dois processos | Daria independência às interfaces, com risco de divergência na ordenação, nas aprovações e no cancelamento. O requisito aprovado é operar a mesma sessão nas duas interfaces. |
| Um processo do OpenCode compartilhado no cluster | Reduziria o custo de manter várias sessões abertas. O autor escolheu um pod por sessão, que permite aplicar limites e interromper ou reiniciar um executor individual. Uma falha do processo compartilhado afetaria todas as sessões ligadas a ele. |
| PVC compartilhado com uma pasta por sessão | Diminuiria o custo de provisionamento e facilitaria compartilhar capacidade de disco. O autor manteve um PVC por sessão para isolar consumo e reduzir o alcance de erros de limpeza. Num cluster com vários nós, o volume compartilhado também dependeria dos modos de acesso da classe de armazenamento. |
| Atualizar o OpenCode assim que sair cada versão | Entregaria novidades mais cedo, com risco de incompatibilidade durante sessões ativas. O brief propõe testar versões candidatas e atualizar depois de verificar a continuidade e a recuperação das sessões. |
| Empacotar um executor local com Tauri ou instalar um serviço local separado | Ofereceria execução no PC, ao custo de manter um segundo caminho de instalação, execução e armazenamento. Depois da revisão de escopo, o autor escolheu usar Tauri para abrir a interface do serviço remoto. |
| SQLite no gerenciador | Exigiria apenas um volume para o banco, mas o plano teria de ser revisto para múltiplas instâncias do gerenciador. O autor escolheu usar o PostgreSQL já disponível no cluster. |
| Backend em Go e frontend em TypeScript | Permitiria usar o cliente Kubernetes em Go. O autor escolheu TypeScript nos dois lados com Bun, o que permite compartilhar os tipos dos contratos do gerenciador. |
| Adaptação do T3 Code ou do Vibe Code | T3 Code oferece uma referência de acesso à mesma conversa em múltiplos dispositivos. Vibe Code oferece padrões de eventos, terminal e contexto. Avaliar componentes reaproveitáveis pelos testes da TUI e pelo isolamento de pods. A migração de dados do Vibe Code é uma decisão separada. |

## Plano detalhado de implementação

### Contratos da primeira entrega

- **Admissão.** Criar ou retomar uma sessão reserva uma vaga em uma transação que serializa a decisão por ambiente. Solicitações repetidas com a mesma chave de operação recuperam o mesmo resultado. O provisionamento ocorre depois da reserva. A vaga fica ocupada durante provisionamento e parada até o gerenciador confirmar que o executor encerrou. A reconciliação trata falhas entre o banco e o cluster.
- **Estado.** O registro associa o ID interno ao UID do pod, ao PVC e ao ID da sessão no OpenCode. A API lista sessões e vagas e oferece criação, retomada, parada e arquivamento. A resposta diferencia estado do executor, atividade do agente e estado de conexão do cliente.
- **Conversa.** O OpenCode é a fonte do histórico ativo, das permissões e da ordenação de turnos. Ao reconectar, recuperar o estado atual e reconciliar eventos pelos identificadores disponíveis na versão escolhida. O terminal usa um fluxo próprio para renderizar a TUI. O chat e a TUI só são expostos mediante autorização para a sessão.
- **Arquivamento.** Bloquear novas ações durante o encerramento, confirmar estado e publicação do worktree, gravar o histórico e o link do PR/MR no PostgreSQL e só então solicitar remoção do PVC. A operação pode ser repetida após falha. Atualizar a tela com o motivo quando houver trabalho pendente ou a remoção ainda não tiver sido confirmada.
- **Extensões e uso.** Exibir o valor efetivo e documentar a precedência das fontes de configuração. Informar se a recarga está pendente, aplicada ou falhou, com recuperação da última versão funcional. A quota do Go é da assinatura e mostra indisponibilidade e horário da última atualização. A compactação resume parte da conversa para reduzir o contexto usado. Mostrar a estimativa até o limiar em tokens quando houver dados do modelo e da configuração efetiva. Credenciais ficam no servidor.

### Ordem das entregas

| Fase | Arquivos | Entrada e saída |
| --- | --- | --- |
| Prova dos clientes oficiais | `prototypes/opencode/kubernetes.yaml`, `prototypes/opencode/README.md` | Usar o candidato estável fixado. Registrar sincronização, aprovação, reconexão e persistência. Cancelamento e restrição de criação permanecem no teste do transporte. |
| Gerenciador e admissão | `migrations/001_initial.sql`, `src/server/{index,sessions,kubernetes}.ts`, `src/web/{app.ts,index.html,styles.css}`, `test/sessions.test.ts` | Executar `bun run check` e `bun test` com PostgreSQL isolado. Provar uma vaga disputada, parada e retomada no K3s com histórico e PVC preservados. |
| Transporte autenticado | `src/server/{auth,opencode,terminal}.ts`, `src/web/session.ts`, `deploy/kubernetes.yaml` | Partir da sessão compartilhada e da admissão testadas. Provar autorização HTTP/WebSocket, cancelamento, layout simultâneo e impossibilidade de contornar a admissão. |
| Retenção e arquivamento | `src/server/{archive,git}.ts`, `test/archive.test.ts` e migração de retenção | Partir do ciclo de vida e da autorização testados. Provar histórico durável e exclusão segura em falhas parciais, inclusive concorrência com retomada. |
| Configurações e integrações | `src/server/{configuration,usage,git}.ts`, `src/web/settings.ts`, `deploy/runner.Dockerfile` | Validar quota e contexto, extensão defeituosa, Git e atualização da imagem. Verificar capacidade sob carga antes da liberação regular. |
| Distribuição | PWA (`sw.js`, `manifest.webmanifest`), `src-tauri/`, `.github/workflows/tauri-client.yml` | Implementados; instalar cada cliente e validar login, retomada e gerenciamento pelo serviço remoto. |

### Estado da implementação e arquivos (reconciliado em 2026-12-05)

O repositório já implementa a primeira entrega. A tabela reflete a árvore real; os nomes propostos antes (`routes.ts`, `db.ts`, `archive.ts`, `git.ts`, `configuration.ts`, `usage.ts`, `shared/contracts.ts`, `web/session.ts`, `test/archive.test.ts`, `test/remote.e2e.ts`) foram consolidados nos módulos abaixo e não existem como arquivos separados.

| Arquivo | Estado e responsabilidade |
| --- | --- |
| `package.json`, `bun.lock`, `tsconfig.json` | Existem. Scripts: `start`, `check` (`tsc --noEmit`), `test` (`bun test`), `tauri*`. Não há script `build`: o Bun empacota os ativos web na inicialização do servidor. Bun 1.4.5 fixado nos Dockerfiles. |
| `.gitignore`, `.env.example` | Existem. Variáveis lidas pelo servidor: `DATABASE_URL`, `HARNESS_NAMESPACE`, `HARNESS_CAPACITY`, `PORT`, `HARNESS_BIND_ADDRESS`, `HARNESS_PUBLIC_URL`, `HARNESS_AUTH_SECRET` (mín. 32 bytes), `HARNESS_PREVIEW_DOMAIN`, `HARNESS_{GITHUB,GOOGLE}_{CLIENT_ID,CLIENT_SECRET,CALLBACK_PATH}`, `HARNESS_GOOGLE_ALLOWED_EMAILS`, `HARNESS_GOOGLE_OWNER`, `HARNESS_ALLOWED_ACCOUNTS`, `HARNESS_ENABLE_TERMINAL`, `HARNESS_SSH_HOST`. No cluster, o Secret usa `GOOGLE_OAUTH_CLIENT_ID/SECRET` e o manifesto os mapeia para `HARNESS_GOOGLE_*`. |
| `migrations/001`–`009` | Existem: inicial, auth, archive, provider_settings, session_repositories, session_pull_requests, session_activity_retention, session_transcripts, session_resume_retention. Estados de sessão: `starting`, `running`, `stopping`, `stopped`, `archiving`, `archived`; `archiving` também ocupa vaga. |
| `src/server/index.ts` | Serviço HTTP, rotas (`/api/sessions`, `/api/sessions/:id/{stop,resume,archive,pull-request,pull-request/status,preview,terminal,history,permissions,context,status,prompt,command,suggestions,files,interrupt}`, `/api/pull-requests`, `/api/settings/*`, `/api/{github,gitlab}/repositories`, `/api/repository/branches`, `/auth/*`) e execução das migrations. |
| `src/server/sessions.ts`, `kubernetes.ts` | Admissão serializada, ciclo de vida, retenção, criação de PR/MR transacional (exige sessão parada, envia a branch pelo executor e só então chama o provedor) e gerência de pod, PVC e acesso interno. |
| `src/server/opencode.ts`, `conversation-proxy.ts`, `terminal.ts`, `preview-auth.ts` | Integração com o OpenCode fixado, proxy autenticado restrito ao ID gerenciado, TUI por WebSocket e links de preview assinados. |
| `src/server/auth.ts`, `providers.ts`, `src/shared/session-retention.ts` | Login GitHub/Google, credenciais criptografadas de provedores, LiteLLM, OpenCode Go (quota), catálogos, GitHub/GitLab (repositórios, branches, criação e status de PR/MR) e regra de arquivamento automático. |
| `src/web/{index,conversation,settings,pull-requests,terminal}.html` e `.ts`, `styles.css`, `sw.js` | Interface responsiva (lista de sessões com estado visual, diálogo de criação de PR/MR, chat/TUI/ambos, configurações, painel de PRs, PWA, temas). |
| `Dockerfile`, `deploy/*`, `src-tauri/`, `.github/workflows/` | Implantação K3s, imagem do executor, clientes Tauri/Android e CI. |
| `test/*.test.ts` | Nove arquivos. Testes que dependem de PostgreSQL são ignorados sem `HARNESS_TEST_DATABASE_URL`. Não há suíte Playwright; o fluxo móvel segue em homologação manual (`docs/homologation.md`). |

### Verificação

1. `bun run check` e `bun test` (com `HARNESS_TEST_DATABASE_URL` para os testes de PostgreSQL). Fora do sandbox, 24 testes passam e 7 dependem do banco.
2. Na versão fixada do OpenCode, comprovar chat ↔ TUI em um único ID, envios concorrentes, aprovação, cancelamento, eventos inválidos e reconexão móvel. Evidência e pendências em `docs/homologation.md`.
3. Trocar o pod durante um turno e comprovar que worktree e histórico reaparecem.
4. Disputar a última vaga, parar com PVC preservado, testar arquivamento automático após 24 h e interrupção entre gravar o histórico e excluir o volume.
5. Parar uma sessão com repositório, criar o PR/MR pela lista e conferir branch publicada, link e arquivamento posterior.
6. Testar a quota do Go, a compactação e a recuperação de extensão defeituosa; medir latência, memória, disco e CPU na VM.
