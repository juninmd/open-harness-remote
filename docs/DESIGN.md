# Design — princípios de UI/UX

Documento de trabalho para decisões de interface. Detalhes de telas e vocabulário visual ficam em `docs/ui.md`; este arquivo registra as regras que orientam qualquer mudança.

## Princípios

- **Mobile-first de verdade:** 390 px de largura é o alvo primário, não uma redução do desktop. Alvos de toque com 44 px, `100dvh`, composer ancorado acima do teclado virtual (`visualViewport`), sidebar como drawer no celular e topbar em duas linhas na conversa. Nada pode causar overflow horizontal; tabelas Markdown empilham e tabelas largas rolam dentro do próprio container.
- **Shell coeso e conteúdo protagonista:** uma única `Shell` atende todas as páginas, com sidebar persistente de 248 px no desktop, topbar de contexto enxuta e `PageHeader` na área de conteúdo. Painéis secundários (inspector, terminal, diff, browser) são contexto recolhível; a conversa fica centrada num limite de 52 rem.
- **Cor com significado:** o mesmo vocabulário de estado aparece em lista, conversa, board e PRs — verde para executor vivo, âmbar para espera/autorização, azul para preparação, vermelho para erro. As skins escura, clara, meia-noite e floresta são os temas `dark`, `light`, `glass` e `canto` do Sonido, aplicados por `data-theme` antes da primeira pintura.
- **Densidade legível:** corpo em 15 px (`--fs-body`), metadados com piso de 13 px (`--fs-caption`), sem rótulos em caixa alta espaçada. Hierarquia por espaçamento, hairlines e peso tipográfico em vez de caixas aninhadas e adornos; a escala única vive em `src/web/styles.css` e é cobrada por `test/typography-scale.test.ts`.
- **Movimento discreto:** transições de 150–220 ms, pulso apenas no estado vivo e respeito total a `prefers-reduced-motion`. Movimento nunca substitui feedback textual de estado.
- **Texto em pt-BR:** toda a cópia visível é em português do Brasil, direta e sem jargão de implementação. Contagens usam `plural()`; erros carregam uma frase útil e, quando técnico, um detalhe separado com ação de tentar de novo. Código, identificadores e comentários seguem em inglês.

## Superfícies e largura

- Cores, fontes (Inter e Plus Jakarta Sans), raios e sombras são os do tema ativo do Sonido (`--sn-*`). Não sobrescrever a paleta; os nomes curtos em `styles.css` são só apelidos.
- Sem caixa dentro de caixa: listas e seções usam espaço e divisória. `src/web/polish.css` guarda essas regras.
- Cada tela mostra o título, o conteúdo e uma ação principal. Ações secundárias da sessão ficam no menu "Mais ações" (`SessionMenu`).
- Diff e composer se adaptam à própria largura (container queries), não só à da janela.

## Acessibilidade

- Alvos interativos com 44 px, foco visível e navegação por teclado; `?` e `Ctrl/⌘+K` abrem ajuda/paleta, `Esc` fecha.
- Contraste dentro de WCAG AA nos quatro temas; estado nunca é comunicado só por cor.
- Regiões vivas para conversa/estado, labels explícitos nos campos, diálogos com armadilha de foco e restauração de foco.
- A auditoria `bun run audit:visual` roda axe-core (`wcag2a`, `wcag2aa`) em 1440×900 e 390×844 além de overflow/corte; falha é bloqueante. Veja `verify.md`.
- Conteúdo rico é seguro por padrão: Markdown escapa HTML, links só `http(s)`/`mailto`, imagens apenas data URL raster (sem SVG nem URL remota).

## Camadas de estilo e componentes

- **Ordem de layers:** `theme, base, sonido.tokens, sonido.base, components, harness, sonido.components, sonido.motion, utilities`. CSS sem layer vence qualquer layer; por isso overrides de partes do Sonido vão em `sonido-overrides.css` (e `mobile.css`), não em `styles.css`.
- **Sonido é a base:** componentes interativos e seletores vêm de `@juninmd/sonido` (um único `Combobox` pesquisável em `ChoiceSelect.tsx` para todo select). Todo componente usado precisa do CSS importado em `sonido-styles.ts` — há teste que falha se faltar. Imports de tipo ficam separados (`import type`).
- **Tailwind v4 sem preflight** é adotado por área, com tokens do harness expostos como utilitários (`bg-surface`, `text-fg-muted`, `max-sm:…`); utilitários ficam acima de tudo e `styles.css` encolhe conforme a migração.
- **Páginas lazy:** toda página entra por `React.lazy` via `lazyPage`; `@xterm/*` só pode ser importado na área de terminal (teste garante), mantendo a entrada leve (~100 kB gzip).
- **Dados e polling:** listas usam `pollWhileVisible` (sem sobreposição, pausa em aba oculta); SSE é o caminho principal da conversa, polling é fallback. Ids de elemento (`#save`, `#terminal-status`, …) são contrato com testes e homologação.
- **PWA:** service worker guarda apenas o shell estático com markers de build; nunca cacheia respostas autenticadas ou de API. Atualização é controlada (`SKIP_WAITING` só a pedido), sem recarregar no meio de um turno.
