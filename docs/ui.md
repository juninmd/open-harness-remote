# Interface do Harness Remote

A interface web foi reescrita em 2026 com a arquitetura de layout e a linguagem visual do **vibe-code** (`remote-workspace`): shell de aplicação em tela cheia com sidebar persistente, topbar de contexto enxuta, superfícies em ardósia com acento menta, bordas finas, tipografia compacta e o conteúdo como protagonista.

## Princípios

- **Shell coeso.** Sidebar de 248 px com marca, ação principal "Nova sessão", navegação em dois grupos sem rótulo, busca `Ctrl K` e saída. No celular a sidebar vira drawer acessível pelo botão de menu da topbar; o mesmo componente `Shell` atende todas as páginas, com título grande (`PageHeader`) na área de conteúdo e breadcrumb curto na topbar. Abaixo de 768 px a topbar mostra só o nome da página, o título grande e a descrição ficam apenas para leitores de tela, e os ajustes de celular vivem em `src/web/phone.css`.
- **Cor com significado.** O tema padrão usa fundo `#14171c`, painéis `#191e25`, bordas `#2d3744`, texto `#e8eef5` e acento menta `#87d9c2`; claro, meia-noite e floresta derivam a mesma estrutura de tokens. Verde indica executor vivo, âmbar indica espera/autorização, azul indica preparação e vermelho indica erro. O mesmo vocabulário aparece na lista, na conversa e nos PRs.
- **Densidade legível.** O corpo usa 15 px (`--fs-body`), metadados ficam no piso de 13 px (`--fs-caption`, sem rótulos em caixa alta espaçada), a conversa fica centrada num limite de 52 rem e os painéis secundários (inspector, terminal, diff, browser) são contexto recolhível em vez de disputar espaço.
- **Movimento discreto.** Transições de 150–220 ms, pulso apenas no estado vivo e respeito total a `prefers-reduced-motion`.

## Telas

### Visão geral (`/`)

- Sidebar com marca, "Nova sessão", grupos de navegação, busca de comandos, notificações, status e saída.
- Cabeçalho de página com descrição curta; painel de criação ("Em que vamos trabalhar?") com repositório GitHub/GitLab opcional, sugestão de branches e chave de idempotência ao lado de um resumo 2×2 do ambiente (ativas, capacidade com barra, PRs e arquivadas).
- Avisos de retenção em faixa discreta com borda de atenção.
- Grade de cards de sessão em até duas colunas com estado pontual, atividade relativa, repositório, branches base/trabalho, PR, erro e aviso de arquivamento automático.
- Filtros Todas/Ativas/Paradas em controle segmentado. Metadados no piso de 13 px e alvos de toque de 44 px.

### Conversa (`/session?id=…`)

- Topbar com voltar, título, estado do agente, repositório/branch/PR, interromper (durante o turno), Inspector e **Mais ações** (modo da conversa, modelo, VS Code, abrir PR, buscar e exportar). Barra de abas abaixo separa as visões, Artefatos incluso.
- Inspector ("Visão geral") como coluna lateral no desktop, gaveta no tablet e tela cheia no celular, em três abas: **Atividade** (plano do agente, subtarefas delegadas e critérios de aceite), **Biblioteca** (artefatos, pull request e alterações) e **Detalhes** (modelo, ambiente, sessão e contexto), com seções recolhíveis; fechado por padrão, aberto pelo botão Inspector.
- Mensagens com Markdown seguro (títulos, listas, tabelas, código, links apenas `http(s)`/`mailto`), cartões de ferramenta expansíveis e botão de copiar.
- Aprovações com ações Permitir uma vez / Permitir sempre / Recusar.
- Artefatos publicados pelo agente aparecem como cards editoriais compactos na conversa (também em uma faixa de artefatos) e abrem no painel lateral **Artefatos**, com seletor de versões, abas Prévia/Código, copiar, baixar e tela cheia; no celular o painel vira um sheet lateral sobre a conversa. A prévia HTML/SVG/Mermaid/Markdown/gráfico/JSON roda isolada em iframe sem `allow-same-origin` e sem rede.
- Mensagens do usuário com "Voltar até aqui" para desfazer o turno e os seguintes (confirmação em duas etapas; arquivos restaurados pelo checkpoint e conversa truncada no OpenCode).
- Composer com auto-crescimento, `/comandos`, `@menções`, ditado e dica de teclado, anexos de imagem, fila de mensagens editável durante o turno, histórico ↑/↓, rascunho persistente e stash (`Alt+S`); no celular o layout acompanha o teclado virtual (`visualViewport`) e a conversa tem link "Pular para a conversa".
- Aba Diff com árvore de arquivos, escopo por turno, modo lado a lado, busca, filtros de testes/gerados, notas por linha e progresso "visto"; atalhos `j`/`k`, `v`, `u` e `c` para revisar sem mouse. Em telas de 767 px para baixo, tabelas Markdown de duas colunas viram blocos rótulo/valor e tabelas largas rolam na horizontal.
- Busca na conversa (`Ctrl/Cmd+F`), citação de trechos da resposta, minimapa de turnos e atalho de novo conteúdo; sessões atualizadas na lista ganham marca de não visto até serem abertas.
- Abas Conversa, Terminal, Ambos, Split, Browser e Alterações em barras de aba com acento suave; sessões paradas mostram um convite para retomar em vez de uma tela de erro. O terminal no celular ganha uma fileira de teclas auxiliares (Esc, Tab, setas, Ctrl+C/D).
- No celular o cabeçalho tem duas linhas (título; estado e repositório), interromper (durante o turno) e **Mais ações** (folha inferior com as visões Conversa/Terminal/Browser/Alterações/Artefatos, modo de visualização, modelo, PR, inspector, busca, exportação e navegação). Não há fileira de abas: **Alterações** e **Artefatos** são atalhos acima do composer, e nas outras visões o voltar retorna à conversa. A lista de sessões é plana, com as ações de cada linha atrás do botão **⋯**, e **Escolher repositório** fica fixo no rodapé.

### Providers (`/settings`)

- Rail lateral agrupado com âncoras por seção, conteúdo em seções separadas por hairlines (sem caixas aninhadas), campos com preenchimento e foco no acento, e botão Salvar na topbar. No celular um seletor **Seção** mostra uma seção por vez; Salvar continua enviando o formulário inteiro.
- Prévia instantânea das skins Escura, Clara, Meia-noite e Floresta.
- Editores visuais de agentes, comandos, skills, plugins, LSP e MCPs, com JSON avançado.

### Quadro (`/board`) e Inbox (`/inbox`)

- Quadro em cinco colunas contíguas separadas por hairlines dentro de um painel único, cabeçalho com busca, filtros de PR e contagem por coluna; cards compactos com atividade, tempo e seletor "Mover para". No celular o quadro abre na primeira coluna com cards.
- Inbox em lista de superfícies com ícone de severidade, metadados, descrição e ação alinhados à direita. Autorizações pendentes ficam no topo, com o comando/padrão em bloco monoespaçado e os botões Permitir uma vez / Permitir sempre / Recusar; no celular as ações viram grade de toque sem overflow horizontal.

### Pull requests (`/pull-requests`)

- Cards com repositório, branch, estado do PR e checks/pipeline em badges.
- Atualização manual e consulta automática dos 10 mais recentes a cada minuto enquanto a aba está visível.

### TUI (`/terminal?id=…`)

- Topbar alinhada ao shell (voltar, título, TUI/Shell, status, reconectar e encerrar) e superfície de terminal emoldurada com paleta fixa de alto contraste.
- `ResizeObserver` mantém o terminal ajustado ao redimensionar a janela.

## Atalhos e ajuda

`Ctrl/⌘+K` abre a paleta de comandos; `?` (ou a ação "Atalhos de teclado" na paleta) abre o diálogo acessível com os atalhos da conversa e da revisão do diff; `Esc` fecha. A lista fica em `src/web/app/shortcuts.ts`.

## Aparência

As skins são aplicadas por `data-theme` no elemento raiz e persistidas na conta; a opção **Sistema (automático)** acompanha `prefers-color-scheme` (Escura no modo escuro, Clara no claro) e reage a mudanças do sistema sem recarregar a página. Um script mínimo (`/theme-init.js`) aplica a preferência antes da primeira pintura para evitar flash; a cor da barra do navegador e o manifest acompanham o fundo do tema para não criar faixa acima do app. O manifest e o shell usam ícones PNG (192, 512, maskable e apple-touch-icon) gerados de `icon.svg` por `scripts/generate-pwa-icons.ts`; o service worker guarda o shell e nunca armazena respostas autenticadas ou de API.

## Verificação

- `bun run check` — TypeScript estrito.
- `bun test` — suíte Bun, incluindo o renderizador Markdown e a integridade das páginas.
- Testes de fumaça em navegador via Chrome DevTools Protocol: filtros, navegação de painéis, detalhes de ferramenta, tema ao vivo, sessão parada, PRs e ausência de erros no console.

Os detalhes da última execução ficam em [homologation.md](./homologation.md).
