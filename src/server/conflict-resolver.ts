import { parseGitHubSlug } from "./ci-monitor";

export interface ConflictCheck {
  conflicting: boolean;
  key?: string;
}

export interface ConflictSession {
  id: string;
  owner: string;
  title: string;
  prUrl: string;
  branchName: string;
  repositoryUrl: string;
  baseBranch: string;
}

type Fetch = typeof fetch;

/** GitHub marks conflicts with mergeable=false or mergeable_state="dirty"; key tracks the head commit. */
export async function fetchGitHubPrConflict(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<ConflictCheck> {
  const slug = parseGitHubSlug(repo);
  if (!slug) return { conflicting: false };
  try {
    const response = await f(`https://api.github.com/repos/${slug}/pulls/${prNumber}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Harness-Remote",
      },
    });
    if (!response.ok) return { conflicting: false };
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    // Merged or closed: there is no branch left to rebase for this PR.
    if (!data || data.merged === true || (typeof data.state === "string" && data.state !== "open")) return { conflicting: false };
    const head = data.head && typeof data.head === "object" ? data.head as Record<string, unknown> : {};
    const base = data.base && typeof data.base === "object" ? data.base as Record<string, unknown> : {};
    const headSha = typeof head.sha === "string" ? head.sha : undefined;
    const baseSha = typeof base.sha === "string" ? base.sha : undefined;
    const key = headSha ? (baseSha ? `${headSha}:${baseSha}` : headSha) : undefined;
    const conflicting = parseConflictPayload(data);
    return { conflicting, ...(key ? { key } : {}) };
  } catch {
    return { conflicting: false };
  }
}

export function parseConflictPayload(data: Record<string, unknown>): boolean {
  return data.mergeable === false || data.mergeable_state === "dirty" || data.has_conflicts === true;
}

export function buildConflictResolutionPrompt(session: ConflictSession): string {
  return `This is an automatic conflict resolution task for PR: ${session.prUrl}

Branch \`${session.branchName}\` has merge conflicts with \`${session.baseBranch}\`. Follow these steps EXACTLY:

STEP 1 — Fetch and start rebase:
\`\`\`
git fetch --prune origin +refs/heads/*:refs/remotes/origin/*
git rebase origin/${session.baseBranch}
\`\`\`

STEP 2 — Check which files have conflicts:
\`\`\`
git diff --name-only --diff-filter=U
\`\`\`

STEP 3 — For each conflicting file: open it, remove ALL conflict markers (<<<<<<<, =======, >>>>>>>), keep the correct merged content.

STEP 4 — Stage ALL resolved files (REQUIRED before continuing):
\`\`\`
git add -A
\`\`\`

STEP 5 — Verify NO unmerged files remain before continuing:
\`\`\`
git diff --name-only --diff-filter=U
\`\`\`
If this command shows any files, go back to STEP 3 for those files.

STEP 6 — Continue the rebase (DO NOT run git commit — use rebase --continue):
\`\`\`
GIT_EDITOR=true git rebase --continue
\`\`\`

STEP 7 — Verify the rebase completed successfully:
\`\`\`
git log --oneline -5
git status
\`\`\`

The harness publishes branch \`${session.branchName}\` at the end with \`git push --force-with-lease\` (history preserved); do NOT run git push yourself.

CRITICAL RULES:
- NEVER run \`git commit\` during a rebase — always use \`git rebase --continue\`
- NEVER create a new PR — the existing PR is ${session.prUrl}
- Do NOT add new features — only resolve conflicts
- After the workspace is clean, your task is DONE — report what was resolved and stop.`;
}

export interface ConflictResolverDeps {
  listSessions(): Promise<ConflictSession[]>;
  check(session: ConflictSession): Promise<ConflictCheck>;
  isBusy(session: ConflictSession): boolean | Promise<boolean>;
  relaunch(session: ConflictSession, prompt: string): Promise<void>;
  notify?(session: ConflictSession, message: string): Promise<void>;
  now?(): number;
}

/** Detects conflicting PRs and relaunches the session once per conflicting head commit. */
export class ConflictResolver {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastCheckAt = 0;
  private readonly seen = new Map<string, string>();

  constructor(
    private readonly deps: ConflictResolverDeps,
    private readonly minIntervalMs = 5 * 60_000,
  ) {}

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.check(); }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  async check(now = this.now()): Promise<void> {
    if (this.busy) return;
    if (this.minIntervalMs > 0 && now - this.lastCheckAt < this.minIntervalMs) return;
    this.lastCheckAt = now;
    this.busy = true;
    try {
      const sessions = await this.deps.listSessions();
      const live = new Set(sessions.map(session => session.id));
      for (const id of [...this.seen.keys()]) if (!live.has(id)) this.seen.delete(id);
      for (const session of sessions) {
        try {
          if (await this.deps.isBusy(session)) continue;
          const result = await this.deps.check(session);
          if (!result.conflicting) continue;
          const key = result.key ?? "conflict";
          if (this.seen.get(session.id) === key) continue;
          this.seen.set(session.id, key);
          try {
            await this.deps.relaunch(session, buildConflictResolutionPrompt(session));
          } catch (failure) {
            await this.deps.notify?.(
              session,
              `Conflito de merge em "${session.title}": não foi possível retomar a sessão — ${failure instanceof Error ? failure.message : "erro desconhecido"}`,
            );
          }
        } catch (failure) {
          console.warn(`Conflict resolver [${session.id}]: ${failure instanceof Error ? failure.message : "failed"}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
