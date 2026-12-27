import { createHash } from "node:crypto";
import { parseGitHubSlug } from "./ci-monitor";
import { NO_FINDINGS_MARKER } from "./pr-review-adapters";

export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  path?: string;
  line?: number;
  url: string;
}

export type ReviewDecision = "approved" | "changes_requested" | "review_pending";

type Fetch = typeof fetch;

export function parseReviewDecision(decision: string | undefined): ReviewDecision {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes_requested";
  return "review_pending";
}

/** Stable id of a comment set, so the same feedback is never processed twice. */
export function buildReviewFingerprint(comments: ReviewComment[]): string {
  if (comments.length === 0) return "";
  const ids = comments.map(comment => comment.id).sort();
  return createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 16);
}

export function parsePrNumber(prUrl: string): number | null {
  const match = prUrl.match(/\/pull\/(\d+)/);
  return match ? Number(match[1]) : null;
}

export function buildReviewRecoveryPrompt(
  session: { id: string; title: string },
  comments: ReviewComment[],
  branch: string,
): string {
  // Comments go last: a long review may be cut to the prompt limit, the instructions may not.
  const sections = comments
    .map(comment => {
      const location = comment.path ? `**File:** \`${comment.path}\`:${comment.line ?? "general"}` : "**General comment**";
      return `### ${comment.author}\n${location}\n\n${comment.body}`;
    })
    .join("\n\n---\n\n");
  return `You are addressing pull request review feedback. Work on the current branch; never open a new branch or PR and do not run git push (the harness publishes branch \`${branch}\`). Run unattended: do not ask questions.

## Session
- **ID:** ${session.id}
- **Title:** ${session.title}

## Instructions
1. Address every comment.
2. Commit with \`fix: address review feedback\`.
3. Leave the workspace clean.
Do not refactor unrelated code.

## Review Comments

${sections}`;
}

export async function fetchReviewDecision(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<ReviewDecision> {
  const slug = parseGitHubSlug(repo);
  if (!slug) return "review_pending";
  const [owner, name] = slug.split("/");
  try {
    const response = await f("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "Harness-Remote",
      },
      body: JSON.stringify({
        query: "query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewDecision latestOpinionatedReviews(first:100,writersOnly:true){nodes{state}}}}}",
        variables: { o: owner, n: name, p: prNumber },
      }),
    });
    if (!response.ok) return "review_pending";
    const data = (await response.json()) as {
      data?: { repository?: { pullRequest?: {
        reviewDecision?: string | null;
        latestOpinionatedReviews?: { nodes?: ({ state?: string } | null)[] | null } | null;
      } } };
    };
    const pull = data?.data?.repository?.pullRequest;
    if (pull?.reviewDecision) return parseReviewDecision(pull.reviewDecision);
    // Without a rule that requires reviews GitHub may leave the decision empty; a standing request still counts.
    const requested = pull?.latestOpinionatedReviews?.nodes?.some(review => review?.state === "CHANGES_REQUESTED");
    return requested ? "changes_requested" : "review_pending";
  } catch {
    return "review_pending";
  }
}

const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_PAGES = 5;

/**
 * Anyone can comment on a public repository, and this text becomes the agent's prompt: only people with a role in the
 * repository count, plus GitHub Apps, which can review only where an administrator installed them.
 */
function trusted(row: Record<string, unknown>): boolean {
  const user = row.user && typeof row.user === "object" ? row.user as Record<string, unknown> : {};
  return WRITERS.has(String(row.author_association)) || user.type === "Bot";
}

const login = (row: Record<string, unknown>) => {
  const user = row.user && typeof row.user === "object" ? row.user as Record<string, unknown> : {};
  return typeof user.login === "string" ? user.login : "unknown";
};

/**
 * Inline comments and the text of each standing "changes requested" review, from trusted authors only. Null when the
 * only request is the harness's own notice that a gate refused the change, which asks nobody for anything.
 */
export async function fetchReviewFeedback(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<ReviewComment[] | null> {
  const slug = parseGitHubSlug(repo);
  if (!slug) return [];
  const pages = async (resource: "comments" | "reviews") => {
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await f(
        `https://api.github.com/repos/${slug}/pulls/${prNumber}/${resource}?per_page=100&page=${page}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "Harness-Remote",
          },
          signal: AbortSignal.timeout(8000),
        },
      );
      // Partial feedback would be marked as processed, so the whole read fails and is retried on the next tick.
      if (!response.ok) throw new Error(`GitHub reviews: HTTP ${response.status}`);
      const batch: unknown = await response.json();
      if (!Array.isArray(batch)) break;
      rows.push(...batch.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object"));
      if (batch.length < 100) break;
    }
    return rows.filter(trusted);
  };
  const [reviews, comments] = await Promise.all([pages("reviews"), pages("comments")]);
  // GitHub lists reviews oldest first; an approval or dismissal after the request withdraws it.
  const standing = new Map<string, Record<string, unknown>>();
  for (const review of reviews) {
    if (["CHANGES_REQUESTED", "APPROVED", "DISMISSED"].includes(String(review.state))) standing.set(login(review), review);
  }
  const field = (value: unknown) => typeof value === "string" ? value : "";
  const requests = [...standing.values()].filter(review => review.state === "CHANGES_REQUESTED");
  const answerable = requests.filter(review => !field(review.body).includes(NO_FINDINGS_MARKER));
  if (requests.length && !answerable.length && !comments.length) return null;
  return [
    ...answerable.filter(review => field(review.body).trim()).map(review => ({
      id: `review-${String(review.id)}`,
      author: login(review),
      body: field(review.body),
      url: field(review.html_url),
    })),
    ...comments.map(row => ({
      id: String(row.id ?? ""),
      author: login(row),
      body: field(row.body),
      path: typeof row.path === "string" ? row.path : undefined,
      line: typeof row.line === "number" ? row.line : undefined,
      url: field(row.html_url),
    })),
  ];
}

/** Unified diff of a PR (GitHub). Throws when it cannot be read: an empty text would look like a change without code. */
export async function fetchPrDiff(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<string> {
  const slug = parseGitHubSlug(repo);
  if (!slug) throw new Error("not a GitHub repository");
  const response = await f(`https://api.github.com/repos/${slug}/pulls/${prNumber}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github.v3.diff",
      "User-Agent": "Harness-Remote",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub diff: HTTP ${response.status}`);
  return response.text();
}
