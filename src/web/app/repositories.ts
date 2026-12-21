import { plural } from "./format";
import type { Session } from "../../server/sessions";
import { api } from "./api";

export type Repository = { fullName: string; defaultBranch: string; private: boolean };
export type RepositoryChoice = { value: string; provider: "github" | "gitlab"; repo: Repository };
type RepositoryList = { repositories: Repository[] };
type ProviderView = { github: { configured: boolean; app?: { available: boolean; connected: boolean } }; gitlab: { configured: boolean } };
export type RepositoryGroups = { choices: RepositoryChoice[]; status: string; connectGithub: boolean };

export const DEFAULT_REPOSITORY_STATUS = "Configure o GitHub ou GitLab em Providers para listar seus repositórios.";
const EMPTY: RepositoryList = { repositories: [] };

export async function loadRepositories(): Promise<RepositoryGroups> {
  const view = await api<ProviderView>("/api/settings/providers").catch(() => undefined);
  const [github, gitlab] = await Promise.allSettled([
    view && !view.github.configured ? Promise.resolve(EMPTY) : api<RepositoryList>("/api/github/repositories"),
    view && !view.gitlab.configured ? Promise.resolve(EMPTY) : api<RepositoryList>("/api/gitlab/repositories"),
  ]);
  const pick = (result: PromiseSettledResult<RepositoryList>, provider: "github" | "gitlab"): RepositoryChoice[] =>
    result.status === "fulfilled" ? result.value.repositories.map(repo => ({ value: `${provider}:${repo.fullName}`, provider, repo })) : [];
  const choices = [...pick(github, "github"), ...pick(gitlab, "gitlab")];
  const errors = [github, gitlab].flatMap(result => result.status === "rejected" && result.reason instanceof Error ? [result.reason.message] : []);
  return {
    choices,
    status: choices.length ? `${plural(choices.length, "repositório disponível", "repositórios disponíveis")}.` : errors.join(" ") || DEFAULT_REPOSITORY_STATUS,
    connectGithub: Boolean(view?.github.app?.available && !view.github.configured),
  };
}

/** Last-used repository first, then the API order (most recently pushed). */
export function orderChoices(choices: RepositoryChoice[], lastUsed: string): RepositoryChoice[] {
  return [...choices].sort((a, b) => Number(b.value === lastUsed) - Number(a.value === lastUsed));
}

export function filterChoices(choices: RepositoryChoice[], query: string): RepositoryChoice[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length ? choices.filter(item => terms.every(term => item.repo.fullName.toLowerCase().includes(term))) : choices;
}

const matches = (session: Session, choice: RepositoryChoice) => {
  const url = session.repository_url ?? "";
  const github = url.startsWith("https://github.com/");
  // Compare the whole path so "grp/web" never matches "other/grp/web".
  const path = url.replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "");
  return path.toLowerCase() === choice.repo.fullName.toLowerCase() && (choice.provider === "github" ? github : !github);
};

/** The workspace to reuse for a repository: live or stopped, no PR yet, most recent activity first. */
export function findReusable(sessions: Session[], choice: RepositoryChoice): Session | undefined {
  return sessions
    .filter(session => ["starting", "running", "stopped"].includes(session.state) && !session.github_pr_url && matches(session, choice))
    .sort((a, b) => Date.parse(b.last_activity_at ?? "") - Date.parse(a.last_activity_at ?? ""))[0];
}
