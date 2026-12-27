import { excerptLog, readLogTail } from "./ci-log";
import type { CiRun } from "./ci-monitor";
import { redactSecrets } from "./utils/secret-redactor";

/**
 * Why CI is red. `code`: something an agent can fix. `blocked`: the provider refused to start the jobs (billing or
 * quota), so the code was never tested. `unreadable`: no details, usually a missing token permission.
 */
export type CiFailure = { kind: "code" | "blocked" | "unreadable"; text: string };

type Row = Record<string, unknown>;
type Get = (path: string, accept?: string) => Promise<Response | null>;

/** Leaves room for the instructions inside the 3000-character prompt. */
export const CI_LOG_BUDGET = 1900;
const MAX_JOBS = 3;
const FAILED = new Set(["failure", "timed_out", "action_required", "startup_failure"]);
/** GitHub reports a refused job only as an annotation sentence; there is no machine-readable code. */
const BILLING = /account payments have failed|spending limit|exceeded.{0,15}(?:spending|usage) limit|actions budget is preventing further use/i;

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter((row): row is Row => Boolean(row) && typeof row === "object") : [];

function getter(root: string, headers: Record<string, string>, request: typeof fetch): Get {
  return async (path, accept) => {
    // Network failures propagate: the caller retries on the next tick instead of recording "no details".
    const response = await request(`${root}${path}`, {
      headers: accept ? { ...headers, Accept: accept } : headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status >= 500 || response.status === 429) throw new Error(`CI details: HTTP ${response.status}`);
    return response.ok ? response : null;
  };
}

async function list(get: Get, path: string, key?: string): Promise<Row[]> {
  const payload: unknown = await (await get(path))?.json().catch(() => null);
  return rows(key ? (payload as Row | null | undefined)?.[key] : payload);
}

type Detail = { name: string; body: string; log?: string };

function summarize(details: Detail[], blocked: string[]): CiFailure {
  if (details.length) {
    const share = Math.floor(CI_LOG_BUDGET / Math.min(details.length, MAX_JOBS)) - 40;
    const blocks = details.slice(0, MAX_JOBS).map(({ name, body, log }) => {
      const head = [`Job: ${name.slice(0, 80)}`, body.slice(0, log ? 200 : share - 90)].filter(Boolean).join("\n");
      return log ? `${head}\n${excerptLog(log, share - head.length)}` : head;
    });
    const others = details.slice(MAX_JOBS).map(item => item.name);
    if (others.length) blocks.push(`Also failed: ${others.join(", ").slice(0, 100)}`);
    return { kind: "code", text: blocks.join("\n\n") };
  }
  if (blocked.length) return { kind: "blocked", text: [...new Set(blocked)].join("\n").slice(0, 500) };
  return { kind: "unreadable", text: "" };
}

/** Reads the failed jobs' logs, falling back to check annotations when the token cannot read Actions. */
export async function githubCiFailure(
  slug: string, sha: string, failedRuns: CiRun[], token: string, request: typeof fetch = fetch,
): Promise<CiFailure> {
  const get = getter(`https://api.github.com/repos/${slug}`, {
    Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Harness-Remote",
  }, request);
  const annotations = async (checkId: unknown) =>
    (await list(get, `/check-runs/${String(checkId)}/annotations?per_page=50`)).map(note => {
      const path = text(note.path);
      const where = path && path !== ".github" ? `${path}:${String(note.start_line ?? "")} ` : "";
      return redactSecrets(`${where}${text(note.message)}`);
    }).filter(Boolean);

  const details: Detail[] = [];
  const blocked: string[] = [];
  const seenJobs = new Set<string>();
  for (const run of failedRuns) {
    for (const job of await list(get, `/actions/runs/${run.id}/jobs?per_page=100`, "jobs")) {
      if (!FAILED.has(text(job.conclusion))) continue;
      seenJobs.add(String(job.id));
      const name = `${run.name ? `${run.name} / ` : ""}${text(job.name) || "job"}`;
      const steps = rows(job.steps);
      if (!steps.length) {
        // The job never ran: the reason is only in the annotations.
        const notes = await annotations(job.id);
        const refusal = notes.find(note => BILLING.test(note));
        if (refusal) blocked.push(refusal);
        else if (notes.length) details.push({ name, body: notes.join("\n") });
        continue;
      }
      const response = details.length < MAX_JOBS ? await get(`/actions/jobs/${String(job.id)}/logs`) : null;
      const log = response ? await readLogTail(response) : "";
      const failedSteps = steps.filter(step => step.conclusion === "failure").map(step => `step: ${text(step.name)}`).join("\n");
      const notes = log || details.length >= MAX_JOBS ? "" : (await annotations(job.id)).join("\n");
      details.push({ name, body: [failedSteps, notes].filter(Boolean).join("\n"), log });
    }
  }
  // Checks of other apps, and every check when the token has no Actions permission.
  for (const check of await list(get, `/commits/${sha}/check-runs?per_page=100`, "check_runs")) {
    if (!FAILED.has(text(check.conclusion)) || seenJobs.has(String(check.id))) continue;
    const output = check.output && typeof check.output === "object" ? check.output as Row : {};
    const notes = Number(output.annotations_count) > 0 ? await annotations(check.id) : [];
    const actions = (check.app as Row | undefined)?.slug === "github-actions";
    const refusal = actions ? [...notes, text(output.summary)].find(note => BILLING.test(note)) : undefined;
    if (refusal) { blocked.push(refusal); continue; }
    const body = [text(output.title), redactSecrets(text(output.summary)).slice(0, 800), ...notes].filter(Boolean).join("\n");
    if (body) details.push({ name: text(check.name) || "check", body });
  }
  const statuses = await get(`/commits/${sha}/status`);
  for (const status of rows((await statuses?.json().catch(() => null) as Row | null | undefined)?.statuses)) {
    if (status.state !== "failure" && status.state !== "error") continue;
    const body = redactSecrets([text(status.description), text(status.target_url)].filter(Boolean).join("\n"));
    if (body) details.push({ name: text(status.context) || "status", body });
  }
  return summarize(details, blocked);
}

/** GitLab names the reason of each failed job, so quota refusals need no text matching. */
export async function gitlabCiFailure(
  baseUrl: string, projectPath: string, mrNumber: number, token: string, request: typeof fetch = fetch,
): Promise<CiFailure> {
  const get = getter(`${baseUrl.replace(/\/+$/, "")}/api/v4/projects/${encodeURIComponent(projectPath)}`, {
    "PRIVATE-TOKEN": token, Accept: "application/json",
  }, request);
  const [pipeline] = await list(get, `/merge_requests/${mrNumber}/pipelines?per_page=1`);
  if (!pipeline) return summarize([], []);
  const details: Detail[] = [];
  const blocked: string[] = [];
  for (const job of await list(get, `/pipelines/${String(pipeline.id)}/jobs?scope[]=failed&per_page=100`)) {
    if (job.allow_failure === true) continue;
    const name = text(job.name) || "job";
    const reason = text(job.failure_reason);
    if (reason === "ci_quota_exceeded") { blocked.push(`GitLab: ${reason} (${name})`); continue; }
    const response = details.length < MAX_JOBS ? await get(`/jobs/${String(job.id)}/trace`, "text/plain") : null;
    const log = response ? await readLogTail(response) : "";
    details.push({ name, body: reason ? `failure_reason: ${reason}` : "", log });
  }
  return summarize(details, blocked);
}
