# Auditoria de tipografia — Harness Remote

Escopo: `src/web/**` (CSS global, estilos inline e opções do xterm em `Terminal.tsx`), incluindo as telas recentes de artefatos (#27), paleta de comandos (#28), modos de visualização da conversa (#29), painéis redimensionáveis (#30) e sessões recentes na sidebar (#31).

Método: foram consideradas declarações tipográficas `font-size`, `font-weight`, `line-height`, `letter-spacing`, `font-family` e o atalho `font`, fora de blocos `@font-face` e de definições de tokens (`--*`). Um valor é **stray** quando não referencia um token via `var(--*)` (valores literais como `0.85rem`, `600`, `1.55`, `0`, `16px`) ou quando o atalho `font` mistura token e literais. Valores herdados (`inherit`) não contam como literais. Declarações em `Terminal.tsx` são contadas à parte por serem opções do xterm, não CSS.

## Estado inicial (antes da padronização)

- Declarações tipográficas analisadas (CSS): **770**
- Declarações com valores literais (stray) em CSS: **391**
- Valores tipográficos literais em `Terminal.tsx`: **3** (`fontSize: 13`, `lineHeight: 1.25` e a string `13px` em `document.fonts.load`; `fontFamily` já lia `--sn-font-mono`)
- Valores distintos de `font-size` literal em CSS: **37** (`0.8125rem`, `0.82rem`…`0.98rem`, `1rem`, `1.02rem`…`1.85rem`, `0.82em`, `0.83em`, `0.85em`, `14px`, `16px`, entre outros)
- Apenas um token de tamanho existia: `--text-meta: 0.8125rem` (também usado como alias `--sn-text-*`).
- Pesos distintos: `400`, `450`, `500`, `550`, `600`, `650`, `700` (sem tokens).
- Alturas de linha distintas: `1`, `1.1`, `1.12`, `1.15`, `1.25`, `1.3`, `1.35`, `1.4`, `1.45`, `1.5`, `1.55`, `1.6`, `1.62`, `1.65`, `1.72`, `1.75` (sem tokens).
- Letter-spacing distintos: `-0.03em`, `-0.025em`, `-0.022em`, `-0.02em`, `-0.015em`, `-0.01em`, `0`, `0.01em`, `0.02em` (sem tokens).

### Inventário por arquivo (valores literais e ocorrências)

### `src/web/focus.css`

- Declarações tipográficas no arquivo (fora de `@font-face`): **27**
- Valores literais (stray): **19**

| Propriedade | Valores literais (ocorrências) |
| --- | --- |
| `font-size` | `0.86rem` ×2; `1.6rem` ×1; `1.08rem` ×1; `1.75rem` ×1; `1.1rem` ×1; `1.55rem` ×1 |
| `font-weight` | `600` ×2; `450` ×1; `500` ×1; `400` ×1 |
| `line-height` | `1` ×1; `1.15` ×1; `1.55` ×1; `1.5` ×1 |
| `letter-spacing` | `-0.022em` ×1; `-0.03em` ×1; `-0.02em` ×1 |

### `src/web/mobile.css`

- Declarações tipográficas no arquivo (fora de `@font-face`): **6**
- Valores literais (stray): **3**

| Propriedade | Valores literais (ocorrências) |
| --- | --- |
| `font-size` | `16px` ×1 |
| `font-weight` | `600` ×1 |
| `font` | `0.8125rem var(--mono)` ×1 |

### `src/web/shell.css`

- Declarações tipográficas no arquivo (fora de `@font-face`): **357**
- Valores literais (stray): **196**

| Propriedade | Valores literais (ocorrências) |
| --- | --- |
| `font-size` | `0.9rem` ×6; `1rem` ×5; `0.95rem` ×4; `0.875rem` ×3; `1.45rem` ×2; `1.05rem` ×2; `0.88rem` ×2; `0.92rem` ×2; `1.35rem` ×2; `1.1rem` ×1; `1.65rem` ×1; `1.25rem` ×1; `0.86rem` ×1; `0.94rem` ×1; `1.08rem` ×1; `0.84rem` ×1; `0.85em` ×1; `1.16rem` ×1; `1.85rem` ×1; `1.2rem` ×1; `0.98rem` ×1; `0.91rem` ×1; `1.15rem` ×1; `1.12rem` ×1; `1.3rem` ×1 |
| `font-weight` | `600` ×48; `500` ×22; `550` ×19; `400` ×5; `450` ×1; `700` ×1; `650` ×1 |
| `line-height` | `1.55` ×10; `1.5` ×4; `1.6` ×4; `1.35` ×3; `1.65` ×2; `1` ×1; `1.25` ×1; `1.15` ×1; `1.4` ×1; `1.1` ×1; `1.75` ×1; `1.45` ×1; `1.12` ×1; `1.72` ×1 |
| `letter-spacing` | `-0.015em` ×8; `-0.02em` ×6; `0` ×3; `-0.03em` ×2; `-0.025em` ×1; `-0.022em` ×1; `0.01em` ×1; `-0.01em` ×1 |

### `src/web/sonido-overrides.css`

- Declarações tipográficas no arquivo (fora de `@font-face`): **27**
- Valores literais (stray): **22**

| Propriedade | Valores literais (ocorrências) |
| --- | --- |
| `font-size` | `0.8125rem` ×9; `0.84rem` ×3 |
| `font-weight` | `600` ×4; `500` ×2; `400` ×1 |
| `line-height` | `1.5` ×1; `1.4` ×1 |
| `font` | `400 var(--text-meta) / 1.55 var(--sans)` ×1 |

### `src/web/styles.css`

- Declarações tipográficas no arquivo (fora de `@font-face`): **353**
- Valores literais (stray): **151**

| Propriedade | Valores literais (ocorrências) |
| --- | --- |
| `font-size` | `0.8125rem` ×12; `0.82rem` ×4; `0.86rem` ×4; `0.98rem` ×3; `0.9rem` ×3; `0.85rem` ×3; `0.95rem` ×3; `0.84rem` ×2; `1rem` ×2; `0.94rem` ×2; `0.88rem` ×2; `14px` ×1; `1.45rem` ×1; `0.83em` ×1; `1.25rem` ×1; `.85rem` ×1; `0.82em` ×1; `1.2rem` ×1; `1.02rem` ×1; `1.05rem` ×1; `1.08rem` ×1 |
| `font-weight` | `600` ×40; `700` ×7; `650` ×6; `500` ×4; `550` ×3; `400` ×3 |
| `line-height` | `1.55` ×4; `1.25` ×4; `1.5` ×3; `1.45` ×3; `1` ×2; `1.3` ×2; `1.62` ×1; `1.4` ×1; `1.6` ×1; `1.65` ×1 |
| `letter-spacing` | `-0.015em` ×5; `0` ×4; `-0.01em` ×3; `-0.02em` ×2; `0.01em` ×1; `0.02em` ×1 |

### `src/web/tailwind.css`

Nenhum valor tipográfico literal (0 declarações tipográficas, todas via token).

### `src/web/pages/Terminal.tsx`

- Opções/strings tipográficas literais: **3**

| Opção/string | Valor literal |
| --- | --- |
| `fontSize` (xterm) | `13` |
| `lineHeight` (xterm) | `1.25` |
| `document.fonts.load` | `'13px "JetBrains Mono"'` |

> `fontFamily` já era resolvido em runtime a partir de `--sn-font-mono` (token).

## Escala tipográfica final

Definida uma única vez em `:root` de `src/web/styles.css`. Tamanhos em `rem`; `--text-meta` permanece como alias de `--fs-caption` (piso de 13 px) e `--sn-text-*` passam a apontar para os mesmos tokens.

| Token | Tamanho (rem / px) | Line-height | Peso padrão | Tracking | Uso |
| --- | --- | --- | --- | --- | --- |
| `--fs-display` | 1.875rem / 30px | `--lh-display` 1.12 | `--fw-semibold` 600 | `--tracking-tight` -0.02em | Título de página (`.page-header h1`), login (`.auth-card h2`) |
| `--fs-h1` | 1.5rem / 24px | `--lh-h1` 1.2 | `--fw-semibold` 600 | `--tracking-tight` -0.02em | Título de conteúdo/login mobile, wordmark de login, métricas de destaque |
| `--fs-h2` | 1.25rem / 20px | `--lh-h2` 1.25 | `--fw-semibold` 600 | `--tracking-tight` -0.02em | Seções (`.section-head h2`, `.settings-card h2`, rotinas, artefatos em tela cheia) |
| `--fs-h3` | 1.0625rem / 17px | `--lh-h3` 1.35 | `--fw-semibold` 600 | `--tracking-snug` -0.015em | Títulos de cartão/painel, topbar da conversa/terminal, sidebar, artefatos |
| `--fs-body` | 0.9375rem / 15px | `--lh-body` 1.6 | `--fw-regular` 400 | `--tracking-normal` 0 | Corpo, prosa da conversa, composer, títulos de cartão em texto |
| `--fs-small` | 0.875rem / 14px | `--lh-small` 1.5 | `--fw-regular` 400 / `--fw-medium` 500 | `--tracking-normal` 0 | Texto secundário, inputs, opções, descrições |
| `--fs-caption` | 0.8125rem / 13px | `--lh-caption` 1.4 | `--fw-regular` 400 / `--fw-medium` 500 | `--tracking-normal` 0 | Metadados, legendas, piso de 13 px; alias `--text-meta` |
| `--fs-label` | 0.8125rem / 13px | `--lh-caption` 1.4 | `--fw-medium` 500 / `--fw-semibold` 600 | `--tracking-wide` 0.02em | Rótulos de controles/campos e badges |
| `--fs-mono` | 0.8125rem / 13px | `--lh-mono` 1.6 | `--fw-regular` 400 | `--tracking-normal` 0 | Código, tool calls, trilhos e terminal (xterm `fontSize` = 13 px) |
| `--fs-touch` | 1rem / 16px | herda `--lh-small` | `--fw-regular` 400 | `--tracking-normal` 0 | Inputs em ponteiro coarse (evita zoom automático no iOS) |

Também fazem parte da escala:

- **Pesos:** `--fw-regular: 400`, `--fw-medium: 500`, `--fw-semibold: 600` (pesos 450/550/650/700 foram colapsados; `strong`/`b` usam 600).
- **Line-heights:** `--lh-display 1.12`, `--lh-h1 1.2`, `--lh-h2 1.25`, `--lh-h3 1.35`, `--lh-body 1.6`, `--lh-small 1.5`, `--lh-caption 1.4`, `--lh-mono 1.6`, `--lh-terminal 1.25` (xterm), `--lh-none 1`.
- **Tracking:** `--tracking-tight -0.02em`, `--tracking-snug -0.015em`, `--tracking-normal 0`, `--tracking-wide 0.02em`, `--tracking-label 0.04em` (reservado a rótulos em caixa alta; o teste de legibilidade proíbe `text-transform: uppercase` no CSS atual).
- **Leitura e acabamento:** `body` ganhou peso 400 explícito, 15 px / 1.6, `-webkit-font-smoothing: antialiased`, `text-rendering: optimizeLegibility` e `font-optical-sizing: auto`; `h1`–`h4` e títulos usam Fraunces 600 com optical sizing e `text-wrap: balance`; números de métricas, contadores, timers, durações e diffs usam `font-variant-numeric: tabular-nums`; código inline passou de `0.83em` (~12,4 px) para `--fs-mono` (13 px).
- **Contraste:** tokens de texto secundário/fracos foram reforçados nos quatro temas (ex.: escuro `--v-text-muted #bdb8ad`, `--v-text-faint #aaa59a`; claro `#5a5852`, `#66635b`), mantendo WCAG AA.
- **Tailwind:** `tailwind.css` expõe `text-display/h1/h2/h3/body/small/caption/label/mono` e `font-display` via `@theme inline`; classes arbitrárias `text-[0.82rem]`, `text-[0.8125rem]`, `text-[0.85rem]` e `text-[0.9rem]` em TSX foram substituídas por `text-caption`, `text-small` e `text-body`.
- **Terminal:** `Terminal.tsx` lê `--fs-mono` (13 px), `--lh-terminal` (1.25) e `--sn-font-mono` em runtime; `document.fonts.load` usa o mesmo tamanho calculado.

## Antes × depois

| Arquivo | Stray antes | Stray depois | Variação |
| --- | ---: | ---: | ---: |
| `src/web/styles.css` | 151 | 0 | -151 |
| `src/web/shell.css` | 196 | 0 | -196 |
| `src/web/sonido-overrides.css` | 22 | 0 | -22 |
| `src/web/focus.css` | 19 | 0 | -19 |
| `src/web/mobile.css` | 3 | 0 | -3 |
| `src/web/tailwind.css` | 0 | 0 | 0 |
| **Total CSS** | **391** | **0** | **-391** |
| `src/web/pages/Terminal.tsx` | 3 | 0 | -3 |
| **Total geral** | **394** | **0** | **-394** |

- Declarações tipográficas analisadas no CSS: **770 antes → 782 depois** (12 novas declarações explícitas na base/tokens: peso e line-height do `body`, bloco de `h1`–`h4`, `strong`/`b` e os 4 níveis de heading no Markdown).
- Valores distintos de `font-size` literal: **37 → 0**; de `font-weight` literal: **7 → 0** (3 tokens); de `line-height` literal: **16 → 0** (10 tokens); de `letter-spacing` literal: **9 → 0** (5 tokens).
- `@font-face` e o payload de fontes (`public/fonts/`) não foram alterados.

## Como a padronização é cobrada

- `test/typography-scale.test.ts` falha se qualquer `font-size` em `src/web/*.css` (fora de `@font-face` e de `var(--fs-*)`/`inherit`) voltar a ser literal em `px`/`rem`/`em`, e garante a presença dos tokens da escala, do alias `--text-meta` e de `antialiased`/`optimizeLegibility`.
- `bun run audit:visual` (axe-core `wcag2a`/`wcag2aa` + overflow/corte) segue verde em desktop 1440×900 e phone 390×844; uma rodada extra em tema claro/escuro nas telas de sessões, conversa e settings também passou sem violações.

## Evidências

- Antes: `docs/evidence/typescale-sessions-antes.png`, `typescale-session-dark-antes.png`, `typescale-session-light-antes.png`, `typescale-settings-antes.png`, `typescale-mobile-antes.png`, `typescale-palette-antes.png`, `typescale-artifacts-antes.png`, `typescale-sidebar-antes.png`.
- Depois: `docs/evidence/typescale-sessions-depois.png`, `typescale-session-dark-depois.png`, `typescale-session-light-depois.png`, `typescale-settings-depois.png`, `typescale-mobile-depois.png`, `typescale-palette-depois.png`, `typescale-artifacts-depois.png`, `typescale-sidebar-depois.png`.
- Escala e comparação: `docs/evidence/typescale-specimen-depois.png` (claro × escuro) e `docs/evidence/typescale-antes-depois.png` (conversa escura, antes à esquerda, depois à direita).
- Viewports: 1280×860 nas telas desktop, 390×844 na mobile; capturas feitas com Vite real e `e2e/fixtures.ts` (`mockApi`) no Chromium do Playwright.
