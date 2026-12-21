# AGENTS.md — Harness Remote

Control OpenCode sessions running in Kubernetes pods from a phone. **Bun** manager (`src/server`) + **React 19 / TypeScript / Vite** client (`src/web`), PostgreSQL state, one pod + PVC per session. UI copy is pt-BR; code, identifiers, comments and commits are English. Read this file first, then jump with the tables below instead of grepping blind.

## Commands

| Task | Command |
|---|---|
| Types | `bun run check` (`tsc --noEmit`) |
| Tests | `CI=true bun test` (add a path to scope: `bun test test/ports.test.ts`; `bunfig.toml` ignores `e2e/`) |
| Fuzz tests | `bun run test:fuzz` (`fast-check`, no browser needed) |
| Browser E2E + audit | `bun run test:e2e` / `bun run audit:visual` (Playwright + axe-core against Vite with mocked `/api/**`; set `HARNESS_E2E_CHROME` to reuse system Chrome) |
| Build client | `bun run build` (Vite → `dist/web`; the server refuses to start without it) |
| Dev client | `bun run dev` (Vite :5173, proxies to manager :3000) |
| Run manager | `bun src/server/index.ts` (needs `DATABASE_URL` and `HARNESS_NAMESPACE`; `HARNESS_CAPACITY` defaults to 1, `PORT` to 3000; `HARNESS_DEV_NO_AUTH=1` skips OAuth locally; agent-requested PRs need `HARNESS_AUTH_SECRET` ≥ 32 bytes and `HARNESS_INTERNAL_URL`) |

Done = `check` clean, tests green, `build` green. Tests marked `skipIf(!HARNESS_TEST_DATABASE_URL)` need PostgreSQL and are skipped locally (CI runs them against Postgres 17); say so when you could not run them. Never hand-edit `bun.lock` or `dist/`.

## Where things live

| I need to change… | Look in |
|---|---|
| HTTP routes, auth gate, static files | `src/server/index.ts` (route table is one long `fetch`; SPA paths in `spaRoutes`) |
| Checkpoints por turno, rewind, diff por turno e revisão de diff | `src/server/checkpoints.ts` (scripts Git no pod), `src/server/session-turns.ts` (SQL + rewind), `src/web/pages/session/DiffPane.tsx`, `src/web/pages/session/diffParse.ts`, `src/web/pages/session/diffSplit.ts`, `src/web/pages/session/diffTree.ts`, `src/web/pages/session/diffNotes.ts`, `src/web/pages/session/reviewProgress.ts`, `src/web/pages/session/turnScope.ts`, migration `016_session_turns.sql` |
| Session lifecycle (create/stop/resume/archive, capacity) | `src/server/sessions.ts` (SQL) + `src/server/kubernetes.ts` (pods, PVC, `kubectl exec`, port-forward, init containers) |
| Pod image, pull secret, storage and compute defaults | `src/server/runner-config.ts` (env → validated config; no literals in `kubernetes.ts`), `docs/deploy.md` |
| Talking to OpenCode inside a pod | `src/server/opencode.ts`, `src/shared/questions.ts` (forms ↔ question cards), `conversation-proxy.ts` (SSE/proxy on :14100), `terminal.ts` + `terminal-sessions.ts` (TUI/shell websocket), `vscode.ts` + `vscode-proxy.ts` (optional code-server) |
| Board/kanban, issue label sync, inbox | `src/server/lanes.ts`, `lane-store.ts`, `issues.ts`, `inbox.ts`, `src/shared/board.ts`, `src/shared/lanes.ts`, `src/web/pages/Board.tsx`, `Inbox.tsx`, `src/web/pages/settings/Lanes.tsx` |
| Provider settings, secrets, per-session `OPENCODE_CONFIG_CONTENT` | `src/server/providers.ts` (`validateProviderUpdate`, `runnerEnvironment`) + `opencode-config.ts` (plugins/instructions validation, shared paths) |
| Agents / catalogs (npm plugins, MCP registry, skills, Go models) | `agents.ts`, `catalogs.ts`, `skill-sources.ts`, `go-models.ts` |
| Preview port picker (listening ports read from the pod) | `ports.ts`, `preview-auth.ts`, `pages/session/PreviewPane.tsx` |
| PRs and MRs (manual and agent-requested) | `pull-request-flow.ts`, `pr-requests.ts`, `deploy/harness-mcp.ts` (the agent's `create_pull_request` tool) |
| PR automation, routines, queue and backlog planning | `pr-automation.ts`, `pr-automation-service.ts`, `pr-reactions.ts`, `ci-monitor.ts`, `review-monitor.ts`, `spec-compliance.ts`, `conflict-resolver.ts`, `session-automation.ts`, `routines.ts`, `routine-runner.ts`, `cron.ts`, `work-queue.ts`, `task-plan.ts`, `planner.ts`, `plan-validation.ts`, `docs/automation.md` |
| Validation gate, PR evidence, pre-push hook guard | `validation.ts`, `validation-store.ts`, `pr-evidence.ts`, `hook-guard.ts`, `deploy/validate-workspace.ts`, `deploy/git-hooks/`, `deploy/runner.Dockerfile` |
| Multi-user: OIDC login, admin API + audit log, per-account quota, pod placement/hardening, metrics, NetworkPolicy | `auth.ts` (OIDC), `admin.ts`, `audit.ts`, `metrics.ts`, `placement.ts`, `mcp-catalog.ts` + `mcp-policy.ts` (company MCP marketplace, `HARNESS_MCP_POLICY`, `pages/settings/CompanyMcps.tsx`), `Sessions.maxPerAccount` in `sessions.ts`, `deploy/kubernetes.yaml`, `docs/enterprise.md` |
| Auth, push notifications, Telegram, preview subdomains | `auth.ts`, `github-app.ts`, `push.ts` + `web-push.ts`, `telegram.ts`, `attention.ts`, `preview-auth.ts` |
| Agent templates, saved prompts, skill ranking | `agent-templates.ts` + `templates/`, `prompt-templates.ts` + `migrations/021_prompt_templates.sql`, `skill-matcher.ts` + `src/shared/skill-match.ts` |
| Security hardening, redaction, token health, diagnostics | `src/server/security/headers.ts`, `src/server/security/rate-limit.ts`, `src/server/security/token-health.ts`, `src/server/utils/secret-redactor.ts`, `src/server/failure-code.ts`, `src/server/opencode-doctor.ts`, `src/server/doctor-cli.ts`, `src/web/pages/settings/OpenCodeDoctor.tsx` |
| DB schema | `migrations/NNN_*.sql` (append-only and idempotent: `IF NOT EXISTS`; the runner in `index.ts` just executes the files, there is no down step) |
| Router, auth context, fetch wrapper | `src/web/app/router.tsx`, `auth.tsx`, `api.ts` (errors carry the server message) |
| A page | `src/web/pages/<Page>.tsx`; its parts in the same-named lowercase folder (`pages/session/`, `pages/settings/`, …) |
| Lazy routes, polling | `src/web/App.tsx` + `app/lazyPage.ts`; `app/poll.ts` (`pollWhileVisible`) |
| Selects | `src/web/app/ChoiceSelect.tsx` (one searchable Sonido `Combobox` for every select) + `choices.ts` |
| Styles | `styles.css` and `focus.css` (layer `harness`), `tailwind.css`, `sonido-overrides.css` + `mobile.css` (unlayered), `sonido-styles.ts`; the layer order is declared in `src/web/index.html` |
| Service worker / PWA | `src/web/public/sw.js` (build markers `/*BUILD*/` and `/*PRECACHE*/` are filled by `vite-sw-precache.ts`; edit the shell list there, the cache name is per build), `src/web/pwa/register.ts`, `src/web/pwa/PwaPrompts.tsx`, `src/web/app/ConnectionNotice.tsx`, `manifest.webmanifest` |
| Deploy, homologation (minikube/k3s), runner image | `deploy/` (`homologate.ts`, `homologate-tui.ts`, `mock-llm.ts` + its copy in `mock-llm.yaml`), `Dockerfile`, `docs/deploy.md`, `.github/workflows/ci.yml` |
| Design notes | `docs/ui.md`, `docs/homologation.md`, `docs/designs/opencode-remote.md` |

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

## Frontend rules that bite

- **CSS layers**: `theme, base, sonido.tokens, sonido.base, components, harness, sonido.components, sonido.motion, utilities`. Unlayered CSS beats every layer; Sonido component CSS sits *after* `harness`, so harness overrides of Sonido parts must be unlayered (`sonido-overrides.css`). Tailwind v4 runs without preflight; utilities win over `harness`.
- **Sonido**: every component used needs its CSS imported in `sonido-styles.ts` (a test fails otherwise). Type-only imports go in a separate `import type {…} from "@juninmd/sonido"`.
- **Pages are lazy** (`React.lazy` via `lazyPage`): never statically import a page from `App.tsx`; `@xterm/*` may only be imported from `pages/Terminal.tsx` or `pages/terminal/` (a test enforces both) — it is ~320 kB.
- **Polling** goes through `pollWhileVisible` (no overlap, pauses when hidden). Do not add bare `setInterval` to hit the API (legacy exceptions: `src/web/pages/PullRequests.tsx`, `src/web/pages/session/useSessionPolling.ts`; do not copy them).
- **Element ids** (`#save`, `#terminal-status`, …) are contracts with tests and homologation scripts; `test/web-pages.test.ts` lists them.
- **Counts** use `plural()` from `app/format.ts`, never "item(s)" (a test enforces it).
- Mobile-first: 390 px width, 44 px touch targets, `100dvh`, no horizontal overflow.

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
- A bug fix starts with a failing test.

## Conventions

Conventional commits, one concern each; PR body in pt-BR with screenshots for UI changes. Smallest correct diff, no adjacent refactors, no new dependency without a reason (CVE/licence check). Comments say *why*, one line. Repo `README.md` is user-facing (pt-BR); this file is for agents — keep paths below accurate (`test/agents-md.test.ts` fails if a listed path disappears).
