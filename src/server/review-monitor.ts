import { createHash } from "node:crypto";
import { parseGitHubSlug } from "./ci-monitor";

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

## Review Comments

${sections}

## Instructions
1. Address every comment.
2. Commit with \`fix: address review feedback\`.
3. Leave the workspace clean.
Do not refactor unrelated code.`;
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
        query: "query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewDecision}}}",
        variables: { o: owner, n: name, p: prNumber },
      }),
    });
    if (!response.ok) return "review_pending";
    const data = (await response.json()) as {
      data?: { repository?: { pullRequest?: { reviewDecision?: string | null } } };
    };
    return parseReviewDecision(data?.data?.repository?.pullRequest?.reviewDecision ?? undefined);
  } catch {
    return "review_pending";
  }
}

export async function fetchReviewComments(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<ReviewComment[]> {
  const slug = parseGitHubSlug(repo);
  if (!slug) return [];
  try {
    const response = await f(
      `https://api.github.com/repos/${slug}/pulls/${prNumber}/comments?per_page=100`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Harness-Remote",
        },
      },
    );
    if (!response.ok) return [];
    const rows = (await response.json()) as Record<string, unknown>[];
    if (!Array.isArray(rows)) return [];
    return rows.flatMap(row => {
      if (!row || typeof row !== "object") return [];
      const user = row.user && typeof row.user === "object" ? row.user as Record<string, unknown> : {};
      return [{
        id: String(row.id ?? ""),
        author: typeof user.login === "string" ? user.login : "unknown",
        body: typeof row.body === "string" ? row.body : "",
        path: typeof row.path === "string" ? row.path : undefined,
        line: typeof row.line === "number" ? row.line : undefined,
        url: typeof row.html_url === "string" ? row.html_url : "",
      }];
    });
  } catch {
    return [];
  }
}

/** Unified diff of a PR (GitHub). Empty string on failure. */
export async function fetchPrDiff(
  repo: string,
  prNumber: number,
  token: string,
  f: Fetch = fetch,
): Promise<string> {
  const slug = parseGitHubSlug(repo);
  if (!slug) return "";
  try {
    const response = await f(`https://api.github.com/repos/${slug}/pulls/${prNumber}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3.diff",
        "User-Agent": "Harness-Remote",
      },
    });
    return response.ok ? await response.text() : "";
  } catch {
    return "";
  }
}
