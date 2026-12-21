import { githubRepositoryPath, gitlabProjectPath } from "./git-paths";
import { defaultGitlabBaseUrl } from "./mcp-policy";

export type IssueSource = "github" | "gitlab";

export interface IssueCredentials {
  githubToken?: string;
  gitlabToken?: string;
  gitlabBaseUrl?: string;
}

export interface RepositoryIssue {
  id: string;
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  labels: string[];
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListIssuesOptions {
  state?: "open" | "closed" | "all";
  limit?: number;
  recentlyUpdated?: boolean;
}

export interface LabelSpec {
  name: string;
  color: string;
  description?: string;
}

export class IssueProviderError extends Error {}

const MAX_ISSUE_NUMBER = 9_999_999_999;

function validIssueNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_ISSUE_NUMBER;
}

function labelName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= 100 && !/[\r\n\0]/.test(name) ? name : null;
}

function checkChange(change: { add: string[]; remove: string[] }) {
  const add = [...new Set(change.add.map(labelName).filter((name): name is string => Boolean(name)))];
  const remove = [...new Set(change.remove.map(labelName).filter((name): name is string => Boolean(name)))];
  return { add, remove };
}

/** True when an issue URL points at an issue inside this session's repository. */
export function issueLinkForRepository(
  repositoryUrl: string,
  issueUrl: string,
  credentials: IssueCredentials = {},
): boolean {
  let repository: URL;
  let issue: URL;
  try {
    repository = new URL(repositoryUrl);
    issue = new URL(issueUrl);
  } catch {
    return false;
  }
  if (issue.protocol !== "https:" || issue.origin !== repository.origin || issue.username || issue.password) return false;
  const number = /\/issues\/(\d+)$/.exec(issue.pathname)?.[1];
  if (!number) return false;
  if (githubRepositoryPath(repositoryUrl)) {
    const repo = githubRepositoryPath(repositoryUrl)!;
    return issue.pathname === `/${repo}/issues/${number}`;
  }
  const base = credentials.gitlabBaseUrl ?? defaultGitlabBaseUrl;
  const project = gitlabProjectPath(base, repositoryUrl);
  if (!project) return false;
  return issue.pathname === `${new URL(base).pathname.replace(/\/+$/, "")}/${project}/-/issues/${number}`;
}

export class IssueClient {
  constructor(private readonly request: typeof fetch = fetch) {}

  private async call(url: string, init: RequestInit, provider: IssueSource, action: string, allow: number[] = []) {
    let response: Response;
    try {
      response = await this.request(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new IssueProviderError(`Não foi possível conectar ao ${provider === "github" ? "GitHub" : "GitLab"} para ${action}.`);
    }
    if (response.ok || allow.includes(response.status)) return response;
    if (response.status === 401 || response.status === 403) {
      throw new IssueProviderError(`${provider === "github" ? "GitHub" : "GitLab"} rejeitou o token ou a permissão para ${action}.`);
    }
    if (response.status === 404) {
      throw new IssueProviderError(`${provider === "github" ? "GitHub" : "GitLab"} não encontrou o repositório ou a issue para ${action}.`);
    }
    throw new IssueProviderError(`${provider === "github" ? "GitHub" : "GitLab"} respondeu HTTP ${response.status} ao ${action}.`);
  }

  private github(repositoryUrl: string, creds: IssueCredentials) {
    const repository = githubRepositoryPath(repositoryUrl);
    if (!repository) throw new IssueProviderError("A URL do repositório GitHub é inválida.");
    if (!creds.githubToken) throw new IssueProviderError("Configure um token GitHub para sincronizar issues.");
    return {
      token: creds.githubToken,
      repository,
      root: `https://api.github.com/repos/${repository}`,
      headers: {
        Authorization: `Bearer ${creds.githubToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Harness-Remote",
      },
    };
  }

  private gitlab(repositoryUrl: string, creds: IssueCredentials) {
    const base = creds.gitlabBaseUrl ?? defaultGitlabBaseUrl;
    const project = gitlabProjectPath(base, repositoryUrl);
    if (!project) throw new IssueProviderError("A URL do projeto GitLab é inválida.");
    if (!creds.gitlabToken) throw new IssueProviderError("Configure um token GitLab para sincronizar issues.");
    return {
      token: creds.gitlabToken,
      base,
      project,
      root: `${base}/api/v4/projects/${encodeURIComponent(project)}`,
      headers: {
        "PRIVATE-TOKEN": creds.gitlabToken,
        Accept: "application/json",
      },
    };
  }

  source(repositoryUrl: string, creds: IssueCredentials = {}): IssueSource | null {
    if (githubRepositoryPath(repositoryUrl)) return "github";
    if (gitlabProjectPath(creds.gitlabBaseUrl ?? defaultGitlabBaseUrl, repositoryUrl)) return "gitlab";
    return null;
  }

  private async listGithub(repositoryUrl: string, creds: IssueCredentials, options: ListIssuesOptions): Promise<RepositoryIssue[]> {
    const gh = this.github(repositoryUrl, creds);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const params = new URLSearchParams({ per_page: String(limit) });
    params.set("state", options.state ?? "open");
    if (options.recentlyUpdated) {
      params.set("sort", "updated");
      params.set("direction", "desc");
    }
    const response = await this.call(`${gh.root}/issues?${params}`, { headers: gh.headers }, "github", "consultar issues");
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload)) throw new IssueProviderError("O GitHub retornou uma lista de issues inválida.");
    return payload.flatMap((entry): RepositoryIssue[] => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      if ("pull_request" in row && row.pull_request) return [];
      if (!validIssueNumber(row.number) || typeof row.title !== "string" || (row.state !== "open" && row.state !== "closed")) return [];
      const labels = Array.isArray(row.labels)
        ? row.labels
            .map((label) => (label && typeof label === "object" ? labelName((label as Record<string, unknown>).name) : labelName(label)))
            .filter((name): name is string => Boolean(name))
        : [];
      const url = typeof row.html_url === "string" && /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(row.html_url)
        ? row.html_url
        : `https://github.com/${gh.repository}/issues/${row.number}`;
      return [{
        id: String(row.number),
        number: row.number,
        title: row.title,
        body: typeof row.body === "string" ? row.body : null,
        state: row.state,
        labels,
        url,
        createdAt: typeof row.created_at === "string" ? row.created_at : "",
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
      }];
    });
  }

  private async listGitlab(repositoryUrl: string, creds: IssueCredentials, options: ListIssuesOptions): Promise<RepositoryIssue[]> {
    const gl = this.gitlab(repositoryUrl, creds);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const params = new URLSearchParams({ per_page: String(limit) });
    if (options.recentlyUpdated) {
      params.set("order_by", "updated_at");
      params.set("sort", "desc");
    }
    if (options.state && options.state !== "all") params.set("state", options.state === "open" ? "opened" : "closed");
    const response = await this.call(`${gl.root}/issues?${params}`, { headers: gl.headers }, "gitlab", "consultar issues");
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload)) throw new IssueProviderError("O GitLab retornou uma lista de issues inválida.");
    return payload.flatMap((entry): RepositoryIssue[] => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      if (!validIssueNumber(row.iid) || typeof row.title !== "string" || (row.state !== "opened" && row.state !== "closed")) return [];
      const labels = Array.isArray(row.labels)
        ? row.labels.map(labelName).filter((name): name is string => Boolean(name))
        : [];
      const url = typeof row.web_url === "string" && /^https?:\/\//.test(row.web_url)
        ? row.web_url
        : `${gl.base}/${gl.project}/-/issues/${row.iid}`;
      return [{
        id: String(row.iid),
        number: row.iid,
        title: row.title,
        body: typeof row.description === "string" ? row.description : null,
        state: row.state === "closed" ? "closed" : "open",
        labels,
        url,
        createdAt: typeof row.created_at === "string" ? row.created_at : "",
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
      }];
    });
  }

  async listIssues(
    credentials: IssueCredentials,
    repositoryUrl: string,
    options: ListIssuesOptions = {},
  ): Promise<RepositoryIssue[]> {
    const source = this.source(repositoryUrl, credentials);
    if (source === "github") return this.listGithub(repositoryUrl, credentials, options);
    if (source === "gitlab") return this.listGitlab(repositoryUrl, credentials, options);
    throw new IssueProviderError("Este repositório não é GitHub ou GitLab.");
  }

  async updateIssueLabels(
    credentials: IssueCredentials,
    repositoryUrl: string,
    issueNumber: number,
    change: { add: string[]; remove: string[] },
  ): Promise<void> {
    if (!validIssueNumber(issueNumber)) throw new IssueProviderError("O número da issue é inválido.");
    const labels = checkChange(change);
    if (labels.add.length === 0 && labels.remove.length === 0) return;
    const source = this.source(repositoryUrl, credentials);
    if (source === "github") {
      const gh = this.github(repositoryUrl, credentials);
      const base = `${gh.root}/issues/${issueNumber}/labels`;
      if (labels.add.length > 0) {
        await this.call(base, {
          method: "POST",
          headers: { ...gh.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ labels: labels.add }),
        }, "github", "atualizar labels da issue");
      }
      for (const name of labels.remove) {
        await this.call(`${base}/${encodeURIComponent(name)}`, {
          method: "DELETE",
          headers: gh.headers,
        }, "github", "remover label da issue", [404]);
      }
      return;
    }
    if (source === "gitlab") {
      const gl = this.gitlab(repositoryUrl, credentials);
      await this.call(`${gl.root}/issues/${issueNumber}`, {
        method: "PUT",
        headers: { ...gl.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          add_labels: labels.add.join(","),
          remove_labels: labels.remove.join(","),
        }),
      }, "gitlab", "atualizar labels da issue");
      return;
    }
    throw new IssueProviderError("Este repositório não é GitHub ou GitLab.");
  }

  async ensureLabels(credentials: IssueCredentials, repositoryUrl: string, labels: LabelSpec[]): Promise<void> {
    const source = this.source(repositoryUrl, credentials);
    if (source === "github") {
      const gh = this.github(repositoryUrl, credentials);
      for (const label of labels) {
        await this.call(`${gh.root}/labels`, {
          method: "POST",
          headers: { ...gh.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: label.name,
            color: label.color.replace(/^#/, ""),
            ...(label.description ? { description: label.description } : {}),
          }),
        }, "github", "criar label", [422]);
      }
      return;
    }
    if (source === "gitlab") {
      const gl = this.gitlab(repositoryUrl, credentials);
      for (const label of labels) {
        await this.call(`${gl.root}/labels`, {
          method: "POST",
          headers: { ...gl.headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: label.name,
            color: `#${label.color.replace(/^#/, "")}`,
            ...(label.description ? { description: label.description } : {}),
          }),
        }, "gitlab", "criar label", [409]);
      }
      return;
    }
    throw new IssueProviderError("Este repositório não é GitHub ou GitLab.");
  }
}
