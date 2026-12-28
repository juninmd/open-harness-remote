# AGENTS.md — Harness Remote

Control OpenCode sessions running in Kubernetes pods from a phone. **Bun** manager (`src/server`) + **React 19 / TypeScript / Vite** client (`src/web`), PostgreSQL state, one pod + PVC per session. UI copy is pt-BR; code, identifiers, comments and commits are English. Read this file first, then load only the domain doc that matches your task.

## Commands

| Task | Command |
|---|---|
| Types | `bun run check` (`tsc --noEmit`) |
| Tests | `CI=true bun test` (add a path to scope: `bun test test/ports.test.ts`; `bunfig.toml` ignores `e2e/`) |
| Fuzz tests | `bun run test:fuzz` (`fast-check`, no browser needed) |
| Browser E2E + audit | `bun run test:e2e` / `bun run audit:visual` (Playwright + axe-core against Vite with mocked `/api/**`; set `HARNESS_E2E_CHROME` to reuse system Chrome) |
| Real-stack suite | `bun run test:real-stack` (PostgreSQL 17 real + manager + built client + mock OpenCode/kubectl, bun:test API/MCP/memory/PR review + Playwright real-stack; report in `test-results/real-stack/report.html`) |
| Build client | `bun run build:web` (Vite → `dist/web`; the server refuses to start without it) |
| Dev client | `bun run dev` (Vite :5173, proxies to manager :3000) |
| Run manager | `bun src/server/index.ts` (needs `DATABASE_URL` and `HARNESS_NAMESPACE`; `HARNESS_CAPACITY` defaults to 1, `PORT` to 3000; `HARNESS_DEV_NO_AUTH=1` skips OAuth locally; agent-requested PRs need `HARNESS_AUTH_SECRET` ≥ 32 bytes and `HARNESS_INTERNAL_URL`) |

Done = `check` clean, tests green, `build:web` green. Tests marked `skipIf(!HARNESS_TEST_DATABASE_URL)` need PostgreSQL and are skipped locally (CI runs them against Postgres 17); say so when you could not run them. Never hand-edit `bun.lock` or `dist/`. Full verification recipe: `verify.md`.

## Domain docs — load on demand

| When the task is about… | Read |
|---|---|
| Product mission, users, core workflows, non-goals | `docs/PRODUCT.md` |
| UI/UX principles, design tokens, accessibility, component layering | `docs/DESIGN.md` and `docs/ui.md` |
| Trust boundaries, secret handling, isolation, audit, permissions | `docs/SECURITY.md` |
| End-to-end verification, visual audit, edge cases, evidence | `verify.md` |
| Multi-user enterprise deployment (OIDC, quotas, NetworkPolicy, metrics) | `docs/enterprise.md` |
| Full feature inventory | `docs/features.md` |
| Last real homologation run and unproven areas | `docs/homologation.md` |
| User-facing overview and local homologation setup | `README.md` |

## High-signal entrypoints

| I need to touch… | Start at |
|---|---|
| HTTP routes, auth gate, static files, `/internal/…` | `src/server/index.ts` |
| Session lifecycle, capacity, SQL | `src/server/sessions.ts` + `src/server/kubernetes.ts` |
| Provider settings, secrets, per-session OpenCode config | `src/server/providers.ts` + `src/server/opencode-config.ts` |
| Pod image, pull secret, storage, compute defaults | `src/server/runner-config.ts` + `deploy/runner.Dockerfile` |
| Talking to OpenCode in a pod (chat, forms, TUI, VS Code) | `src/server/opencode.ts`, `src/shared/questions.ts`, `conversation-proxy.ts`, `terminal.ts`, `vscode.ts` |
| Validation gate, PR evidence, hook guard | `src/server/validation.ts` + `deploy/harness-mcp.ts` |
| Agent PR/MR delivery and automation | `src/server/pull-request-flow.ts` + `docs/automation.md` |
| Per-turn checkpoints, rewind, diff review | `src/web/pages/session/DiffPane.tsx` + `migrations/016_session_turns.sql` |
| Session artifacts, versions, sandboxed viewer, MCP publish tool | `src/server/artifacts.ts`, `src/web/pages/session/ArtifactPane.tsx`, `deploy/harness-mcp.ts`, `migrations/024_session_artifacts.sql` + `test/artifacts.test.ts` |
| PR automation: CI logs, AI review, retry state | `src/server/pr-automation.ts`, `src/server/ci-failure.ts`, `src/server/pr-review-ai.ts`, `src/server/pr-automation-state.ts` + `test/pr-automation.test.ts` |
| Daily token limit that pauses automatic work | `src/server/token-budget.ts`, `src/web/pages/settings/TokenBudget.tsx` + `test/token-budget.test.ts` |
| Multi-session delegation (parent/child, depth/capacity, result delivery) | `src/server/delegations.ts`, `src/server/delegation-processor.ts`, `src/shared/delegation.ts`, `migrations/032_session_delegation.sql`, `src/web/pages/session/DelegationPanel.tsx` + `test/delegation.test.ts` |
| Routine runs, limits, pause after failures | `src/server/routine-supervisor.ts`, `src/server/routine-runs.ts` + `test/routine-supervisor.test.ts` |
| Agent asking for a secret | `src/server/secret-requests.ts`, `src/server/environment-settings.ts`, `src/web/pages/session/SecretRequestCards.tsx` + `test/secret-requests.test.ts` |
| MCP connection test | `src/server/mcp-health.ts`, `src/web/pages/settings/McpHealth.tsx` + `test/mcp-health.test.ts` |
| Security headers, rate limits, deletion-safe logging | `src/server/security/headers.ts` + `src/server/security/rate-limit.ts` |
| App router, lazy pages, polling, selects | `src/web/App.tsx`, `src/web/app/ChoiceSelect.tsx` |
| Styles, layers, Sonido bindings, PWA shell | `src/web/styles.css`, `src/web/sonido-styles.ts`, `src/web/index.html`, `src/web/public/sw.js` |
| Deploy manifests and Kubernetes defaults | `deploy/kubernetes.yaml` + `docs/deploy.md` |
| Server tests that guard these rules | `test/agents-md.test.ts`, `test/web-pages.test.ts`, `test/configuration.test.ts`, `test/runner-image.test.ts`, `test/opencode-contract.test.ts` |

Biggest files (read narrowly, search by symbol): `kubernetes.ts`, `providers.ts`, `index.ts`, `styles.css`. Files over ~300 lines should be split by responsibility when you touch them twice.

## How a request flows

Browser → `index.ts` (auth, origin check on POST; `/internal/…` is answered first, before the host check and auth, with its own HMAC bearer) → `Sessions` (Postgres) / `ProviderSettings` (encrypted profile) → `Kubernetes` executor (`kubectl`) → pod `session-<id>`: init containers `skills` (optional) → `workspace` (clone, plus the global instructions and hook plugin files); containers `opencode` (OpenCode on 127.0.0.1:4096) and `conversation-proxy` (:14100). The client polls `/api/sessions`, `/history`, `/status`, `/permissions`; a hidden tab stops polling.

## Invariants — do not break

- **Secrets**: tokens/keys are encrypted at rest and reach pods only through per-session Secrets. Never log or return them; the settings API returns `configured: boolean`. OpenCode config secret-looking keys must be `{env:…}`/`{file:…}` references (enforced in `validateProviderUpdate`).
- **The `opencode` container never gets Git tokens**: the manager pushes (through a short-lived `<pod>-push` pod) and opens PRs (`pull-request-flow.ts`); the agent only calls `/internal/…` with an HMAC token. Only the `workspace` init container and the push pod hold the token. Validation/baseline commands run in the secretless `<pod>-validate` pod (or sanitized init script) and strip provider/Git/database env; pre-push tests also run without Git tokens.
- **Validate at the edge**: every request body goes through a validator that throws `ProviderSettingsInputError`/`SessionError` with a pt-BR message; parameterized SQL only; `kubectl` args as arrays, never shell strings.
- **Lists in OpenCode config** (`plugins`, `instructions`) are validated before saving: OpenCode rejects the whole config on a bad shape and every new session would fail.
- **Nothing deployment-specific in the source**: domains, account ids, secret values and server URLs come from the environment; manifests and docs use `example.com`. `test/configuration.test.ts` fails on unknown hosts.
- **Runner image**: every file `conversation-proxy.ts` imports must be copied in `deploy/runner.Dockerfile` (`test/runner-image.test.ts`); a missing one makes every new pod crash-loop. The proxy is PID 1, so it must handle `SIGTERM` itself.
- **Terminal socket**: text frames are keystrokes, binary frames are `{columns, rows}`. The PTY outlives the browser.
- **Executor paths** (`/session/home/.config/opencode/…`) come from `opencode-config.ts`; do not retype them.
- **Fail closed**: auth/policy checks reject on uncertainty; permission changes only widen when explicitly requested. Details in `docs/SECURITY.md`.

## Frontend rules that bite

- **CSS layers**: `theme, base, sonido.tokens, sonido.base, components, harness, sonido.components, sonido.motion, utilities`. Unlayered CSS beats every layer; Sonido component CSS sits *after* `harness`, so harness overrides of Sonido parts must be unlayered (`sonido-overrides.css`). Tailwind v4 runs without preflight; utilities win over `harness`.
- **Sonido**: every component used needs its CSS imported in `sonido-styles.ts` (a test fails otherwise). Type-only imports go in a separate `import type {…} from "@juninmd/sonido"`.
- **Pages are lazy** (`React.lazy` via `lazyPage`): never statically import a page from `App.tsx`; `@xterm/*` may only be imported from `pages/Terminal.tsx` or `pages/terminal/` (a test enforces both) — it is ~320 kB.
- **Polling** goes through `pollWhileVisible` (no overlap, pauses when hidden). Do not add bare `setInterval` to hit the API (legacy exceptions: `src/web/pages/PullRequests.tsx`, `src/web/pages/session/useSessionPolling.ts`; do not copy them).
- **Element ids** (`#save`, `#terminal-status`, …) are contracts with tests and homologation scripts; `test/web-pages.test.ts` lists them.
- **Counts** use `plural()` from `app/format.ts`, never "item(s)" (a test enforces it).
- Mobile-first: 390 px width, 44 px touch targets, `100dvh`, no horizontal overflow. More in `docs/DESIGN.md`.

## OpenCode facts (v2.x) used here

Config key is `plugins` (strings or `{package, options}`) and `instructions` (paths/globs/URLs); direct `.ts` files in the global `plugins/` dir load automatically. Agents come from `GET /api/agent`; disable with `agents.<id>.disabled`. `lsp` is preserved in config but language servers are not run. Default permissions let shell run unasked; the "ask" mode adds rules. MCP tools are hidden behind Code Mode unless the server sets `codemode: false`.

The API the pinned version really has, verified on a live pod (`test/fixtures/opencode-api.json`, checked by `test/opencode-contract.test.ts`):

- Agent questions are **forms** (`/api/session/:id/form/:formID/reply`), not `/question`. Slash commands take `{name, text}`. File search is `/api/fs/find`. Permission replies take `decision`.
- `/api/provider` has no models: context limits and the catalog come from `/api/model`, compaction from `/api/config`.
- The TUI reads its default model from `/api/config`; `conversation-proxy.ts` forwards only the `model` field, because the rest holds provider keys.
- When you bump `OPENCODE_VERSION`, refresh the fixture from `GET /openapi.json` of the new version.

## Testing patterns

- Pure parsers get table tests with fixtures in `test/fixtures/`.
- Executor behaviour: build `new Kubernetes("ns")`, stub `kube.kubectl`, call `createPod` (see `test/kubernetes-skills.test.ts`, `test/opencode-config.test.ts`). Shell snippets are executed for real with a temp dir.
- Network: inject a fake `fetch` (constructor args), never hit the internet.
- UI: guards in `test/web-pages.test.ts`; Playwright E2E and axe/overflow audit live in `e2e/` with mocked `/api/**` (screenshots, not snapshot files) and never run inside `bun test`; `test/fuzz.test.ts` uses `fast-check` for parser properties.
- Mocked tests did not catch any of the OpenCode API mismatches: for changes to pods, the proxy, the TUI or the preview, also run the local homologation (`README.md`, "Homologação local") and record it in `docs/homologation.md`.
- A bug fix starts with a failing test. Full verification matrix: `verify.md`.

## Conventions

Conventional commits, one concern each; PR body in pt-BR with screenshots for UI changes. Smallest correct diff, no adjacent refactors, no new dependency without a reason (CVE/licence check). Comments say *why*, one line. Repo `README.md` is user-facing (pt-BR); this file is for agents — keep paths accurate (`test/agents-md.test.ts` fails if a listed path disappears, and checks the list is not gutted).
