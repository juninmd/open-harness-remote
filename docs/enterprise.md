# Uso em empresa (vários usuários)

Este guia descreve como operar o Harness Remote para uma equipe ou empresa. O que está implementado vem do código deste repositório e tem teste automatizado. O que depende de um cluster real **não foi validado aqui**: veja [Limites conhecidos](#limites-conhecidos).

## Arquitetura recomendada

- **Cluster Kubernetes gerenciado e dedicado** (EKS, GKE, AKS ou equivalente) com um CNI que aplique `NetworkPolicy` (Calico, Cilium, GKE Dataplane V2; o K3s padrão também aplica).
- **Pool de nós só para sessões**: `HARNESS_NODE_SELECTOR` e `HARNESS_TOLERATIONS` mantêm o código dos agentes longe do manager. Com um autoscaler, o pool cresce e encolhe com a demanda.
- **Runtime sandbox opcional** (gVisor, Kata): `HARNESS_RUNTIME_CLASS` aponta uma `RuntimeClass` do cluster. É a defesa mais forte contra escape de container.
- **PostgreSQL gerenciado** com backup automático; o manager só guarda estado ali (e nos PVCs das sessões).
- **StorageClass de rede** (EBS, PD, Azure Disk) via `HARNESS_STORAGE_CLASS`. `local-path` prende cada sessão a um nó.
- **Ingress com TLS** e DNS curinga se usar a prévia web.
- **Gateway de LLM com chave por usuário** (por exemplo LiteLLM) cadastrado como provider, para ter custo e limite por pessoa. O Harness não mede custo de LLM.

## Login corporativo (OIDC)

Qualquer IdP OpenID Connect serve, com endpoints explícitos (sem discovery). Registre o callback `<HARNESS_PUBLIC_URL>/auth/oidc/callback` e configure:

| Variável | Para quê |
|---|---|
| `HARNESS_OIDC_CLIENT_ID`, `HARNESS_OIDC_CLIENT_SECRET` | credenciais do app no IdP |
| `HARNESS_OIDC_AUTHORIZE_URL`, `HARNESS_OIDC_TOKEN_URL`, `HARNESS_OIDC_USERINFO_URL` | endpoints (HTTPS obrigatório) |
| `HARNESS_OIDC_ALLOWED_DOMAINS` | domínios de e-mail aceitos, por exemplo `acme.com,acme.com.br`. Quem tem e-mail verificado nesses domínios entra como `oidc:<sub>` |
| `HARNESS_OIDC_SCOPE` | padrão `openid email profile` |
| `HARNESS_OIDC_NAME` | texto do botão, padrão "SSO corporativo" |
| `HARNESS_OIDC_REQUIRE_VERIFIED_EMAIL` | `0` só para IdP que **omite** `email_verified` e emite e-mails que o usuário não controla (tenant único). Um `email_verified:false` explícito é sempre recusado |
| `HARNESS_OIDC_DENIED_ACCOUNTS` | contas `oidc:<sub>` bloqueadas mesmo com domínio permitido; vale a cada requisição, inclusive para sessões já abertas |

Sem `HARNESS_OIDC_ALLOWED_DOMAINS`, só entram as contas `oidc:<sub>` listadas em `HARNESS_ALLOWED_ACCOUNTS`. O domínio precisa casar exatamente (`ana@evil.acme.com` não entra). Exemplos de endpoints, a conferir na documentação do seu IdP:

- Keycloak: `https://<host>/realms/<realm>/protocol/openid-connect/{auth,token,userinfo}`
- Okta: `https://<org>.okta.com/oauth2/v1/{authorize,token,userinfo}`
- Entra ID: `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/{authorize,token}` e `https://graph.microsoft.com/oidc/userinfo`. **Teste antes:** o userinfo do Entra pode não devolver `email` para todas as contas; sem ele o login por domínio falha e só sobram contas listadas em `HARNESS_ALLOWED_ACCOUNTS`

GitHub e Google continuam funcionando em paralelo. Uma sessão de navegador dura 8 h.

## Administradores, auditoria e desligamento de pessoas

`HARNESS_ADMIN_ACCOUNTS=github:1,oidc:abc` define os administradores. Para descobrir o seu identificador, entre e leia `account` em `GET /api/auth`. Não há tela de administração ainda; a API responde JSON e só mostra contagens e linhas de auditoria, nunca conversas nem credenciais:

| Rota | O que faz |
|---|---|
| `GET /api/admin/overview` | capacidade, vagas ocupadas e sessões por conta e estado |
| `GET /api/admin/audit?limit=50&before=<id>` | login e eventos de sessão, mais novos primeiro, paginado |
| `POST /api/admin/accounts/revoke` `{"owner":"oidc:abc"}` | encerra todos os logins daquela conta (ela pode entrar de novo, a menos que esteja em `HARNESS_OIDC_DENIED_ACCOUNTS`) |

O log de auditoria guarda logins bem-sucedidos, criação, parada, retomada e arquivamento de sessões, PRs abertos pela interface e revogações. Não registra logins recusados, leituras do admin nem PRs pedidos pelo agente. `HARNESS_AUDIT_RETENTION_DAYS` (padrão 90) controla a retenção.

**Desligamento:** desabilite a pessoa no IdP, coloque `oidc:<sub>` em `HARNESS_OIDC_DENIED_ACCOUNTS` (reinicia o manager) e chame `revoke`. Sem isso, um login já emitido vale até 8 h e a pessoa entra de novo enquanto o IdP aceitar. Reduzir a lista de domínios não derruba logins já emitidos por eles. As sessões e os PVCs dela continuam existindo; pare ou arquive-os pelo banco ou pelo `kubectl` se for preciso.

## Limites por conta e capacidade

- `HARNESS_CAPACITY`: sessões simultâneas no ambiente inteiro.
- `HARNESS_MAX_SESSIONS_PER_ACCOUNT` (padrão 0, sem limite): sessões ativas por conta. Sem isso uma pessoa pode ocupar todas as vagas. Parar uma sessão libera a vaga.
- `ResourceQuota` do namespace de sessões (em `deploy/kubernetes.yaml`): teto duro de pods, volumes, CPU e memória. Ajuste ao tamanho do seu `HARNESS_CAPACITY`.

## Marketplace de MCPs da empresa

O administrador mantém um catálogo de servidores MCP aprovados (tabela `harness_mcp_catalog`, migração `013`). Cada pessoa vê a lista em **Configurações → MCP → Recomendados pela empresa**, adiciona o servidor com um clique e cola a própria chave de API quando o catálogo pede uma.

- `HARNESS_MCP_POLICY=open` (padrão): o catálogo só recomenda; qualquer MCP continua permitido.
- `HARNESS_MCP_POLICY=curated`: só entram MCPs embutidos (Context7, GitHub, GitLab, Playwright, harness) e URLs do catálogo. O que não está na lista é recusado ao salvar e descartado ao iniciar o pod.
- Primeiro start: o catálogo é semeado só se a tabela estiver vazia (Linear somente leitura, Linear com escrita, Atlassian desligado). Depois disso o administrador é a fonte da verdade.
- A chave pessoal é cifrada por conta (mesmo cofre dos providers), nunca volta para o navegador (só o aviso "chave salva") e chega ao pod como variável de ambiente, referenciada no OpenCode por `{env:HARNESS_MCP_TOKEN_<ID>}`. Sem chave, o servidor entra `disabled`. A chave fica ligada ao **id** do catálogo: se o administrador trocar a URL de um id existente, quem já tem chave salva passa a enviá-la ao novo endereço. Troque o id ao mudar de endpoint.

```sh
# listar (inclui desligados)
curl -fsS -H "Cookie: $SESSION" $HOST/api/admin/mcp-catalog
# cadastrar ou atualizar
curl -fsS -X PUT -H "Cookie: $SESSION" -H "Content-Type: application/json" $HOST/api/admin/mcp-catalog/sentry \
  -d '{"title":"Sentry","description":"Erros em produção","category":"Observabilidade","url":"https://mcp.example.com/mcp","auth":"bearer","risk":"medium","enabled":true}'
# remover
curl -fsS -X DELETE -H "Cookie: $SESSION" $HOST/api/admin/mcp-catalog/sentry
```

Só HTTPS, sem credenciais, query ou fragmento na URL. No modo `curated` os embutidos só valem exatamente como o Harness os gera (sem argumentos, variáveis ou cabeçalhos extras; o GitLab, só no domínio configurado pela pessoa), e nenhum servidor pode referenciar `{env:HARNESS_MCP_TOKEN_*}` por conta própria. Cada alteração entra na auditoria (`admin.mcp-catalog.upsert|delete`).

## Isolamento das sessões

- Cada sessão tem pod, volume e segredos próprios, e as contas só enxergam as próprias sessões.
- `NetworkPolicy` (`deploy/kubernetes.yaml`): os pods de sessão não aceitam tráfego de entrada e só saem para DNS, o callback do manager e a internet pública (todas as portas; IPv6 fica bloqueado). Faixas privadas, endereços privados dos nós e os serviços de metadados da nuvem (169.254.169.254, 168.63.129.16) ficam bloqueados. **IPs públicos dos nós não** estão na lista: em um K3s de nó único exposto, feche kubelet e API no firewall. Um gateway de LLM dentro do cluster precisa de uma regra `to:` própria; o DNS usa só o `kube-dns` do `kube-system` (NodeLocal DNS e OpenShift pedem ajuste).
- Endurecimento padrão dos pods: `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, capability `NET_RAW` removida e `enableServiceLinks: false`. O runner continua rodando como root, como a imagem sempre rodou. `HARNESS_POD_HARDENING=0` volta ao comportamento antigo se uma imagem personalizada quebrar.

## Métricas

`HARNESS_METRICS_TOKEN` (32+ bytes) liga `GET /metrics` em formato Prometheus, protegido por `Authorization: Bearer`. Sem o token a rota responde 404. Não a publique no Ingress; faça o scrape pelo Service interno. Séries: `harness_sessions{state}`, `harness_capacity_slots`, `harness_occupied_slots`, `harness_routines_paused`, `harness_routine_runs{status}`, `harness_process_uptime_seconds`. Sugestão de alerta: `harness_occupied_slots / harness_capacity_slots > 0.9` por 15 minutos.

## Checklist de implantação

1. Cluster com CNI que aplique NetworkPolicy; teste com um pod de sessão tentando alcançar `169.254.169.254` e outro pod do cluster (deve falhar).
2. Pool de nós, `StorageClass` de rede e, se houver, `RuntimeClass`.
3. PostgreSQL gerenciado, com backup e teste de restauração.
4. `HARNESS_AUTH_SECRET` (32+ bytes) e os segredos de OIDC em um cofre.
5. `HARNESS_CAPACITY`, `HARNESS_MAX_SESSIONS_PER_ACCOUNT` e o `ResourceQuota` coerentes entre si.
6. `HARNESS_ADMIN_ACCOUNTS` com pelo menos duas pessoas.
7. Scrape do `/metrics` e alerta de ocupação.
8. Rollback: a imagem anterior do manager funciona com o banco novo, porque a migração `012_audit_log.sql` só cria uma tabela.

## Limites conhecidos

- **Nada disto foi exercitado em cluster real.** Os testes cobrem o código (quota, OIDC, auditoria, admin, métricas, formato dos pods e dos manifestos). A aplicação efetiva da `NetworkPolicy`, do `RuntimeClass` e do seccomp depende do seu cluster; use o checklist acima.
- **O manager roda com uma réplica.** O cache da senha dos executores, os port-forwards da prévia e os observadores de push ficam na memória do processo; mais de uma réplica não foi avaliada.
- **Cada chamada ao OpenCode passa por `kubectl`** (2 processos após a PR #22). Para dezenas de usuários simultâneos, meça antes de dimensionar.
- **O catálogo de MCPs se gerencia só pela API** (sem tela). Entradas com `auth: oauth` (Atlassian, por exemplo) exigem login interativo e não foram validadas dentro do pod; por isso o Atlassian nasce desligado. A política `curated` descarta também MCPs que a pessoa já tinha salvos.
- **Sem tela de administração, sem cota de custo de LLM e sem papéis além de administrador e usuário.**
- O acesso por domínio confia no IdP: o e-mail precisa ser verificado, a menos que você desligue essa exigência.
