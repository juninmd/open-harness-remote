import type { CiRunSample } from "./ci-metrics";

export type CiStatus = "pending" | "success" | "failure" | "not_found";

export interface CiRun {
  status: CiStatus;
  id: string;
  name: string;
  url: string;
  /** Present when the run is completed and GitHub returned usable timestamps. */
  durationMs?: number;
}

export type CiRunObserver = (sample: CiRunSample) => void | Promise<void>;

type Fetch = typeof fetch;

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** Computes a completed workflow run duration preferring run_started_at and updated_at, then created_at. */
export function workflowRunDurationMs(run: Record<string, unknown>): number | null {
  if (run.status !== "completed") return null;
  const start = parseTimestamp(run.run_started_at) ?? parseTimestamp(run.created_at);
  const end = parseTimestamp(run.updated_at) ?? parseTimestamp(run.completed_at);
  if (start === null || end === null || end < start) return null;
  const durationMs = Math.round(end - start);
  return durationMs <= 24 * 60 * 60 * 1000 ? durationMs : null;
}

async function notifyObserved(
  observe: CiRunObserver | undefined,
  slug: string,
  run: Record<string, unknown>,
  status: CiStatus,
  id: string,
  name: string,
  durationMs: number | null,
): Promise<void> {
  if (!observe || (status !== "success" && status !== "failure") || durationMs === null) return;
  const recordedAt = run.updated_at ?? run.completed_at ?? run.run_started_at ?? run.created_at;
  try {
    await observe({
      repository: slug,
      workflowName: name || "workflow",
      runId: id,
      status,
      durationMs,
      recordedAt: typeof recordedAt === "string" && Number.isFinite(Date.parse(recordedAt))
        ? new Date(recordedAt).toISOString()
        : new Date().toISOString(),
    });
  } catch {
    // Duration capture is best-effort and must never break CI polling.
  }
}

/** Parses "owner/repo" from a GitHub URL or slug. */
export function parseGitHubSlug(repo: string): string | null {
  const match =
    repo.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#]|$)/i) ??
    repo.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/);
  return match ? (match[1] as string) : null;
}

const ghHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "Harness-Remote",
});

/** Single (non-blocking) poll of the latest GitHub Actions run for a branch. */
export async function pollGitHubCi(
  slug: string,
  branch: string,
  token: string,
  f: Fetch = fetch,
  observe?: CiRunObserver,
): Promise<CiRun | null> {
  try {
    const response = await f(
      `https://api.github.com/repos/${slug}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`,
      { headers: ghHeaders(token) },
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { workflow_runs?: Record<string, unknown>[] };
    const run = data.workflow_runs?.[0];
    if (!run) return null;
    const status: CiStatus = run.status === "completed"
      ? (run.conclusion === "success" ? "success" : "failure")
      : "pending";
    const id = String(run.id ?? "");
    const name = typeof run.name === "string" ? run.name : "";
    const durationMs = workflowRunDurationMs(run);
    await notifyObserved(observe, slug, run, status, id, name, durationMs);
    return {
      status,
      id,
      name,
      url: typeof run.html_url === "string" ? run.html_url : "",
      ...(durationMs === null ? {} : { durationMs }),
    };
  } catch {
    return null;
  }
}

/** Summarises failed jobs/steps of a run (logs endpoint is a zip, so we use job metadata). */
export async function extractGitHubCiLogs(
  slug: string,
  runId: string,
  token: string,
  f: Fetch = fetch,
): Promise<string> {
  try {
    const response = await f(`https://api.github.com/repos/${slug}/actions/runs/${runId}/jobs`, {
      headers: ghHeaders(token),
    });
    if (!response.ok) return `Failed to read CI jobs: ${response.status}`;
    const data = (await response.json()) as { jobs?: Record<string, unknown>[] };
    const failed = (data.jobs ?? []).filter(job => job.conclusion === "failure");
    if (failed.length === 0) return "CI failed; no failed job details available.";
    return failed
      .map(job => {
        const steps = ((job.steps ?? []) as Record<string, unknown>[])
          .filter(step => step.conclusion === "failure")
          .map(step => `  - step: ${String(step.name ?? "")}`)
          .join("\n");
        return `Job: ${String(job.name ?? "")}\nURL: ${String(job.html_url ?? "")}${steps ? `\n${steps}` : ""}`;
      })
      .join("\n\n");
  } catch (failure) {
    return `Failed to read CI jobs: ${failure instanceof Error ? failure.message : String(failure)}`;
  }
}

/** Single poll of the latest GitHub Actions run for a commit SHA. */
export async function pollGitHubCiForSha(
  slug: string,
  sha: string,
  token: string,
  f: Fetch = fetch,
  observe?: CiRunObserver,
): Promise<CiRun | null> {
  try {
    const response = await f(
      `https://api.github.com/repos/${slug}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=1`,
      { headers: ghHeaders(token) },
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { workflow_runs?: Record<string, unknown>[] };
    const run = data.workflow_runs?.[0];
    if (!run) return null;
    const status: CiStatus = run.status === "completed"
      ? (run.conclusion === "success" ? "success" : "failure")
      : "pending";
    const id = String(run.id ?? "");
    const name = typeof run.name === "string" ? run.name : "";
    const durationMs = workflowRunDurationMs(run);
    await notifyObserved(observe, slug, run, status, id, name, durationMs);
    return {
      status,
      id,
      name,
      url: typeof run.html_url === "string" ? run.html_url : "",
      ...(durationMs === null ? {} : { durationMs }),
    };
  } catch {
    return null;
  }
}

/** Prompt used to send CI failures back to the same session. The manager publishes the branch. */
export function buildCiRecoveryPrompt(title: string, ciLogs: string, branch: string): string {
  return `You are continuing work on: "${title}".
A pull request exists for your changes, but CI failed. Fix the errors on the current branch.

## CI Failure Details

\`\`\`
${ciLogs}
\`\`\`

## Instructions
1. Find the root cause of each failure.
2. Fix the code and commit with a conventional commit message.
3. Leave the workspace clean; the harness publishes branch \`${branch}\` automatically.

Do NOT create a new branch or a new PR and do NOT run git push.`;
}
