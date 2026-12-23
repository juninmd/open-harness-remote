# Implantar em um cluster

`deploy/kubernetes.yaml` é um manifesto de referência: os domínios, a conta e a tag da imagem são exemplos e precisam ser trocados. Para testar na própria máquina, use o [ambiente local](../README.md#homologação-local).

## 1. O que o cluster precisa ter

- Uma StorageClass para os volumes das sessões (`local-path` no K3s; em nuvem, um disco de rede evita prender a sessão a um nó).
- Um CNI que aplique `NetworkPolicy` (K3s, Calico, Cilium).
- PostgreSQL 17 acessível pelo gerenciador.
- Ingress com TLS para o domínio principal e, se quiser a prévia web, um domínio wildcard.

## 2. Valores para trocar no manifesto

| Exemplo | Troque por |
|---|---|
| `harness.example.com` | Domínio do gerenciador |
| `*.example.com` | Domínio wildcard da prévia web |
| `github:123456` | Contas permitidas, no formato `provedor:id numérico` |
| `sha-REPLACE_WITH_COMMIT` | Tag publicada pelo CI (`sha-<commit>`) |

## 3. Secrets

| Secret | Namespace | Chaves |
|---|---|---|
| `harness-remote-db` | `harness-system` | `database-url` |
| `harness-remote-secrets` | `harness-system` | `auth-secret` (32 bytes ou mais), `github-client-id`, `github-client-secret`; opcionais `google-client-id`, `google-client-secret`, `google-allowed-emails` |
| `ghcr-pull-secret` | os dois | Credencial do registro, só se as imagens forem privadas |
| `wildcard-tls` | `harness-system` | Certificado do domínio wildcard |

O callback do OAuth é `https://<domínio>/auth/github/callback`. Se o aplicativo OAuth já estiver registrado com outro caminho, informe-o em `HARNESS_GITHUB_CALLBACK_PATH`.

Se a imagem do executor for pública, defina `HARNESS_IMAGE_PULL_SECRET` vazio.

## 4. Tamanho das sessões

| Variável | Padrão | Efeito |
|---|---|---|
| `HARNESS_CAPACITY` | `1` | Sessões ativas ao mesmo tempo |
| `HARNESS_SESSION_STORAGE` | `1Gi` | Volume de cada sessão nova |
| `HARNESS_STORAGE_CLASS` | `local-path` | StorageClass dos volumes |
| `HARNESS_RUNNER_CPU_REQUEST` / `HARNESS_RUNNER_CPU_LIMIT` | `100m` / `1` | CPU do OpenCode e da etapa que clona o repositório |
| `HARNESS_RUNNER_MEMORY_REQUEST` / `HARNESS_RUNNER_MEMORY_LIMIT` | `256Mi` / `768Mi` | Memória dos mesmos containers |
| `HARNESS_VALIDATION_CPU_LIMIT` / `HARNESS_VALIDATION_MEMORY_LIMIT` | `2` / `2Gi` | Pod que roda as verificações do repositório antes do PR |

O limite de tentativas de login identifica cada cliente pelo endereço que o proxy confiável anexou ao `X-Forwarded-For`. `HARNESS_TRUSTED_PROXY_HOPS` (padrão `1`) diz quantos proxies anexam esse cabeçalho: `1` para o Traefik sozinho, `2` quando um balanceador HTTP na frente também anexa e o Traefik confia nele, `0` sem proxy (vale o IP da conexão). Com um número menor que o real, todos os usuários dividem a cota do IP do balanceador.

Um valor inválido impede o gerenciador de iniciar e a mensagem cita a variável. Ajuste a `ResourceQuota` do manifesto junto com esses limites. Isolamento por nó, runtime e login corporativo estão em [enterprise.md](./enterprise.md); a lista completa de variáveis está em [`.env.example`](../.env.example).

## 5. Clientes Tauri

O endereço do servidor não fica no código. No GitHub, crie a variável de Actions `HARNESS_DESKTOP_DEFAULT_URL` com a URL do gerenciador antes de rodar o workflow **Tauri client**. Sem ela o instalador abre `http://127.0.0.1:3000`. No desktop, `HARNESS_DESKTOP_URL` ou o arquivo `desktop.json` (`{"server_url":"https://…"}`) trocam o servidor sem gerar outro instalador.
