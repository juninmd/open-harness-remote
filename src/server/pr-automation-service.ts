import { extractGitHubCiLogs, parseGitHubSlug, pollGitHubCiForSha, type CiRunObserver } from "./ci-monitor";
import { fetchGitHubPrConflict, type ConflictCheck, type ConflictSession } from "./conflict-resolver";
import { createOpenAiCompatibleLlm, type LlmFn } from "./llm";
import type { PullRequestState } from "./closed-pull-requests";
import type { ProviderSettings } from "./providers";
import type { AutomationSession, PrAutomationGateway, PullRequestSnapshot } from "./pr-automation";
import {
  postGitHubPullRequestReview,
  postGitLabMergeRequestReview,
  type PrReviewPublisher,
} from "./pr-review";
import {
  fetchPrDiff,
  fetchReviewComments,
  fetchReviewDecision,
  type ReviewComment,
  type ReviewDecision,
} from "./review-monitor";

type ProviderSource = Pick<ProviderSettings, "readFresh" | "pullRequestStatus">;

function gitlabProjectPath(baseUrl: string, repositoryUrl: string): string | undefined {
  let base: URL;
  let repository: URL;
  try { base = new URL(baseUrl); repository = new URL(repositoryUrl); } catch { return undefined; }
  const root = base.pathname.replace(/\/+$/, "");
  if (repository.protocol !== "https:" || repository.origin !== base.origin || !repository.pathname.startsWith(`${root}/`)) return undefined;
  let path: string;
  try { path = decodeURIComponent(repository.pathname.slice(root.length + 1).replace(/\.git$/i, "")); } catch { return undefined; }
  const parts = path.split("/");
  return parts.length >= 2 && parts.every(part => /^[A-Za-z0-9_.-]{1,255}$/.test(part) && part !== "." && part !== "..") ? path : undefined;
}

/** Builds a per-owner LiteLLM completion function from the encrypted provider profile; undefined when not configured. */
export function createAutomationLlmGetter(
  providers: Pick<ProviderSettings, "readFresh">,
  request: typeof fetch = fetch,
): (owner: string) => Promise<LlmFn | undefined> {
  return async owner => {
    try {
      const profile = await providers.readFresh(owner);
      if (!profile.litellmBaseUrl || !profile.litellmApiKey) return undefined;
      const model = profile.defaultModel?.startsWith("litellm/")
        ? profile.defaultModel.slice("litellm/".length)
        : profile.litellmModels[0];
      if (!model) return undefined;
      return createOpenAiCompatibleLlm({
        baseUrl: profile.litellmBaseUrl,
        apiKey: profile.litellmApiKey,
        model,
        request,
      });
    } catch {
      return undefined;
    }
  };
}

type StateObserver = (session: AutomationSession, state: PullRequestState) => void;

async function githubSnapshot(
  providers: ProviderSource,
  session: AutomationSession,
  request: typeof fetch,
  observe?: StateObserver,
  onCiRun?: CiRunObserver,
): Promise<PullRequestSnapshot | null> {
  const slug = parseGitHubSlug(session.repositoryUrl);
  if (!slug) return null;
  try {
    const profile = await providers.readFresh(session.owner);
    const token = profile.githubToken;
    if (!token) return null;
    const status = await providers.pullRequestStatus(session.owner, session.repositoryUrl, session.prNumber);
    observe?.(session, status.state);
    // A merged or closed PR has nothing left to fix: reacting to its last red CI would reopen the work.
    if (status.state !== "open") return null;
    let ci: PullRequestSnapshot["ci"] = null;
    if (status.checks === "failure") {
      const run = await pollGitHubCiForSha(slug, status.headSha, token, request, onCiRun);
      const logs = run?.status === "failure"
        ? await extractGitHubCiLogs(slug, run.id, token, request)
        : "CI failed; no failed job details available.";
      ci = { status: "failure", id: run?.id || status.headSha, logs };
    } else if (status.checks === "success") {
      const run = await pollGitHubCiForSha(slug, status.headSha, token, request, onCiRun);
      ci = { status: "success", id: run?.id || status.headSha, logs: "" };
    } else if (status.checks === "pending" || status.checks === "none" || status.checks === "unavailable") {
      ci = { status: status.checks, id: status.headSha, logs: "" };
    }
    let review: PullRequestSnapshot["review"] = null;
    const decision: ReviewDecision = await fetchReviewDecision(slug, session.prNumber, token, request);
    const comments: ReviewComment[] = decision === "changes_requested"
      ? await fetchReviewComments(slug, session.prNumber, token, request)
      : [];
    if (decision !== "review_pending" || comments.length > 0) review = { decision, comments };
    return { headSha: status.headSha, ci, review };
  } catch {
    return null;
  }
}

async function gitlabSnapshot(
  providers: ProviderSource,
  session: AutomationSession,
  request: typeof fetch,
  observe?: StateObserver,
): Promise<PullRequestSnapshot | null> {
  try {
    const profile = await providers.readFresh(session.owner);
    if (!profile.gitlabToken) return null;
    const base = profile.gitlabBaseUrl ?? "https://gitlab.com";
    const projectPath = gitlabProjectPath(base, session.repositoryUrl);
    if (!projectPath) return null;
    const status = await providers.pullRequestStatus(session.owner, session.repositoryUrl, session.prNumber);
    observe?.(session, status.state);
    if (status.state !== "open") return null;
    const ci: PullRequestSnapshot["ci"] = status.checks === "failure"
      ? { status: "failure", id: status.headSha, logs: `Pipeline failed in merge request !${session.prNumber}.` }
      : status.checks === "unavailable" || status.checks === "none"
        ? null
        : { status: status.checks, id: status.headSha, logs: "" };
    // GitLab has no single review decision equivalent; check unresolved blocking discussions conservatively.
    let review: PullRequestSnapshot["review"] = null;
    try {
      const response = await request(
        `${base}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${session.prNumber}/discussions?per_page=100`,
        { headers: { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json" }, signal: AbortSignal.timeout(8000), redirect: "error" },
      );
      if (response.ok) {
        const discussions = await response.json().catch(() => null) as Record<string, unknown>[] | null;
        if (Array.isArray(discussions)) {
          const comments: ReviewComment[] = [];
          for (const discussion of discussions) {
            const notes = Array.isArray(discussion.notes) ? discussion.notes as Record<string, unknown>[] : [];
            for (const note of notes) {
              if (note.system === true || note.resolvable !== true || note.resolved === true) continue;
              const author = note.author && typeof note.author === "object" ? note.author as Record<string, unknown> : {};
              const position = note.position && typeof note.position === "object" ? note.position as Record<string, unknown> : {};
              comments.push({
                id: String(note.id ?? ""),
                author: typeof author.username === "string" ? author.username : "unknown",
                body: typeof note.body === "string" ? note.body : "",
                path: typeof position.new_path === "string" ? position.new_path : undefined,
                line: typeof position.new_line === "number" ? position.new_line : undefined,
                url: `${base}/${projectPath}/-/merge_requests/${session.prNumber}#note_${String(note.id ?? "")}`,
              });
            }
          }
          if (comments.length > 0) review = { decision: "changes_requested", comments };
        }
      }
    } catch { /* Review feedback is best-effort; CI still runs. */ }
    return { headSha: status.headSha, ci, review };
  } catch {
    return null;
  }
}

/** Production gateway backed by the owner's encrypted GitHub/GitLab credentials. */
export function createPrAutomationGateway(
  providers: ProviderSource,
  request: typeof fetch = fetch,
  observe?: StateObserver,
  onCiRun?: CiRunObserver,
): PrAutomationGateway {
  return {
    async snapshot(session) {
      if (/^https:\/\/github\.com\//i.test(session.repositoryUrl)) {
        return githubSnapshot(providers, session, request, observe, onCiRun);
      }
      return gitlabSnapshot(providers, session, request, observe);
    },
    async diff(session) {
      try {
        const profile = await providers.readFresh(session.owner);
        if (/^https:\/\/github\.com\//i.test(session.repositoryUrl)) {
          if (!profile.githubToken) return "";
          return await fetchPrDiff(parseGitHubSlug(session.repositoryUrl) ?? session.repositoryUrl, session.prNumber, profile.githubToken, request);
        }
        if (!profile.gitlabToken) return "";
        const base = profile.gitlabBaseUrl ?? "https://gitlab.com";
        const projectPath = gitlabProjectPath(base, session.repositoryUrl);
        if (!projectPath) return "";
        const response = await request(
          `${base}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${session.prNumber}/changes`,
          { headers: { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json" }, signal: AbortSignal.timeout(8000), redirect: "error" },
        );
        if (!response.ok) return "";
        const payload = await response.json().catch(() => null) as { changes?: { old_path?: string; new_path?: string; diff?: string }[] } | null;
        return (payload?.changes ?? []).map(change =>
          `diff --git a/${change.old_path ?? change.new_path ?? ""} b/${change.new_path ?? change.old_path ?? ""}\n${change.diff ?? ""}`,
        ).join("\n");
      } catch {
        return "";
      }
    },
  };
}

/** Production review publisher backed by the owner's GitHub/GitLab credentials. */
export function createPrReviewPublisher(
  providers: ProviderSource,
  request: typeof fetch = fetch,
): PrReviewPublisher {
  return {
    async post(publication) {
      const target = publication.target;
      try {
        const profile = await providers.readFresh(target.owner);
        if (/^https:\/\/github\.com\//i.test(target.repositoryUrl)) {
          if (!profile.githubToken) return null;
          const slug = parseGitHubSlug(target.repositoryUrl);
          if (!slug) return null;
          return await postGitHubPullRequestReview({
            repo: slug,
            prNumber: target.prNumber,
            token: profile.githubToken,
            headSha: publication.headSha,
            verdict: publication.verdict,
            body: publication.body,
            findings: publication.findings,
            request,
          });
        }
        if (!profile.gitlabToken) return null;
        const base = profile.gitlabBaseUrl ?? "https://gitlab.com";
        const projectPath = gitlabProjectPath(base, target.repositoryUrl);
        if (!projectPath) return null;
        return await postGitLabMergeRequestReview({
          baseUrl: base,
          projectPath,
          mrNumber: target.prNumber,
          token: profile.gitlabToken,
          verdict: publication.verdict,
          body: publication.body,
          request,
        });
      } catch {
        return null;
      }
    },
  };
}

/** Production detector for merge conflicts; key tracks the PR head commit. */
export function createConflictDetector(
  providers: ProviderSource,
  request: typeof fetch = fetch,
): (session: ConflictSession) => Promise<ConflictCheck> {
  return async session => {
    try {
      const profile = await providers.readFresh(session.owner);
      if (/^https:\/\/github\.com\//i.test(session.repositoryUrl)) {
        if (!profile.githubToken) return { conflicting: false };
        const number = Number(session.prUrl.match(/\/pull\/(\d+)/)?.[1] ?? 0);
        if (!Number.isSafeInteger(number) || number < 1) return { conflicting: false };
        return await fetchGitHubPrConflict(session.repositoryUrl, number, profile.githubToken, request);
      }
      if (!profile.gitlabToken) return { conflicting: false };
      const base = profile.gitlabBaseUrl ?? "https://gitlab.com";
      const projectPath = gitlabProjectPath(base, session.repositoryUrl);
      if (!projectPath) return { conflicting: false };
      const number = session.prUrl.match(/\/merge_requests\/(\d+)/)?.[1];
      if (!number) return { conflicting: false };
      const response = await request(
        `${base}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${number}`,
        { headers: { "PRIVATE-TOKEN": profile.gitlabToken, Accept: "application/json" }, signal: AbortSignal.timeout(8000), redirect: "error" },
      );
      if (!response.ok) return { conflicting: false };
      const data = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!data || (typeof data.state === "string" && data.state !== "opened")) return { conflicting: false };
      const key = typeof data.sha === "string" ? data.sha : undefined;
      const conflicting = data.has_conflicts === true || data.merge_status === "cannot_be_merged";
      return { conflicting, ...(key ? { key } : {}) };
    } catch {
      return { conflicting: false };
    }
  };
}
