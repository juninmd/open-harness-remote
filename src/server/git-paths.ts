/** Shared validation of GitHub/GitLab repository URLs used by provider and issue APIs. */

export function gitlabProjectPath(baseUrl: string, repositoryUrl: string): string | undefined {
  let base: URL;
  let repository: URL;
  try {
    base = new URL(baseUrl);
    repository = new URL(repositoryUrl);
  } catch {
    return undefined;
  }
  const root = base.pathname.replace(/\/+$/, "");
  if (
    repository.protocol !== "https:" ||
    repository.origin !== base.origin ||
    !repository.pathname.startsWith(`${root}/`)
  ) {
    return undefined;
  }
  let path: string;
  try {
    path = decodeURIComponent(repository.pathname.slice(root.length + 1).replace(/\.git$/i, ""));
  } catch {
    return undefined;
  }
  const parts = path.split("/");
  return parts.length >= 2 &&
    parts.length <= 20 &&
    parts.every((part) => /^[A-Za-z0-9_.-]{1,255}$/.test(part) && part !== "." && part !== "..")
    ? path
    : undefined;
}

export function githubRepositoryPath(repositoryUrl: string): string | undefined {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git$/.exec(repositoryUrl);
  return match ? `${match[1]}/${match[2]}` : undefined;
}
