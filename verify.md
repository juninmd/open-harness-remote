# Verificação do Harness Remote

Checklist para provar que uma mudança em `open-harness-remote` está saudável antes do commit. Rode os comandos a partir da raiz do repositório, com Bun 1.4.5 e dependências instaladas (`bun install`). O estado mínimo aceito por CI é `check` limpo + `CI=true bun test` verde + build do cliente verde.

## 1. Portão obrigatório

```sh
bun run check          # tsc --noEmit, TypeScript estrito
CI=true bun test       # suíte Bun completa (unitários + integração sem navegador)
bun run build:web      # Vite -> dist/web; o servidor recusa subir sem dist/web
```

Notas:

- `CI=true` evita modo interativo/watch e mantém a execução determinística.
- Testes com `skipIf(!HARNESS_TEST_DATABASE_URL)` são pulados sem PostgreSQL local. Corrija e diga explicitamente que ficaram skips; em CI eles rodam contra PostgreSQL 17.
- `bun run test:e2e` e `bun run audit:visual` rodam Playwright fora do `bun test` (o `bunfig.toml` ignora `e2e/`).
- `bun run test:real-stack` sobe PostgreSQL 17 real (banco temporário criado a partir de `HARNESS_TEST_DATABASE_URL`, que precisa de permissão `CREATEDB`), manager real, build real do cliente, mock OpenCode e stub de `kubectl`; roda a suíte `bun:test` de integração e o Playwright real-stack (desktop + mobile) e grava o relatório em `test-results/real-stack/report.html`. O CI executa em todo PR no job `real-stack-e2e` junto com `test:e2e`.
- Para escopo rápido durante o desenvolvimento: `bun test test/agents-md.test.ts` (ou outro arquivo), mas o fechamento exige a suíte inteira.

## 2. Auditoria visual e acessibilidade

```sh
bun run audit:visual
```

O `e2e/visual-audit.spec.ts` sobe o Vite com `/api/**` mockado, cobre as telas de sessões, conversa/aprovação e settings em dois viewports (1440×900 e 390×844) e falha quando encontra:

- overflow horizontal na página (`scrollWidth - clientWidth > 1`);
- elementos cortados à direita sem container rolável;
- violações axe-core `wcag2a`/`wcag2aa` (exceto `svg` e `.xterm`).

Screenshots e relatórios JSON de cada rodada ficam em `test-results/visual-audit/`. Use `HARNESS_E2E_CHROME` para reutilizar um Chrome do sistema quando o Chromium baixado não estiver disponível.

Para fluxos funcionais no navegador, rode também `bun run test:e2e` (mobile: lista, conversa, aprovação, fila de prompt, offline, instalação).

## 3. Casos de borda que precisam de atenção

- **Viewport móvel (390×844):** sem overflow horizontal; alvos de toque com 44 px; `100dvh`; composer acompanhando o teclado virtual; sidebar como drawer; tabelas Markdown empilhadas; topbar em duas linhas na conversa. Verifique também que telas novas não cortam foco nem texto com o piso de 13 px.
- **Fronteiras de autenticação/sessão:** rotas `/api/**` recusam sem sessão válida; um usuário não lê nem opera sessão de outro; POST valida origem; `/internal/…` só aceita HMAC válido e é avaliado antes do gate de host/auth; sessão de navegador expirada leva a login sem vazar dados.
- **Cartões de aprovação:** ações Permitir uma vez / Permitir sempre / Recusar refletem a permissão pedida; recusar responde a decisão correta; “Permitir sempre” só amplia quando pedido explicitamente; aprovação por push nunca autoriza sem desbloquear o aparelho; formulários de pergunta usam o formato `/form`.
- **Isolamento do pod de validação:** baseline, validação e testes pre-push rodam no pod `<pod>-validate` (ou script de init sanitizado) sem tokens Git/provedor/banco; o processo `opencode` nunca recebe token Git; o push usa pod auxiliar curto; comandos de validação não herdam `env` sensível.
- **Persistência e falha parcial:** migrações novas são idempotentes (`IF NOT EXISTS`); nada de segredo em logs, respostas ou transcrições; falha de pod/proxy não deixa sessão presa em estado inconsistente.
- **OpenCode pinado:** mudanças em pods, proxy, TUI ou prévia exigem homologação local (`README.md` → “Homologação local”) e registro em `docs/homologation.md`; `test/opencode-contract.test.ts` protege o contrato da API.

## 4. Evidência

Quando a mudança for de ambiente/documentação ou precisar de prova visual, salve um PNG limpo em `docs/evidence/` renderizando a saída real dos comandos que passaram (por exemplo `bun run check`, `bun test test/agents-md.test.ts` e o resumo dos arquivos alterados). Nunca edite a saída; o print deve mostrar os comandos e o resultado verde real.
