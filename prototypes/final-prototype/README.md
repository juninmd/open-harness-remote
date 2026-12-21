# Protótipo navegável — proposta final

Protótipo estático da experiência final do Harness Remote, inspirado no **Orca** (`stablyai/orca`) e no **T3 Code** (`pingdotgg/t3code`): uma superfície única para orquestrar agentes, alternar entre chat, terminal, browser e diff, revisar PRs e aprovar ações também pelo celular.

## Como abrir

Abra `index.html` diretamente no navegador ou sirva a pasta:

```sh
bunx serve prototypes/final-prototype
# ou
python -m http.server 4173 -d prototypes/final-prototype
```

Depois acesse `http://localhost:4173`.

Não há backend, rede nem dependências externas: todos os dados são fixtures locais para avaliar navegação, hierarquia e fluxos.

## Rotas navegáveis

| Rota | O que demonstra |
| --- | --- |
| `#/overview` | Frota de workspaces, atividade, uso e próximos passos |
| `#/thread` | Conversa com Markdown, ferramentas expansíveis, aprovação inline, composer, modelo alternável e inspector |
| `#/split` | Thread reduzida, terminal interativo e browser preview lado a lado |
| `#/diff` | Arquivos alterados, diff por arquivo, comentário para o agente e ação de PR |
| `#/prs` | Lista de PRs com checks e filtros |
| `#/providers` | OpenCode Go, LiteLLM, GitHub e GitLab, quotas e modelo padrão |
| `#/mobile` | Companion com aprovação em um toque |

## Interações

- Clique em qualquer item da sidebar, card de workspace ou segmented control no topo.
- `Ctrl/Cmd+K` abre a paleta de comandos; `Ctrl/Cmd+1…7` troca de tela; `N` abre “Nova thread” fora de campos de texto; `Esc` fecha modais.
- No terminal do split, experimente `bun test`, `git status` ou `pnpm dev`.
- No browser do split, troque a URL para algo contendo `cart`, `pay` ou `docs`.
- Ative **Design mode** no browser do split e clique em um campo: o seletor do elemento é copiado para a área de transferência, como no Orca.
- Envie mensagens no composer: a resposta é simulada apenas para mostrar o ritmo da conversa.

## Relação com as referências

- **Orca**: workspaces/worktrees lado a lado, split panes com terminal e browser, companion mobile e uso/quotas sempre visíveis.
- **T3 Code**: threads como unidade principal, diff revisável antes do PR, aprovações rápidas, troca de modelo no meio da conversa e telemetria de uso compacta.

Este protótipo não substitui a UI real em `src/web/`; ele é a referência navegável da próxima direção de produto.
