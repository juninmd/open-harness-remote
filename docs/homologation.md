# Homologação do Harness Remote

Este arquivo registra o que foi executado de verdade, em que ambiente, e o que continua sem prova. Para repetir a rodada, siga [Homologação local](../README.md#homologação-local).

## Rodada de 2026-12-21: revisão geral em Kubernetes local

**Ambiente:** k3s `v1.35.0` em Docker, PostgreSQL 17, OpenCode `2.4.5` (binário oficial, SHA256 conferido) e o provedor local `deploy/mock-llm.ts`. O navegador foi o Chromium, em 1440×900 e 390×844, com HTTPS pelo `deploy/minikube-proxy.ts`.

**Diferenças para o ambiente publicado:** a rede do ambiente bloqueia parte dos repositórios de pacotes, então as imagens foram construídas a partir de variantes dos Dockerfiles. A do gerenciador usou Ubuntu no estágio final. A do executor ficou sem Go, Rust, Playwright, gcloud, kubectl e Helm. O código do projeto dentro delas é o mesmo. **Os dois Dockerfiles originais não foram construídos nesta rodada.**

| O que foi testado | Resultado |
|---|---|
| `deploy/homologate.ts`: login por token, settings, criação de sessão, chat, diff, troca de modelo, catálogos | Todas as verificações passaram |
| `deploy/homologate-tui.ts`: TUI real por WebSocket, com escrita e leitura | Todas as verificações passaram |
| Conversa pelo navegador, com medidor de contexto | Passou |
| `[tool]`: cartão de autorização, permitir, resultado de volta ao modelo | Passou |
| `[question]`: cartão de pergunta, resposta, agente continua | Passou |
| Comando `/init`, menção `@arquivo` e anexo de imagem de 3,8 MB | Passou |
| Diff com arquivo renomeado, com espaços e com acentos | Passou |
| Prévia web em subdomínio isolado, com WebSocket no subprotocolo `vite-hmr` | Passou |
| TUI aberta no desktop e reaberta no celular | Passou, com a tela redesenhada em 44 colunas |
| Parar, retomar e arquivar | Passou; parar caiu de cerca de 36 s para cerca de 5 s |

### Defeitos que só apareceram no cluster

- A imagem do executor não copiava `secret-redactor.ts`, e o proxy da conversa reiniciava em laço. Nenhuma sessão nova ficaria pronta com uma imagem reconstruída.
- As perguntas do agente usavam `/question`, que não existe no OpenCode 2.4.5. A versão fixada usa formulários (`/form`).
- Comandos `/` e menções a arquivos chamavam rotas ou campos que a versão fixada recusa.
- O medidor de contexto nunca recebia o tamanho da janela, porque `/api/provider` não traz os modelos.
- A TUI ignorava o modelo padrão do usuário e selecionava o primeiro do catálogo, que é público.
- O proxy da conversa ignorava `SIGTERM`, e cada parada esperava os 30 s de tolerância.

### Sem prova nesta rodada

- Login OAuth (GitHub, Google, OIDC) e GitHub App.
- Clone de repositório privado, push e abertura de PR ou MR a partir do cluster.
- Inferência com provedores reais; as respostas vieram do provedor local.
- Clientes Tauri e Android em aparelho físico.
- Notificações push em aparelho físico.

## Rodadas anteriores

### 2026-12-07: PR pedido pelo agente, sem cluster

O executor rodou como processos no host, com OpenCode `2.4.5`, PostgreSQL 17 e um repositório descartável no GitHub real. O agente fez um commit, chamou `create_pull_request`, e o gerenciador validou o token, enviou a branch e abriu o PR. O container do OpenCode não recebeu token Git. A rodada mostrou que `codemode: false` é necessário no servidor MCP `harness`; sem ele o modelo não enxerga a tool.

### 2026-12-05: minikube de ponta a ponta

Minikube `v1.39.0` com Kubernetes `v1.37.0` e as imagens originais. Passaram: conversa, aprovação de ferramenta, TUI, prévia web, ciclo de vida e transcrição de sessão arquivada. Também passou o fluxo do GitHub com um repositório descartável: clone, commit, push, PR e arquivamento.

## Roteiro pendente: GitHub App pelo celular

1. Registre o GitHub App com callback `${HARNESS_PUBLIC_URL}/auth/github-app/callback`, "Expire user authorization tokens" ligado e as permissões Contents (R/W), Pull requests (R/W), Checks (R), Actions (R, logs do CI) e Metadata (R).
2. Defina `HARNESS_GITHUB_APP_CLIENT_ID` e `HARNESS_GITHUB_APP_CLIENT_SECRET` no cluster.
3. No celular, entre e toque em "Conectar GitHub". A busca deve listar os repositórios autorizados.
4. Toque em um repositório sem workspace. A sessão deve abrir com o compositor já disponível.
5. Escolha o modelo e envie o prompt enquanto o pod sobe. O prompt deve ficar na fila e ser enviado quando a sessão estiver pronta.
6. Toque em "Abrir PR". A branch deve ser enviada e o PR criado.
7. Depois de 8 h, repita o passo 3 sem reconectar. O token deve ser renovado uma única vez.
8. Toque no mesmo repositório na home. O workspace existente deve abrir, sem criar outro.
