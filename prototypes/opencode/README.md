# Protótipo remoto do OpenCode

O [manifesto](kubernetes.yaml) cria o namespace `harness-opencode-prototype`, um pod com OpenCode v2.4.4 e um PVC `local-path` de 1 GiB. O PVC guarda o repositório descartável e os dados do OpenCode. O servidor escuta apenas no loopback do pod. O manifesto não cria Service nem Ingress e não monta o token Kubernetes no executor.

## Resultados de 2026-12-04

| Teste | Resultado |
| --- | --- |
| Chat oficial e TUI nativa, ambos v2.4.4 | Uma mensagem enviada pelo chat foi carregada na TUI. Uma segunda mensagem enviada pela TUI apareceu no chat. As duas foram recuperadas sob o mesmo ID. |
| Reconexão em tela móvel | No navegador com emulação Pixel 7, o histórico voltou após perda simulada de rede e recarga, com uma ocorrência de cada mensagem de teste. |
| Substituição controlada do pod | O Kubernetes confirmou o encerramento do pod anterior antes da criação do substituto. O UID do pod mudou, o UID do PVC permaneceu e o arquivo de teste do worktree e o histórico foram recuperados. |
| LiteLLM | O OpenCode remoto gerou a resposta esperada com `cloud/deepseek-v4-flash`. A resposta iniciada pela CLI apareceu no chat móvel. Em outro turno, o navegador perdeu a rede logo após o servidor aceitar o prompt e recuperou prompt e resposta final sem duplicação. |
| OpenCode Go | A chave de API da assinatura, armazenada cifrada no banco de origem, retornou HTTP 200 na consulta de quota. O OpenCode remoto respondeu com `opencode-go/kimi-k3` usando essa chave temporariamente. |
| Aprovação entre interfaces | A TUI enviou um prompt que pediu autorização para executar um `echo` no repositório descartável. O chat em emulação móvel exibiu o pedido e autorizou uma vez. A resposta final apareceu no chat e na TUI, na mesma sessão. |
| Recursos | Uma amostra após os testes registrou 86 millicores e 213 MiB de memória no pod. A amostra não estabelece capacidade sob carga. |

O servidor foi testado via túnel SSH e a TUI usou o binário oficial para Windows. O teste móvel foi por emulação no navegador acessando o túnel local. A exclusividade no teste de substituição veio do encerramento confirmado antes da recriação. A admissão concorrente do futuro gerenciador segue fora deste protótipo.

O teste do LiteLLM usou uma chave temporária restrita ao modelo e revogada depois do teste. O teste do Go leu a credencial no banco de origem sem alterá-lo e usou a integração `opencode-go` no pod. As credenciais temporárias foram removidas do OpenCode. A chave da assinatura Go deve ser a usada na consulta às janelas de quota. [OpenCode Go](https://opencode.ai/docs/console/go/#usage)

## Intermediário da conversa

O [protótipo Bun](conversation-proxy.ts) exige uma senha própria, escuta em loopback e usa o túnel SSH para chegar ao OpenCode. Informe `HARNESS_OPENCODE_UPSTREAM`, `HARNESS_OPENCODE_UPSTREAM_PASSWORD`, `HARNESS_OPENCODE_SESSION` e `HARNESS_PROXY_PASSWORD` no ambiente e execute `bun prototypes/opencode/conversation-proxy.ts`. Anexe a TUI com a senha do intermediário e o ID informado. A porta padrão é 14100.

No teste com o OpenCode v2.4.4 no K3s, a TUI anexada pelo intermediário enviou um prompt que apareceu no histórico vinculado. As tentativas por HTTP de criar outra conversa e consultar uma conversa alheia retornaram 403. A tentativa pelo cliente após `/new` manteve a contagem de conversas no servidor. Aprovações, reconexão da TUI com uma resposta em andamento e compatibilidade com o chat oficial ainda precisam ser exercitadas por esse caminho. O WebSocket do gerenciador ainda usa o transporte experimental anterior.

O filtro SSE do intermediário também descarta eventos de outras conversas e agora entrega um último evento autorizado mesmo quando o upstream fecha o fluxo sem o delimitador final. O teste local desse caso passou junto com `bun run check`; `bun test` registrou 6 testes aprovados, 2 ignorados por dependerem do PostgreSQL de verificação e nenhum falho. Isso valida o filtro em memória, não a reconexão ao vivo pelo cluster.

## Reabrir o túnel

```powershell
ssh -o ExitOnForwardFailure=yes -L 14096:127.0.0.1:14096 <host-do-cluster> 'kubectl -n harness-opencode-prototype port-forward --address=127.0.0.1 pod/opencode 14096:4096'
```

O script abaixo lê a senha temporária do pod sem imprimi-la, cria um código de pareamento e abre o chat oficial no navegador. Execute em outro terminal enquanto o túnel estiver aberto.

```powershell
$prototypeLogs = ssh <host-do-cluster> 'kubectl -n harness-opencode-prototype logs pod/opencode -c opencode'
$prototypePassword = [regex]::Match(($prototypeLogs -join "`n"), 'server password\s+(\S+)')
if (!$prototypePassword.Success) { throw 'Senha temporária do OpenCode não encontrada.' }
$prototypeAuth = [Convert]::ToBase64String(
  [Text.Encoding]::UTF8.GetBytes('opencode:' + $prototypePassword.Groups[1].Value)
)
$prototypePair = Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{}' `
  -Headers @{Authorization = "Basic $prototypeAuth"} -Uri 'http://127.0.0.1:14096/api/pair'
Start-Process "http://127.0.0.1:14096/auth/connect/$($prototypePair.code)"
```

Para anexar a TUI da mesma versão, use `opencode --server http://127.0.0.1:14096 --session <id>` com `OPENCODE_PASSWORD` igual à senha temporária. O OpenCode gera uma nova senha quando o pod é recriado. [Documentação do OpenCode](https://opencode.ai/docs/cli/web/)
