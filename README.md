<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/web/brand/logotype-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="src/web/brand/logotype-light.svg">
    <img src="src/web/brand/logotype-light.svg" alt="Harness Remote" width="520">
  </picture>
</p>

# Harness Remote

[![CI](https://github.com/juninmd/open-harness-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/juninmd/open-harness-remote/actions/workflows/ci.yml)
[![Tauri client](https://github.com/juninmd/open-harness-remote/actions/workflows/tauri-client.yml/badge.svg)](https://github.com/juninmd/open-harness-remote/actions/workflows/tauri-client.yml)
![Bun 1.4.5](https://img.shields.io/badge/Bun-1.4.5-black)
![React 19](https://img.shields.io/badge/React-19-149eca)

Controle sessões do [OpenCode](https://opencode.ai) que rodam em pods Kubernetes **direto do celular**. Cada sessão tem pod e volume próprios: o notebook pode desconectar e o agente continua trabalhando no cluster. A interface é uma PWA (também há clientes Tauri para desktop e Android) que mostra a conversa, aprova ações do agente, abre PRs e dá acesso à TUI e à prévia web da sessão.

<p align="center">
  <img src="docs/img/mobile-sessoes.png" alt="Tela inicial no celular: escolher repositório, capacidade e aviso de arquivamento" width="240">
  <img src="docs/img/mobile-conversa.png" alt="Conversa no celular com plano do agente, artefato e cartão de autorização" width="240">
  <img src="docs/img/mobile-companion.png" alt="Companion mobile com autorizações e uma pergunta do agente para responder" width="240">
</p>

## O que você faz com ele

| Objetivo | Como |
|---|---|
| **Começar rápido** | Um toque num repositório GitHub/GitLab abre (ou retoma) o workspace e já entra na conversa enquanto o executor sobe. |
| **Acompanhar e aprovar** | Chat sincronizado com o OpenCode, `/comandos`, `@menções`, medidor de contexto e cartões de autorização (também no companion e por push). |
| **Entregar** | O agente pede o PR pela tool `create_pull_request`; o manager envia a branch e abre o PR/MR sem expor credenciais Git ao pod. |
| **Publicar artefatos** | O agente usa `publish_artifact` para publicar dashboards, diagramas, gráficos e specs versionados, renderizados com sandbox e CSP estrita no painel **Artefatos**. |
| **Inspecionar** | Diff do workspace, TUI real via WebSocket e prévia web em subdomínio isolado. |
| **Ver o fluxo** | Quadro Kanban em `/board` com colunas por estado real, filtros, movimentação de cards e sync opcional com labels de issues GitHub/GitLab. |
| **Receber avisos** | Inbox unificado em `/inbox` com aprovações pendentes de todas as sessões ativas (Permitir uma vez / Permitir sempre / Recusar), falhas, sessões paradas, PRs e sync, além de notificações Web Push com VAPID quando o agente pede aprovação ou termina um turno. |
| **Configurar uma vez** | Providers, modelos, agentes, skills, plugins, MCPs e instruções globais por conta, cifrados no PostgreSQL. |

<p align="center">
  <img src="docs/img/desktop-sessoes.png" alt="Visão geral no desktop com capacidade, sessões e filtro por repositório" width="49%">
  <img src="docs/img/desktop-conversa.png" alt="Conversa no desktop com autorização, pergunta do agente e Inspector" width="49%">
  <img src="docs/img/desktop-diff.png" alt="Alterações do workspace com árvore de arquivos, validação e comentário para o agente" width="49%">
  <img src="docs/img/desktop-artefatos.png" alt="Painel de artefatos com a prévia de uma página HTML publicada pelo agente" width="49%">
  <img src="docs/img/desktop-quadro.png" alt="Quadro com cinco colunas e as sessões nas colunas Em execução e Em revisão" width="49%">
  <img src="docs/img/desktop-providers.png" alt="Providers: tema, modo de permissão e instruções globais" width="49%">
</p>

<p align="center"><sub>Prints de 24/12/2026, antes da tela Ambiente, do seletor de permissão na conversa e do limite diário de tokens, na pilha de testes do repositório: PostgreSQL e gerenciador reais, com cluster e OpenCode simulados.</sub></p>

<details>
<summary>TUI e prévia web, que precisam de um pod de verdade</summary>

<p align="center">
  <img src="docs/img/desktop-tui.png" alt="TUI real do OpenCode no navegador" width="49%">
  <img src="docs/img/desktop-previa.png" alt="Prévia web do servidor que roda na sessão, com WebSocket ativo" width="49%">
  <img src="docs/img/mobile-tui.png" alt="TUI do OpenCode ajustada à tela do celular" width="200">
</p>

<p align="center"><sub>Homologação local de 21/12/2026, com pods em Kubernetes e OpenCode 2.4.5. As cores são do tema anterior.</sub></p>

</details>

A lista completa de recursos está em [docs/features.md](./docs/features.md).

## Como funciona

```mermaid
flowchart LR
  Phone[Celular / navegador] -- HTTPS + OAuth --> Manager[Gerenciador Bun]
  Manager --> DB[(PostgreSQL)]
  Manager -- kubectl --> Pod
  subgraph Pod[Pod da sessão]
    Init[init: skills, clone, instruções] --> OC[OpenCode :4096]
    OC --- Proxy[proxy da conversa :14100]
  end
```

- **Servidor** (`src/server`): Bun, sem framework; rotas em `index.ts`, ciclo de vida em `sessions.ts` + `kubernetes.ts`, configurações cifradas em `providers.ts`.
- **Cliente** (`src/web`): React 19 + TypeScript + Vite, [`@juninmd/sonido`](https://github.com/juninmd/sonido) + Tailwind v4, páginas carregadas sob demanda (a entrada tem ~100 kB gzip; xterm só entra na TUI).
- **Mapa para contribuidores e agentes de IA**: [AGENTS.md](./AGENTS.md).

## Arquitetura e segurança

- O gerenciador Bun autentica no PostgreSQL e opera Kubernetes com um ServiceAccount de permissões limitadas ao namespace `harness-sessions`.
- Cada sessão recebe pod, PVC e segredos próprios. O token de clone fica no init container; a publicação da branch usa um pod auxiliar curto. Nenhum dos dois expõe o token ao processo do agente. A TUI usa um proxy local restrito ao ID da conversa para impedir que comandos como `/new` escapem da sessão gerenciada.
- Sessões ficam isoladas por identidade OAuth. O acesso remoto exige HTTPS e OAuth.
- Uso em empresa: login OIDC por domínio, administradores com API de visão geral e auditoria, limite de sessões por conta, pods endurecidos (seccomp, RuntimeClass, pool de nós), `NetworkPolicy`, `ResourceQuota` e `/metrics` Prometheus. Guia e limites em [docs/enterprise.md](./docs/enterprise.md).
- A admissão é serializada no PostgreSQL. Sessões paradas liberam capacidade após a remoção do pod, preservando seu PVC para retomada.

## Configuração essencial

| Variável | Para que serve |
|---|---|
| `DATABASE_URL`, `HARNESS_NAMESPACE`, `HARNESS_CAPACITY`, `PORT` | Obrigatórias: banco, namespace das sessões, sessões simultâneas e porta. |
| `HARNESS_PUBLIC_URL` | URL HTTPS pública (necessária para OAuth e acesso remoto). |
| `HARNESS_AUTH_SECRET` | 32+ bytes; assina sessões e cifra as chaves dos providers no PostgreSQL. |
| `HARNESS_ALLOWED_ACCOUNTS`, `HARNESS_GITHUB_CLIENT_ID/SECRET` | Allowlist e OAuth GitHub (Google é opcional). |
| `HARNESS_INTERNAL_URL` | Origem do manager dentro do cluster; habilita as tools `create_pull_request`, `publish_artifact` e `request_secret` do agente. |
| `HARNESS_PREVIEW_DOMAIN` | Domínio wildcard da prévia web (exige DNS, TLS e Ingress). |
| `HARNESS_ENABLE_TERMINAL=1` | Libera a TUI e o shell da sessão no navegador. |
| `HARNESS_ENABLE_VSCODE=1` | Libera o VS Code no navegador quando `code-server` está na imagem do executor. |
| `HARNESS_PUSH_ENABLED=0`, `HARNESS_PUSH_VAPID_PUBLIC/PRIVATE` | Desliga as notificações push ou usa chaves VAPID próprias (por padrão o par é gerado e cifrado no PostgreSQL). |
| `HARNESS_ROUTINE_MAX_FAILURES` | Falhas seguidas que pausam uma rotina (padrão 3). |
| `HARNESS_METRICS_TOKEN`, `HARNESS_MCP_POLICY` | Token de 32+ bytes para `GET /metrics` e política do marketplace MCP (`open` ou `curated`). |
| `HARNESS_API_TOKEN`, `HARNESS_DEV_NO_AUTH` | Apenas homologação/desenvolvimento local. **Nunca em produção.** |

Todas as opções comentadas estão em [`.env.example`](./.env.example).

## Desenvolvimento

Requer Bun 1.4.5, PostgreSQL e um cluster Kubernetes com `kubectl` e StorageClass `local-path`. Copie `.env.example`, configure o banco, OAuth e cluster e então execute:

```sh
bun install
bun run build:web   # gera dist/web (cliente React)
bun run start
# em outro terminal, com recarga: bun run dev  (Vite em http://127.0.0.1:5173)
```

O serviço local usa `127.0.0.1` por padrão. Para permitir terminal no navegador, configure `HARNESS_ENABLE_TERMINAL=1` e execute `kubectl` em um host com `script` do util-linux. Para acesso remoto, configure `HARNESS_PUBLIC_URL` com HTTPS, um provedor OAuth e uma origem confiável. Para salvar providers, temas e credenciais, defina `HARNESS_AUTH_SECRET` com pelo menos 32 bytes; sem ele o restante da interface funciona, mas a tela de providers recusa gravações.

O cliente Tauri abre o servidor definido em `HARNESS_DESKTOP_DEFAULT_URL` no momento do build (veja [docs/deploy.md](./docs/deploy.md#5-clientes-tauri)). Os instaladores e o APK saem do workflow **Tauri client** em GitHub Actions e ficam em Artifacts por 14 dias. A aplicação não concede permissões de IPC Tauri ao conteúdo remoto.

## Homologação local

O ambiente de homologação sobe o manager, PostgreSQL, runner OpenCode real e um provedor LLM local no mesmo cluster. A autenticação usa o **API token de homologação** (`HARNESS_API_TOKEN`, valor local em `deploy/minikube.yaml`) no formulário da tela inicial, ou `Authorization: Bearer <token>` / `x-harness-token`; `HARNESS_DEV_NO_AUTH=1` só libera esse token fora de loopback. Em produção (`deploy/kubernetes.yaml`) não defina token nem `HARNESS_DEV_NO_AUTH`: o acesso remoto continua exigindo HTTPS + login GitHub OAuth.

```sh
minikube start --driver=docker --cpus=6 --memory=8192 --disk-size=30g
docker build -t harness-remote:dev .
docker pull alpine:3.22 postgres:17-alpine ghcr.io/juninmd/open-harness-remote-runner:2.4.5-tools5
minikube image load harness-remote:dev
minikube image load alpine:3.22
minikube image load postgres:17-alpine
minikube image load ghcr.io/juninmd/open-harness-remote-runner:2.4.5-tools5
kubectl apply -f deploy/minikube.yaml
kubectl apply -f deploy/mock-llm.yaml
kubectl -n harness-system rollout status deploy/harness-remote
kubectl -n harness-system port-forward svc/harness-remote 8080:80
# Validação automatizada (login por token, settings, sessão, chat, diff; depois a TUI em uma sessão ativa):
bun deploy/homologate.ts http://127.0.0.1:8080
bun deploy/homologate-tui.ts http://127.0.0.1:8080
# Em outro terminal, gere o certificado local e suba o terminador TLS:
openssl req -x509 -newkey rsa:2048 -sha256 -days 2 -nodes \
  -keyout deploy/minikube-key.pem -out deploy/minikube-cert.pem \
  -subj "/CN=*.127.0.0.1.nip.io" \
  -addext "subjectAltName=DNS:*.127.0.0.1.nip.io,DNS:vibe.127.0.0.1.nip.io"
bun deploy/minikube-proxy.ts
```

Abra `https://vibe.127.0.0.1.nip.io` e aceite o certificado autoassinado. O proxy local existe para reproduzir o comportamento do Ingress HTTPS real, inclusive **prévia web** em subdomínio isolado e **TUI via WebSocket**. O PVC das sessões usa `HARNESS_STORAGE_CLASS=standard` no minikube; em produção o padrão continua `local-path`. O mock LLM é configurado em **Providers** com URL base `http://mock-llm.harness-system.svc:8080`, chave `mock-key`, modelo `mock/echo` e modelo padrão `litellm/mock/echo`. Peça `[tool]` em uma mensagem para exercitar o fluxo de aprovação. `[question]` faz o agente perguntar e mostra o cartão de resposta. Nenhum desses manifestos, do proxy local ou do modo sem autenticação deve ser usado em ambiente compartilhado.

Outro cluster local também serve. No k3s ou no kind, importe as mesmas imagens no nó e troque `standard` pela StorageClass do cluster em `HARNESS_STORAGE_CLASS`. O resultado da última rodada está em [docs/homologation.md](./docs/homologation.md).

## Verificação

```sh
bun run check
CI=true bun test
bun run build
# Com PostgreSQL 17 real (HARNESS_TEST_DATABASE_URL) e Chromium do Playwright:
bun run test:real-stack   # integração real-stack + Playwright E2E; relatório em test-results/real-stack/report.html
```

Os testes de PostgreSQL usam `HARNESS_TEST_DATABASE_URL` para um banco isolado e criam/removem seus próprios registros. Nunca aponte esse valor para um banco com dados de produção. A suíte também cobre o renderizador Markdown seguro e a integridade estática das nove páginas web; o estado mais recente está em [homologation.md](./docs/homologation.md). O job `real-stack-e2e` do CI roda a suíte real-stack e o Playwright em todo PR.

## Documentação

- [Recursos em detalhe](./docs/features.md)
- [Implantação em um cluster](./docs/deploy.md)
- [Uso em empresa (vários usuários)](./docs/enterprise.md)
- [AGENTS.md — mapa do repositório para agentes de IA](./AGENTS.md)
- [Design aprovado](./docs/designs/opencode-remote.md)
- [Interface e design system](./docs/ui.md)
- [Protótipo navegável da proposta final](./prototypes/final-prototype/README.md)
- [Relatório de homologação](./docs/homologation.md)
- [Imagem do executor OpenCode](./deploy/runner.Dockerfile)
- [Manifesto de implantação](./deploy/kubernetes.yaml)
- [Manifesto de homologação local](./deploy/minikube.yaml)
- [Proxy HTTPS local para homologação](./deploy/minikube-proxy.ts)
- [Provedor LLM local para homologação](./deploy/mock-llm.ts)

## Licença

[MIT](./LICENSE).
