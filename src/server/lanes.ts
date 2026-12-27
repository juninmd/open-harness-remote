import {
  defaultLaneLabels,
  issueNumberFromUrl,
  isLaneStatus,
  LANE_LABEL_COLORS,
  LANE_STATUSES,
  labelChange,
  laneFromIssue,
  laneOfSession,
  resolveLaneLabels,
  validateLaneLabels,
  type LaneLabelMap,
  type LaneStatus,
} from "../shared/lanes";
import type { LaneStore, StoredLaneSettings } from "./lane-store";
import type { LabelSpec, ListIssuesOptions, RepositoryIssue } from "./issues";
import type { Session } from "./sessions";

export type LaneSyncRepoStatus = {
  repository: string;
  name: string;
  ok: boolean;
  error?: string;
  /** Sessions linked to an issue of this repository. */
  linked: number;
  /** Cards moved because their issue was relabelled. */
  pulled: number;
  /** Issues relabelled because their card moved. */
  pushed: number;
  /** Sessions created from issues that carry a lane label. */
  imported: number;
};

export type LaneSyncStatus = {
  running: boolean;
  lastSyncAt: string | null;
  repos: LaneSyncRepoStatus[];
};

export type LaneSettings = {
  /** Off until the operator turns it on: syncing writes labels to real issues. */
  enabled: boolean;
  /** Labels the operator customised; everything else follows the provider default. */
  overrides: Partial<LaneLabelMap>;
  defaults: Record<"github" | "gitlab", LaneLabelMap>;
  status: LaneSyncStatus;
};

export type UpdateLaneSettingsRequest = {
  enabled?: boolean;
  labels?: Partial<LaneLabelMap>;
};

export class LaneConfigError extends Error {}

const MAX_SETTING_BODY_KEYS = 2;

/** Validates the PUT body for `/api/lanes` before any provider branch is touched. */
export function validateLaneSettingsUpdate(input: unknown): UpdateLaneSettingsRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new LaneConfigError("Configuração de labels inválida.");
  }
  const record = input as Record<string, unknown>;
  if (Object.keys(record).length > MAX_SETTING_BODY_KEYS || Object.keys(record).some((key) => key !== "enabled" && key !== "labels")) {
    throw new LaneConfigError("A configuração do quadro aceita apenas enabled e labels.");
  }
  const update: UpdateLaneSettingsRequest = {};
  if ("enabled" in record) {
    if (typeof record.enabled !== "boolean") throw new LaneConfigError("enabled precisa ser booleano.");
    update.enabled = record.enabled;
  }
  if ("labels" in record) {
    if (!record.labels || typeof record.labels !== "object" || Array.isArray(record.labels)) {
      throw new LaneConfigError("labels precisa ser um objeto por coluna.");
    }
    const raw = record.labels as Record<string, unknown>;
    if (Object.keys(raw).some((lane) => !LANE_STATUSES.includes(lane as LaneStatus))) {
      throw new LaneConfigError("labels contém uma coluna desconhecida.");
    }
    const labels: Partial<LaneLabelMap> = {};
    for (const lane of LANE_STATUSES) {
      const value = raw[lane];
      if (value === undefined || value === null) continue;
      if (typeof value !== "string") throw new LaneConfigError(`O label de ${lane} precisa ser texto.`);
      labels[lane] = value;
    }
    update.labels = labels;
  }
  return update;
}

export type LaneAction =
  | { kind: "none" }
  | { kind: "settle"; lane: LaneStatus }
  | { kind: "push"; lane: LaneStatus }
  | { kind: "pull"; lane: LaneStatus };

export interface LaneFacts {
  local: LaneStatus | null;
  synced: LaneStatus | null;
  remote: LaneStatus | null;
  busy: boolean;
  preferLocal: boolean;
}

/** The whole conflict policy, kept pure so it can be tested to the letter. */
export function decideLaneSync(facts: LaneFacts): LaneAction {
  const { local, synced, remote, busy, preferLocal } = facts;
  if (!local) return { kind: "none" };

  if (!synced) {
    if (!remote) return { kind: "push", lane: local };
    if (remote === local) return { kind: "settle", lane: local };
    return busy ? { kind: "push", lane: local } : { kind: "pull", lane: remote };
  }

  // Someone stripped the labels: put the card's lane back.
  if (!remote) return { kind: "push", lane: local };

  if (remote === local) return remote === synced ? { kind: "none" } : { kind: "settle", lane: local };
  const localChanged = local !== synced;
  const remoteChanged = remote !== synced;
  if (remoteChanged && localChanged) {
    return busy || preferLocal ? { kind: "push", lane: local } : { kind: "pull", lane: remote };
  }
  if (remoteChanged) return busy ? { kind: "none" } : { kind: "pull", lane: remote };
  return { kind: "push", lane: local };
}

export type LaneSession = Pick<Session,
  | "id" | "title" | "state" | "repository_url" | "default_branch" | "issue_url"
  | "issue_lane" | "board_lane" | "last_error" | "github_pr_number" | "github_pr_url">;

export interface LaneSessionStore {
  list(owner: string): Promise<{ sessions: LaneSession[] }>;
  setIssueLane(id: string, owner: string, lane: string | null): Promise<void>;
  /** With `onlyIfStopped`, a session that is no longer stopped comes back unchanged. */
  setBoardLane(id: string, owner: string, lane: string | null, onlyIfStopped?: boolean): Promise<LaneSession>;
  importIssue(owner: string, input: {
    repositoryUrl: string;
    defaultBranch: string;
    issueUrl: string;
    title: string;
    lane: LaneStatus;
  }): Promise<{ session: LaneSession; created: boolean }>;
}

export interface LaneIssueProvider {
  repositoryIssueSource(owner: string, repositoryUrl: string): Promise<"github" | "gitlab" | null>;
  listRepositoryIssues(owner: string, repositoryUrl: string, options?: ListIssuesOptions): Promise<RepositoryIssue[]>;
  updateRepositoryIssueLabels(
    owner: string,
    repositoryUrl: string,
    number: number,
    change: { add: string[]; remove: string[] },
  ): Promise<void>;
  ensureRepositoryLabels(owner: string, repositoryUrl: string, labels: LabelSpec[]): Promise<void>;
  /** The state of a session's PR/MR, so a merged one counts as done and a closed one as blocked, as on the board. */
  pullRequestStatus?(owner: string, repositoryUrl: string, number: number): Promise<{ state: PullRequestState }>;
}

type PullRequestState = "open" | "closed" | "merged";
/** An open or closed PR is looked at again after this long; a merged one is final. */
const PR_STATE_TTL_MS = 5 * 60_000;

export interface LaneSyncDeps {
  store: LaneStore;
  sessions: LaneSessionStore;
  issues: LaneIssueProvider;
  pollMs?: number;
  debounceMs?: number;
  errorCooldownMs?: number;
}

const DEFAULT_POLL_MS = 60_000;
const DEFAULT_DEBOUNCE_MS = 1_500;
const DEFAULT_ERROR_COOLDOWN_MS = 5 * 60_000;
const ISSUE_WINDOW = 100;
const MAX_IMPORT_PER_RUN = 20;
const MAX_IGNORED_PER_REPO = 500;

function parseOverrides(labels: Partial<LaneLabelMap> | undefined): Partial<LaneLabelMap> {
  const overrides: Partial<LaneLabelMap> = {};
  for (const lane of LANE_STATUSES) {
    const value = labels?.[lane];
    if (typeof value === "string" && value.trim()) overrides[lane] = value.trim();
  }
  return overrides;
}

function repositoryName(url: string): string {
  return url.replace(/^https:\/\/[^/]+\//, "").replace(/\.git$/, "") || url;
}

/** A session with an issue label set that is not currently executing keeps its own lane. */
function localLaneOfSession(session: LaneSession, prState?: PullRequestState | null): LaneStatus | null {
  if (session.state === "archived" || session.state === "archiving") return null;
  if (session.state === "starting" || session.state === "running" || session.state === "stopping") {
    return "in_progress";
  }
  if (isLaneStatus(session.board_lane)) return session.board_lane;
  return laneOfSession(session, prState);
}

/** Only a stopped card with a PR and no stored lane follows the PR's state; asking for any other is wasted. */
function needsPullRequestState(session: LaneSession): boolean {
  return session.state === "stopped" && !isLaneStatus(session.board_lane) && Boolean(session.github_pr_number);
}

/**
 * Keeps the board's columns and the labels of the linked GitHub/GitLab issues in step.
 *
 * Moving a card relabels its issue; relabelling the issue moves the card. The issue is the
 * source of truth when both sides changed since they last agreed, except for a working
 * session or a move just made by the operator. Nothing here starts an agent.
 */
export class LaneSyncService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly running = new Map<string, number>();
  private readonly lastSyncAt = new Map<string, string | null>();
  private readonly repoStatus = new Map<string, Map<string, LaneSyncRepoStatus>>();
  private readonly preferLocal = new Set<string>();
  private readonly cooldown = new Map<string, number>();
  private readonly ensured = new Set<string>();
  private readonly debounce = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly prStates = new Map<string, { state: PullRequestState; at: number }>();

  constructor(private readonly deps: LaneSyncDeps) {}

  // ─── Configuration ────────────────────────────────────────────────────────

  settings(owner: string, stored?: StoredLaneSettings): LaneSettings {
    const current = stored;
    return {
      enabled: current?.enabled === true,
      overrides: current ? parseOverrides(current.labels) : {},
      defaults: { github: defaultLaneLabels("github"), gitlab: defaultLaneLabels("gitlab") },
      status: this.status(owner),
    };
  }

  async getSettings(owner: string): Promise<LaneSettings> {
    const stored = await this.deps.store.read(owner);
    return this.settings(owner, stored);
  }

  async update(owner: string, patch: UpdateLaneSettingsRequest): Promise<LaneSettings> {
    const stored = await this.deps.store.read(owner);
    if (patch.labels) {
      // Overrides are stored once for every repo, so check them against each provider's defaults.
      for (const provider of ["github", "gitlab"] as const) {
        const error = validateLaneLabels(patch.labels, provider);
        if (error) throw new LaneConfigError(error);
      }
      stored.labels = parseOverrides(patch.labels);
      this.ensured.clear();
    }
    if (patch.enabled !== undefined) {
      stored.enabled = patch.enabled;
      if (!patch.enabled) {
        this.cancelPending(owner);
        this.repoStatus.delete(owner);
        this.lastSyncAt.delete(owner);
        for (const key of [...this.cooldown.keys()]) if (key.startsWith(`${owner}:`)) this.cooldown.delete(key);
      }
    }
    await this.deps.store.save(owner, stored);
    if (stored.enabled && (patch.enabled || patch.labels !== undefined)) {
      void this.syncOwner(owner).catch(() => {});
    }
    return this.settings(owner, stored);
  }

  /** Lane an issue with these labels sits in, or null when sync is off or it has none. */
  async laneForLabels(owner: string, repositoryUrl: string, labels: string[]): Promise<LaneStatus | null> {
    const stored = await this.deps.store.read(owner);
    if (!stored.enabled) return null;
    const provider = await this.deps.issues.repositoryIssueSource(owner, repositoryUrl);
    if (!provider) return null;
    const map = resolveLaneLabels(provider, stored.labels);
    const lane = laneFromIssue({ labels, state: "open" }, map);
    return lane ?? null;
  }

  status(owner: string): LaneSyncStatus {
    return {
      running: (this.running.get(owner) ?? 0) > 0,
      lastSyncAt: this.lastSyncAt.get(owner) ?? null,
      repos: [...(this.repoStatus.get(owner)?.values() ?? [])],
    };
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      try {
        for (const owner of await this.deps.store.enabledOwners()) {
          if (!this.queues.has(owner)) void this.syncOwner(owner).catch(() => {});
        }
      } catch {
        // Database unavailable: retry on the next poll.
      }
    }, this.deps.pollMs ?? DEFAULT_POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const timer of this.debounce.values()) clearTimeout(timer);
    this.debounce.clear();
    this.preferLocal.clear();
  }

  private cancelPending(owner: string): void {
    for (const [key, timer] of this.debounce) {
      if (!key.startsWith(`${owner}:`)) continue;
      clearTimeout(timer);
      this.debounce.delete(key);
    }
    for (const key of [...this.preferLocal]) {
      if (key.startsWith(`${owner}:`)) this.preferLocal.delete(key);
    }
  }

  /** A card was moved by the operator: push its lane to the issue shortly after. */
  async nudge(owner: string, session: Pick<LaneSession, "id" | "repository_url" | "issue_url">): Promise<void> {
    if (!session.issue_url || !session.repository_url) return;
    const stored = await this.deps.store.read(owner);
    if (!stored.enabled) return;
    this.preferLocal.add(`${owner}:${session.id}`);
    const key = `${owner}:${session.repository_url}`;
    const pending = this.debounce.get(key);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      this.debounce.delete(key);
      void this.syncOwner(owner).catch(() => {});
    }, this.deps.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    timer.unref?.();
    this.debounce.set(key, timer);
  }

  /** A linked session was archived: keep its issue off the lanes and don't import it again. */
  async forget(owner: string, session: { id: string; repository_url?: string | null; issue_url?: string | null }): Promise<void> {
    const number = issueNumberFromUrl(session.issue_url);
    const repository = session.repository_url;
    if (number === null || !repository) return;
    const stored = await this.deps.store.read(owner);
    if (!stored.enabled) return;
    const known = stored.ignored[repository] ?? [];
    stored.ignored = {
      ...stored.ignored,
      [repository]: [...new Set([...known, number])].slice(-MAX_IGNORED_PER_REPO),
    };
    await this.deps.store.save(owner, stored).catch(() => {});
    const provider = await this.deps.issues.repositoryIssueSource(owner, repository).catch(() => null);
    if (!provider) return;
    const map = resolveLaneLabels(provider, stored.labels);
    await this.deps.issues.updateRepositoryIssueLabels(owner, repository, number, {
      add: [],
      remove: LANE_STATUSES.map((lane) => map[lane]),
    }).catch(() => {});
  }

  // ─── Running a sync ───────────────────────────────────────────────────────

  private enqueue<T>(owner: string, job: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(owner) ?? Promise.resolve();
    const next = previous.then(async () => {
      this.running.set(owner, (this.running.get(owner) ?? 0) + 1);
      try {
        return await job();
      } finally {
        this.running.set(owner, Math.max(0, (this.running.get(owner) ?? 1) - 1));
      }
    });
    const settled = next.catch(() => {});
    this.queues.set(owner, settled);
    void settled.then(() => { if (this.queues.get(owner) === settled) this.queues.delete(owner); });
    return next;
  }

  /** The PR's state, cached (a merged PR for good), or null when it can't be read: the card then counts as in review. */
  private async pullRequestState(owner: string, repository: string, number: number): Promise<PullRequestState | null> {
    const lookup = this.deps.issues.pullRequestStatus;
    if (!lookup) return null;
    const key = `${owner}:${repository}#${number}`;
    const cached = this.prStates.get(key);
    if (cached && (cached.state === "merged" || Date.now() - cached.at < PR_STATE_TTL_MS)) return cached.state;
    try {
      const { state } = await lookup.call(this.deps.issues, owner, repository, number);
      this.prStates.set(key, { state, at: Date.now() });
      return state;
    } catch {
      return cached?.state ?? null;
    }
  }

  async syncOwner(owner: string): Promise<LaneSyncStatus> {
    await this.enqueue(owner, async () => {
      const stored = await this.deps.store.read(owner);
      const { sessions } = await this.deps.sessions.list(owner);
      const groups = new Map<string, LaneSession[]>();
      for (const session of sessions) {
        if (!session.repository_url) continue;
        const list = groups.get(session.repository_url) ?? [];
        list.push(session);
        groups.set(session.repository_url, list);
      }
      const statuses = new Map<string, LaneSyncRepoStatus>();
      for (const [repository, repoOlder] of groups) {
        const defaultBranch = repoOlder.find((session) => session.default_branch)?.default_branch ?? null;
        statuses.set(repository, await this.syncRepository(owner, repository, defaultBranch, repoOlder, stored));
      }
      this.repoStatus.set(owner, statuses);
      this.lastSyncAt.set(owner, new Date().toISOString());
    });
    return this.status(owner);
  }

  private async syncRepository(
    owner: string,
    repository: string,
    defaultBranch: string | null,
    sessions: LaneSession[],
    stored: StoredLaneSettings,
  ): Promise<LaneSyncRepoStatus> {
    const result: LaneSyncRepoStatus = {
      repository,
      name: repositoryName(repository),
      ok: true,
      linked: 0,
      pulled: 0,
      pushed: 0,
      imported: 0,
    };
    if (!stored.enabled) return result;
    const cooldownKey = `${owner}:${repository}`;
    if ((this.cooldown.get(cooldownKey) ?? 0) > Date.now()) {
      result.ok = false;
      result.error = "Pausado após erro; nova tentativa em breve.";
      return result;
    }
    try {
      const provider = await this.deps.issues.repositoryIssueSource(owner, repository);
      if (!provider) {
        result.ok = false;
        result.error = "Repositório não reconhecido como GitHub ou GitLab.";
        return result;
      }
      const map = resolveLaneLabels(provider, stored.labels);
      const issues = await this.deps.issues.listRepositoryIssues(owner, repository, {
        state: "all",
        limit: ISSUE_WINDOW,
        recentlyUpdated: true,
      });
      const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
      await this.ensureLabels(owner, repository, map);
      const linkedNumbers = new Set<number>();
      for (const session of sessions) {
        const number = issueNumberFromUrl(session.issue_url);
        if (number !== null) linkedNumbers.add(number);
      }
      for (const session of sessions) {
        const number = issueNumberFromUrl(session.issue_url);
        if (number === null || session.state === "archived" || session.state === "archiving") continue;
        result.linked++;
        const issue = byNumber.get(number);
        const prState = needsPullRequestState(session)
          ? await this.pullRequestState(owner, repository, session.github_pr_number!)
          : null;
        const local = localLaneOfSession(session, prState);
        const synced = isLaneStatus(session.issue_lane) ? session.issue_lane : null;
        // An issue outside the fetched window did not change: treat it as agreeing.
        const remote = issue ? laneFromIssue(issue, map) : synced;
        const busy = session.state === "starting" || session.state === "running" || session.state === "stopping";
        const preferLocal = this.preferLocal.has(`${owner}:${session.id}`);
        const action = decideLaneSync({ local, synced, remote, busy, preferLocal });
        try {
          if (action.kind === "settle") {
            await this.deps.sessions.setIssueLane(session.id, owner, action.lane);
          } else if (action.kind === "push") {
            await this.deps.issues.updateRepositoryIssueLabels(
              owner,
              repository,
              number,
              labelChange(issue?.labels ?? [], map, action.lane),
            );
            await this.deps.sessions.setIssueLane(session.id, owner, action.lane);
            result.pushed++;
          } else if (action.kind === "pull") {
            // The list above may be older than a resume; leave a card that started running for the next sync.
            const moved = await this.deps.sessions.setBoardLane(session.id, owner, action.lane, true);
            if (moved.state !== "stopped") continue;
            await this.deps.sessions.setIssueLane(session.id, owner, action.lane);
            result.pulled++;
          }
        } catch (failure) {
          // One bad issue must not stall the others; it is retried on the next run.
          result.ok = false;
          result.error = failure instanceof Error ? failure.message.slice(0, 300) : String(failure).slice(0, 300);
        } finally {
          this.preferLocal.delete(`${owner}:${session.id}`);
        }
      }
      result.imported = await this.importIssues(owner, repository, defaultBranch, issues, linkedNumbers, stored, map);
      this.cooldown.delete(cooldownKey);
    } catch (failure) {
      result.ok = false;
      result.error = failure instanceof Error ? failure.message.slice(0, 300) : String(failure).slice(0, 300);
      this.cooldown.set(cooldownKey, Date.now() + (this.deps.errorCooldownMs ?? DEFAULT_ERROR_COOLDOWN_MS));
    }
    return result;
  }

  private async ensureLabels(owner: string, repository: string, map: LaneLabelMap): Promise<void> {
    const key = `${owner}:${repository}:${LANE_STATUSES.map((lane) => map[lane]).join("|")}`;
    if (this.ensured.has(key)) return;
    try {
      await this.deps.issues.ensureRepositoryLabels(owner, repository, LANE_STATUSES.map((lane) => ({
        name: map[lane],
        color: LANE_LABEL_COLORS[lane],
        description: "Coluna do quadro gerenciada pelo Harness Remote",
      })));
      this.ensured.add(key);
    } catch {
      // Cosmetic: adding a label to an issue creates it anyway.
    }
  }

  /** Open issues that carry a lane label become dormant sessions on the board. */
  private async importIssues(
    owner: string,
    repository: string,
    defaultBranch: string | null,
    issues: RepositoryIssue[],
    linked: Set<number>,
    stored: StoredLaneSettings,
    map: LaneLabelMap,
  ): Promise<number> {
    if (!defaultBranch) return 0;
    const ignored = new Set(stored.ignored[repository] ?? []);
    const laneLabels = new Set(LANE_STATUSES.map((lane) => map[lane].toLowerCase()));
    let imported = 0;
    for (const issue of issues) {
      if (imported >= MAX_IMPORT_PER_RUN) break;
      if (issue.state !== "open" || linked.has(issue.number) || ignored.has(issue.number)) continue;
      const lane = laneFromIssue(issue, map);
      if (!lane || (issue.labels.every((label) => !laneLabels.has(label.trim().toLowerCase())))) continue;
      const { created } = await this.deps.sessions.importIssue(owner, {
        repositoryUrl: repository,
        defaultBranch,
        issueUrl: issue.url,
        title: issue.title,
        lane,
      });
      if (created) imported++;
    }
    return imported;
  }
}
