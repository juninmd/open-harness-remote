/**
 * GitHub skill repositories. OpenCode reads `skills` entries as local folders or HTTP catalogs, so a repository
 * URL would be fetched as an HTML page. The manager instead clones it (public, shallow, no credentials) into the
 * pod and hands OpenCode the local folder.
 */
export const SKILLS_DIR = "/session/home/.config/opencode/harness-skills";
const MAX_REPOSITORIES = 10;
const REPOSITORY = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/;

export type SkillRepository = { dir: string; url: string };

export function parseGithubSkillRepository(entry: string): SkillRepository | undefined {
  const match = REPOSITORY.exec(entry.trim());
  if (!match) return undefined;
  const [, owner, repo] = match as unknown as [string, string, string];
  if ([owner, repo].some(part => /^\.+$/.test(part)) || repo.toLowerCase() === ".git") return undefined;
  return { dir: `${owner}__${repo}`, url: `https://github.com/${owner}/${repo}.git` };
}

/** Separates repository URLs (cloned by the pod) from entries OpenCode understands as they are. */
export function splitSkillSources(skills: unknown): { entries: unknown[]; repositories: SkillRepository[] } {
  const entries: unknown[] = [];
  const repositories = new Map<string, SkillRepository>();
  for (const item of Array.isArray(skills) ? skills : []) {
    const repository = typeof item === "string" ? parseGithubSkillRepository(item) : undefined;
    if (!repository) { entries.push(item); continue; }
    const key = repository.dir.toLowerCase();
    if (!repositories.has(key) && repositories.size < MAX_REPOSITORIES) repositories.set(key, repository);
  }
  return { entries, repositories: [...repositories.values()] };
}

/** `dir url` per line; read by SKILL_CLONE_SCRIPT inside the init container. */
export const skillRepositoriesEnv = (repositories: SkillRepository[]) => repositories.map(({ dir, url }) => `${dir} ${url}`).join("\n");

/** Runs in /bin/sh with HARNESS_SKILL_REPOS set. Never fails the pod: an unreachable repository only skips its skills, and the whole step stops starting new clones after 120 s so a black-holed egress cannot eat the session start timeout. */
export const SKILL_CLONE_SCRIPT = `d="\${HARNESS_SKILLS_DIR:-${SKILLS_DIR}}"; mkdir -p "$d" "$d/.tmp"
export HOME=\${HOME:-/session/home} GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/true
start=$(date +%s)
list="$d/.tmp/.list"
printf '%s\\n' "\${HARNESS_SKILL_REPOS:-}" > "$list"
pids=""
while read -r name url; do
  [ -n "$name" ] && [ -n "$url" ] || continue
  [ -d "$d/$name" ] && continue
  if [ $(( $(date +%s) - start )) -ge 120 ]; then echo "skills: $name skipped (time budget spent)" >&2; continue; fi
  (
    tmp="$d/.tmp/$name"; rm -rf "$tmp"
    if timeout 45 git clone --quiet --depth 1 --single-branch -- "$url" "$tmp"; then
      rm -rf "$tmp/.git"; mv "$tmp" "$d/$name"; echo "skills: $name ready"
    else rm -rf "$tmp"; echo "skills: $name unavailable" >&2; fi
  ) &
  pids="$pids $!"
done < "$list"
for pid in $pids; do wait "$pid" || true; done
rm -rf "$d/.tmp"
exit 0`;
