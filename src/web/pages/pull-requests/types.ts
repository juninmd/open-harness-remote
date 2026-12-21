export type SessionPR = {
  id: string;
  title: string;
  state: string;
  repository_url: string;
  work_branch: string;
  github_pr_number: number;
  github_pr_url: string;
};

export type PRStatus = {
  state: "open" | "closed" | "merged";
  checks: "success" | "failure" | "pending" | "none" | "unavailable";
  passed: number;
  total: number;
  title: string;
  url: string;
  headSha: string;
};
