/**
 * Board lanes <-> issue labels.
 *
 * A lane is a label on the issue (`status:review` on GitHub, the scoped `status::review`
 * on GitLab), so moving a card and relabelling the issue are the same action.
 */

export type GitProvider = "github" | "gitlab";

/** Lanes that exist as labels, in the order work flows through them. */
export const LANE_STATUSES = ["backlog", "in_progress", "blocked", "review", "done"] as const;
export type LaneStatus = (typeof LANE_STATUSES)[number];
export type LaneLabelMap = Record<LaneStatus, string>;

const LANE_SLUG: Record<LaneStatus, string> = {
  backlog: "todo",
  in_progress: "in-progress",
  blocked: "blocked",
  review: "review",
  done: "done",
};

/** Hex colours (no leading #) used when the manager creates the labels. */
export const LANE_LABEL_COLORS: Record<LaneStatus, string> = {
  backlog: "6b7280",
  in_progress: "3b82f6",
  blocked: "ef4444",
  review: "a855f7",
  done: "22c55e",
};

export const MAX_LANE_LABEL_LENGTH = 50;

export const isLaneStatus = (value: unknown): value is LaneStatus =>
  typeof value === "string" && (LANE_STATUSES as readonly string[]).includes(value);

/** GitLab scoped labels (`scope::value`) are mutually exclusive, which is what a lane is. */
export function defaultLaneLabels(provider: GitProvider): LaneLabelMap {
  const prefix = provider === "gitlab" ? "status::" : "status:";
  return Object.fromEntries(
    LANE_STATUSES.map((lane) => [lane, `${prefix}${LANE_SLUG[lane]}`]),
  ) as LaneLabelMap;
}

export function resolveLaneLabels(
  provider: GitProvider,
  overrides: Partial<LaneLabelMap> = {},
): LaneLabelMap {
  const labels = defaultLaneLabels(provider);
  for (const lane of LANE_STATUSES) {
    const custom = overrides[lane]?.trim();
    if (custom) labels[lane] = custom;
  }
  return labels;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function laneOfStatus(status: string): LaneStatus | null {
  switch (status) {
    case "backlog":
    case "in_progress":
    case "blocked":
    case "review":
    case "done":
      return status;
    case "failed":
      // A failed run needs a person, exactly like a blocked card.
      return "blocked";
    default:
      return null;
  }
}

export function statusOfLane(lane: LaneStatus): LaneStatus {
  return lane;
}

/**
 * The lane an issue is in, or null when it carries none. GitHub does not keep labels
 * exclusive, so when several are present the furthest along wins.
 */
export function laneFromLabels(labels: string[], map: LaneLabelMap): LaneStatus | null {
  for (const lane of [...LANE_STATUSES].reverse()) {
    if (labels.some((label) => same(label, map[lane]))) return lane;
  }
  return null;
}

/** Like laneFromLabels, but a closed issue without a lane label counts as done. */
export function laneFromIssue(
  issue: { labels: string[]; state: "open" | "closed" },
  map: LaneLabelMap,
): LaneStatus | null {
  return laneFromLabels(issue.labels, map) ?? (issue.state === "closed" ? "done" : null);
}

export interface LabelChange {
  add: string[];
  remove: string[];
}

/** What to change on an issue carrying `labels` so that it sits in `lane` and nowhere else. */
export function labelChange(labels: string[], map: LaneLabelMap, lane: LaneStatus): LabelChange {
  const target = map[lane];
  const add = labels.some((label) => same(label, target)) ? [] : [target];
  const remove = labels.filter((label) =>
    LANE_STATUSES.some((other) => other !== lane && same(label, map[other])),
  );
  return { add, remove };
}

/** An error message when the labels cannot work as lanes on `provider`, otherwise null. */
export function validateLaneLabels(
  labels: Partial<LaneLabelMap>,
  provider: GitProvider,
): string | null {
  for (const lane of LANE_STATUSES) {
    const label = labels[lane]?.trim();
    if (!label) continue;
    if (label.length > MAX_LANE_LABEL_LENGTH) {
      return `O label de ${lane} excede ${MAX_LANE_LABEL_LENGTH} caracteres.`;
    }
    if (label.includes(",")) return `O label de ${lane} não pode conter vírgula.`;
    if (/[\r\n\0]/.test(label)) return `O label de ${lane} contém caracteres inválidos.`;
  }
  const resolved = resolveLaneLabels(provider, labels);
  const seen = new Map<string, LaneStatus>();
  for (const lane of LANE_STATUSES) {
    const key = resolved[lane].toLowerCase();
    const clash = seen.get(key);
    if (clash) return `As colunas ${clash} e ${lane} não podem usar o mesmo label.`;
    seen.set(key, lane);
  }
  return null;
}

/** Issue number inside a GitHub (`/issues/12`) or GitLab (`/-/issues/12`) URL. */
export function issueNumberFromUrl(url: string | null | undefined): number | null {
  const match = url?.match(/\/issues\/(\d+)(?:[/?#]|$)/);
  return match ? Number(match[1]) : null;
}

export type SessionLaneFields = {
  state: string;
  board_lane?: string | null;
  issue_lane?: string | null;
  last_error?: string | null;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
};

/**
 * Column a session sits in on the board, derived from its real lifecycle and PR.
 * A stored board lane remembers a manual move (or a pull from issue labels); it is
 * ignored while the executor is active so a running card always shows under execution.
 */
export function laneOfSession(
  session: SessionLaneFields,
  prState?: "open" | "closed" | "merged" | null,
): LaneStatus | null {
  if (session.state === "archived") return null;
  if (session.state === "starting" || session.state === "running" || session.state === "stopping") {
    return "in_progress";
  }
  if (isLaneStatus(session.board_lane)) return session.board_lane;
  if (prState === "merged") return "done";
  if (prState === "closed") return "blocked";
  if (session.github_pr_number || session.github_pr_url || prState === "open") return "review";
  if (session.last_error) return "blocked";
  return "backlog";
}
