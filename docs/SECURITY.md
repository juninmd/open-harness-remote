# Segurança — fronteiras de confiança e invariantes

Este documento resume o modelo de segurança do Harness Remote e os pontos que uma mudança não pode quebrar. Operação corporativa (OIDC, cotas, NetworkPolicy, auditoria) está detalhada em `docs/enterprise.md`.

## Fronteiras de confiança

1. **Navegador ↔ gerenciador:** todo acesso remoto exige HTTPS + sessão autenticada (OAuth GitHub/Google/OIDC). POSTs validam origem; rotas públicas de login/callback/token têm rate limit por cliente. O gerenciador é a única autoridade sobre sessões, segredos e Kubernetes.
2. **Gerenciador ↔ cluster:** o manager usa um ServiceAccount limitado ao namespace de sessões e só fala com Kubernetes via `kubectl` com argumentos em array (nunca shell string). Cada sessão tem pod, PVC e Secret próprios; contas só enxergam as próprias sessões.
3. **Agente (`opencode`) dentro do pod:** é código não confiável do ponto de vista de credenciais. Fala com o OpenCode em loopback e com o manager apenas por `/internal/…` usando HMAC de curta duração. Não recebe token Git, chave de provider em texto claro além do necessário, nem acesso ao banco.
4. **Pod de validação (`<pod>-validate`):** descartável e **sem segredos**. Executa baseline, lint/typecheck/testes/build e guarda pre-push removendo tokens Git, credenciais de provider e variáveis de banco do ambiente. Testes pre-push também rodam sem token Git.
5. **Pod auxiliar de push (`<pod>-push`):** curto, detém o token Git apenas pelo tempo de enviar a branch; o `workspace` init container é o único outro lugar que vê o token no clone. O processo do agente nunca o enxerga.
6. **Externo (GitHub/GitLab, MCPs, LLM):** tokens e chaves de provider/MCP são cifrados em repouso no PostgreSQL com `HARNESS_AUTH_SECRET` (≥ 32 bytes) e injetados por sessão via Secrets. A API de settings devolve `configured: boolean`, nunca o valor.

## Invariantes de segredo

- Nunca logar, retornar em API, gravar em transcrição ou incluir em resposta de conversa/SSE/erro qualquer token, chave ou senha. Redaction cobre transcrições salvas/lidas, respostas da conversa, frames SSE, erros e logs (`src/server/utils/secret-redactor.ts`).
- Config do OpenCode só aceita referências `{env:…}`/`{file:…}` para chaves com aparência de segredo (`validateProviderUpdate`). Listas `plugins`/`instructions` são validadas antes de salvar.
- Tokens GitHub/GitLab, Telegram, VAPID e chaves do catálogo MCP têm escopo por conta; o catálogo MCP só aceita HTTPS sem credenciais/query/fragmento, e a chave pessoal fica ligada ao id do catálogo. Em política `curated`, só entram embutidos e URLs aprovadas; servidores não podem referenciar `{env:HARNESS_MCP_TOKEN_*}` por conta própria.
- Segredo pedido pelo agente (`request_secret`): o pedido leva só nome e motivo, nunca o valor. A pessoa responde em um formulário próprio; o valor é cifrado por conta, chega ao pod por stdin e entra na redaction. O processo do agente passa a ter a variável no ambiente, então só entregue o que ele pode usar. Valores com menos de 8 caracteres não são cobertos pela redaction.
- Tokens de prévia web são assinados e de curta duração, servidos em subdomínio isolado; cookies/Authorization do Harness não são repassados ao pod no VS Code.
- Nada de domínio, conta, segredo ou URL de servidor fixo no código/manifestos: tudo vem do ambiente; manifests e docs usam `example.com`.

## Permissões e validação fail-closed

- **Fail-closed:** checagem de auth, allowlist de domínio, denylist de conta, política de MCP e bloqueio de rota negam por padrão quando faltam dados ou há incerteza. `HARNESS_DENIED_ACCOUNTS` vale a cada requisição, inclusive para sessões abertas; redução de domínios não derruba sessões já emitidas — revogue a conta.
- **Validação na borda:** todo corpo de requisição passa por validador que lança `ProviderSettingsInputError`/`SessionError` com mensagem pt-BR; SQL sempre parametrizado; respostas de erro não vazam internals.
- **Modos de permissão do agente:** Padrão, Pedir aprovação, Somente leitura e Acesso total traduzem regras `permissions` do OpenCode. Permissão só é ampliada por ação explícita do usuário; “Permitir sempre” exige pedido claro; aprovação por push nunca autoriza sem desbloquear o aparelho — só Recusar responde direto. O `/inbox` agrega aprovações apenas das sessões em execução do dono autenticado (com redaction de segredos), responde pela mesma rota autenticada da conversa e registra a resposta na auditoria (`session.permission`); o service worker continua com apenas Abrir/Recusar.
- **Interno:** `/internal/…` é respondido antes do gate de host/auth, mas exige bearer HMAC válido; não confie nele sem verificar assinatura e escopo.
- **Cabeçalhos e limites:** CSP restritiva (scripts só da própria origem; prévia liberada apenas em `frame-src` quando há domínio configurado), `Permissions-Policy`, rate limit em rotas públicas usando o IP confiável do proxy (`HARNESS_TRUSTED_PROXY_HOPS`).

## Isolamento e auditoria

- **Rede:** `NetworkPolicy` em `deploy/kubernetes.yaml` bloqueia entrada nos pods de sessão e saída para faixas privadas, IPs de nós e metadados de nuvem; saída permitida só para DNS, callback do manager e internet pública (IPv6 bloqueado). Endurecimento padrão: seccomp `RuntimeDefault`, `allowPrivilegeEscalation: false`, remoção de `NET_RAW`, `enableServiceLinks: false`; `RuntimeClass` opcional (gVisor/Kata).
- **Teste de MCP:** roda no pod da sessão. O manager nunca acessa um endereço digitado pela pessoa.
- **Auditoria:** log de auditoria registra logins bem-sucedidos, criação/parada/retomada/arquivamento de sessões, PRs abertos pela interface, respostas de autorização (`session.permission`), revogações e alterações do catálogo MCP (`admin.mcp-catalog.upsert|delete`). Retenção por `HARNESS_AUDIT_RETENTION_DAYS` (padrão 90). A API admin só expõe contagens e linhas de auditoria, nunca conversas ou credenciais.
- **Métricas:** `/metrics` só responde com `HARNESS_METRICS_TOKEN` (32+ bytes) via Bearer; sem token, 404. Não publicar no Ingress.
- **Arquivos gerados/execução:** scripts de shell do executor rodam com ambiente sanitizado; `kubectl` nunca recebe string concatenada; paths de executor vêm de `opencode-config.ts`.
- **Testes de segurança:** mudanças em auth, segredos, validação, pod ou permissões exigem teste negativo (acesso negado, segredo ausente da saída) e, quando tocam pod/proxy, homologação local registrada em `docs/homologation.md`.
