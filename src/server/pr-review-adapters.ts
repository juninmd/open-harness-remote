import { parseGitHubSlug } from "./ci-monitor";
import type { ApprovalPolicyDecision, PrReviewResult, ReviewFinding, ReviewVerdict, ValidationStatus } from "./pr-review-core";

export type ReviewTarget = {
  id: string;
  owner: string;
  title?: string;
  prUrl: string;
  prNumber: number;
  branchName?: string;
  repositoryUrl: string;
};

export interface ReviewPublication {
  target: ReviewTarget;
  headSha: string;
  verdict: ReviewVerdict;
  body: string;
  findings: ReviewFinding[];
}

export interface PrReviewPublisher {
  post(publication: ReviewPublication): Promise<{ id?: string; url?: string } | null>;
}

/** Marks a refusal without findings, so the automation does not answer its own notice as if it were human feedback. */
export const NO_FINDINGS_MARKER = "<!-- harness-review:no-findings -->";

export function formatReviewBody(
  result: PrReviewResult,
  decision: ApprovalPolicyDecision,
  validationStatus: ValidationStatus,
): string {
  const lines = [
    "## Automated PR review",
    "",
    `**Verdict:** ${decision.decision}`,
    `**Head:** \`${result.headSha}\``,
    `**Validation:** ${validationStatus}`,
    "",
    result.summary || (result.findings.length ? "" : "No findings."),
    "",
  ];
  if (!result.findings.length) lines.unshift(NO_FINDINGS_MARKER);
  if (result.findings.length > 0) {
    lines.push("### Findings", "");
    for (const finding of result.findings) {
      const location = finding.path + (finding.line !== undefined ? `:${finding.line}` : "");
      lines.push(`- **${finding.severity}** \`${location}\` — ${finding.message}`);
    }
    lines.push("");
  }
  if (result.discarded > 0) lines.push(`_Discarded because the quoted code is not in the diff: ${result.discarded}._`, "");
  lines.push("### Approval policy", "");
  for (const reason of decision.reasons) lines.push(`- ${reason}`);
  return lines.join("\n");
}

export async function postGitHubPullRequestReview(input: {
  repo: string;
  prNumber: number;
  token: string;
  headSha: string;
  verdict: ReviewVerdict;
  body: string;
  findings: ReviewFinding[];
  request?: typeof fetch;
}): Promise<{ id?: string; url?: string } | null> {
  const slug = parseGitHubSlug(input.repo);
  if (!slug) return null;
  const event = input.verdict === "approve" ? "APPROVE" : input.verdict === "request_changes" ? "REQUEST_CHANGES" : "COMMENT";
  const comments = input.findings
    .filter(finding => finding.path && finding.line !== undefined)
    .slice(0, 50)
    .map(finding => ({
      path: finding.path,
      line: finding.line,
      side: "RIGHT",
      body: `**${finding.severity}** ${finding.message}`,
    }));
  const send = (attempt: { event: string; body: string; comments: typeof comments }) => (input.request ?? fetch)(
    `https://api.github.com/repos/${slug}/pulls/${input.prNumber}/reviews`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Harness-Remote",
      },
      body: JSON.stringify({
        commit_id: input.headSha,
        event: attempt.event,
        body: attempt.body,
        ...(attempt.comments.length > 0 ? { comments: attempt.comments } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  try {
    let attempt = { event, body: input.body, comments };
    let response = await send(attempt);
    // GitHub refuses a verdict from the pull request's own author, which is the usual case with a personal token.
    if (response.status === 422 && event !== "COMMENT") {
      attempt = { ...attempt, event: "COMMENT", body: `${input.body}\n\n_Posted as a comment: GitHub did not accept the ${input.verdict} verdict from this account._` };
      response = await send(attempt);
    }
    if (response.status === 422 && comments.length > 0) response = await send({ ...attempt, comments: [] });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null) as { id?: number; html_url?: string } | null;
    return {
      ...(data?.id !== undefined ? { id: String(data.id) } : {}),
      ...(typeof data?.html_url === "string" ? { url: data.html_url } : {}),
    };
  } catch {
    return null;
  }
}

export async function postGitLabMergeRequestReview(input: {
  baseUrl: string;
  projectPath: string;
  mrNumber: number;
  token: string;
  verdict: ReviewVerdict;
  body: string;
  request?: typeof fetch;
}): Promise<{ id?: string; url?: string } | null> {
  const base = input.baseUrl.replace(/\/+$/, "");
  const project = encodeURIComponent(input.projectPath);
  const request = input.request ?? fetch;
  const headers = {
    "PRIVATE-TOKEN": input.token,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  try {
    const response = await request(`${base}/api/v4/projects/${project}/merge_requests/${input.mrNumber}/notes`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: input.body }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null) as { id?: number } | null;
    if (input.verdict === "approve") {
      await request(`${base}/api/v4/projects/${project}/merge_requests/${input.mrNumber}/approve`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      }).catch(() => null);
    }
    return data?.id !== undefined ? { id: String(data.id) } : {};
  } catch {
    return null;
  }
}
