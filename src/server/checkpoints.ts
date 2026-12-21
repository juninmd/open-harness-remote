// Per-turn checkpoints for the Kubernetes workspace: every turn records a commit
// of the whole worktree through a scratch index, so the real index, branch and
// history stay untouched. Rewinding restores the files without moving HEAD.
export type Checkpoint = { checkpoint: string; baseHead: string };
export class CheckpointConflict extends Error {}

const COMMIT_ID = /^[0-9a-f]{40,64}$/;
export const isCommitId = (value: unknown): value is string =>
  typeof value === "string" && COMMIT_ID.test(value);

export const isBaseHead = (value: unknown): value is string =>
  typeof value === "string" && (value === "" || COMMIT_ID.test(value));

export function parseCheckpointOutput(output: string): Checkpoint {
  const checkpoint = /^CHECKPOINT ([0-9a-f]{40,64})$/m.exec(output)?.[1];
  const headLine = /^HEAD(?: ([0-9a-f]{40,64}))?$/m.exec(output);
  if (!checkpoint || !headLine) throw new Error("The workspace did not return a valid checkpoint.");
  return { checkpoint, baseHead: headLine[1] ?? "" };
}

/** Shared git options and identity: checkpoints are plumbing commits, never signed or hooked. */
const GIT_PRELUDE = [
  "set -eu",
  "root=\"$1\"",
  "cd \"$root\"",
  "export GIT_TERMINAL_PROMPT=0",
  "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=\"$root\"",
  "export GIT_AUTHOR_NAME=harness-remote GIT_AUTHOR_EMAIL=checkpoint@harness-remote.local",
  "export GIT_COMMITTER_NAME=harness-remote GIT_COMMITTER_EMAIL=checkpoint@harness-remote.local",
].join("\n");

const SHELL_VALIDATE = (name: string) => [
  `case "$${name}" in ""|*[!0-9a-f]*) echo "Invalid checkpoint" >&2; exit 2;; esac`,
  `[ "\${#${name}}" -ge 40 ] && [ "\${#${name}}" -le 64 ] || { echo "Invalid checkpoint" >&2; exit 2; }`,
].join("\n");

export function captureCheckpointScript() {
  return [
    GIT_PRELUDE,
    "git rev-parse --is-inside-work-tree >/dev/null",
    "index=$(mktemp); trap 'rm -f \"$index\"' EXIT",
    "if head=$(git rev-parse --verify -q HEAD); then",
    "  GIT_INDEX_FILE=\"$index\" git read-tree \"$head\"",
    "else",
    "  head=\"\"",
    "  GIT_INDEX_FILE=\"$index\" git read-tree --empty",
    "fi",
    "GIT_INDEX_FILE=\"$index\" git add -A .",
    "tree=$(GIT_INDEX_FILE=\"$index\" git write-tree)",
    "if [ -n \"$head\" ]; then",
    "  sha=$(git -c commit.gpgsign=false commit-tree \"$tree\" -p \"$head\" -m \"harness-remote turn checkpoint\")",
    "else",
    "  sha=$(git -c commit.gpgsign=false commit-tree \"$tree\" -m \"harness-remote turn checkpoint\")",
    "fi",
    "git update-ref \"refs/harness-remote/checkpoints/$sha\" \"$sha\"",
    "printf 'CHECKPOINT %s\\nHEAD %s\\n' \"$sha\" \"$head\"",
  ].join("\n");
}

export function restoreCheckpointScript() {
  return [
    GIT_PRELUDE,
    "sha=\"$2\"; base=\"$3\"",
    SHELL_VALIDATE("sha"),
    "if [ -n \"$base\" ]; then",
    "  case \"$base\" in *[!0-9a-f]*) echo \"Invalid checkpoint\" >&2; exit 2;; esac",
    "  [ \"${#base}\" -ge 40 ] && [ \"${#base}\" -le 64 ] || { echo \"Invalid checkpoint\" >&2; exit 2; }",
    "fi",
    "head=$(git rev-parse --verify -q HEAD || true)",
    "if [ \"$head\" != \"$base\" ]; then printf 'CONFLICT\\n'; exit 0; fi",
    "index=$(mktemp); trap 'rm -f \"$index\"' EXIT",
    "if [ -n \"$head\" ]; then GIT_INDEX_FILE=\"$index\" git read-tree \"$head\"; else GIT_INDEX_FILE=\"$index\" git read-tree --empty; fi",
    "GIT_INDEX_FILE=\"$index\" git add -A .",
    "current=$(GIT_INDEX_FILE=\"$index\" git write-tree)",
    "git -c core.quotePath=false diff --name-only -z --diff-filter=A \"$sha\" \"$current\" | xargs -0 -r rm -f --",
    "GIT_INDEX_FILE=\"$index\" git read-tree \"$sha\"",
    "GIT_INDEX_FILE=\"$index\" git checkout-index -a -f",
    "if [ -n \"$head\" ]; then git reset -q; else rm -f .git/index; fi",
    "printf 'OK\\n'",
  ].join("\n");
}

export function turnDiffScript() {
  return [
    "set -eu",
    "root=\"$1\"; from=\"$2\"; to=\"$3\"",
    "cd \"$root\"",
    "export GIT_TERMINAL_PROMPT=0",
    "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=\"$root\"",
    SHELL_VALIDATE("from"),
    "if [ -n \"$to\" ]; then",
    "  case \"$to\" in *[!0-9a-f]*) echo \"Invalid checkpoint\" >&2; exit 2;; esac",
    "  [ \"${#to}\" -ge 40 ] && [ \"${#to}\" -le 64 ] || { echo \"Invalid checkpoint\" >&2; exit 2; }",
    "else",
    "  index=$(mktemp); trap 'rm -f \"$index\"' EXIT",
    "  if head=$(git rev-parse --verify -q HEAD); then GIT_INDEX_FILE=\"$index\" git read-tree \"$head\"; else GIT_INDEX_FILE=\"$index\" git read-tree --empty; fi",
    "  GIT_INDEX_FILE=\"$index\" git add -A .",
    "  to=$(GIT_INDEX_FILE=\"$index\" git write-tree)",
    "fi",
    "printf '%s\\n' '---BRANCH---'; git branch --show-current || true",
    "printf '%s\\n' '---STATUS---'; git -c core.quotePath=false diff --name-status \"$from\" \"$to\" -- . || true",
    "printf '%s\\n' '---STAT---'; git -c core.quotePath=false diff --stat \"$from\" \"$to\" -- . | head -c 20000 || true",
    "printf '%s\\n' '---DIFF---'; git -c core.quotePath=false diff --no-renames \"$from\" \"$to\" -- . | head -c 200000 || true",
    "printf '%s\\n' '---UNTRACKED---'",
  ].join("\n");
}
