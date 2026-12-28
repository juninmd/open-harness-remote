import { LANE_STATUSES, laneOfSession, type LaneStatus } from "./lanes";

export type BoardColumn = LaneStatus;

/** Columns in the order work flows; archived sessions leave the board. */
export const BOARD_COLUMNS: { id: BoardColumn; label: string; hint: string }[] = [
  { id: "backlog", label: "A fazer", hint: "Sessão parada pronta para retomar" },
  { id: "in_progress", label: "Em execução", hint: "Executor iniciando ou agente trabalhando" },
  { id: "blocked", label: "Aguardando você", hint: "Falha, PR fechado ou bloqueio" },
  { id: "review", label: "Em revisão", hint: "Pull request aberto e checks de CI" },
  { id: "done", label: "Concluído", hint: "Trabalho concluído ou PR integrado" },
];

/** The columns actually written to issue labels (backlog + flow). */
export const SYNCED_LANE_STATUSES = LANE_STATUSES;

export type BoardPrChecks = "success" | "failure" | "pending" | "none" | "unavailable";

export type BoardPr = {
  state: "open" | "closed" | "merged";
  checks: BoardPrChecks;
  passed: number;
  total: number;
};

export type BoardSession = {
  id: string;
  title: string;
  state: string;
  repository_url?: string | null;
  default_branch?: string | null;
  work_branch?: string | null;
  last_error?: string | null;
  last_activity_at?: string;
  github_pr_number?: number | null;
  github_pr_url?: string | null;
  issue_url?: string | null;
  issue_lane?: string | null;
  board_lane?: string | null;
  parent_session_id?: string | null;
  delegation_depth?: number;
  delegation_status?: string | null;
  delegation_task?: string | null;
  delegation_result?: string | null;
  delegation_error?: string | null;
};

export type ActivityTone = "live" | "alert" | "pending" | "wait" | "ok" | "muted";

export interface BoardCard {
  session: BoardSession;
  column: BoardColumn;
  activity: { text: string; tone: ActivityTone };
  pr: BoardPr | null;
}

/**
 * Where a session sits and what its card says. Columns follow real state: the executor
 * for execution, errors/closed PRs for waiting on you, the PR checks for review, and a
 * stored lane (manual move or issue label) for the rest.
 */
export function boardCard(session: BoardSession, pr: BoardPr | null = null): BoardCard | null {
  const card = (column: BoardColumn, text: string, tone: ActivityTone): BoardCard => ({
    session,
    column,
    activity: { text, tone },
    pr,
  });
  if (session.state === "archived" || session.state === "archiving") return null;
  if (session.parent_session_id) {
    if (session.delegation_status === "failed" || session.last_error) return card("blocked", "Subtarefa falhou", "alert");
    if (session.delegation_status === "completed") return card("done", "Resultado pronto", "ok");
    if (session.delegation_status === "cancelled") return card("backlog", "Subtarefa cancelada", "muted");
    if (session.state === "stopped") return card("blocked", "Subtarefa aguardando você", "alert");
    if (session.delegation_status === "pending") return card("in_progress", "Aguardando vaga", "pending");
    if (session.state === "starting") return card("in_progress", "Iniciando subtarefa", "pending");
    return card("in_progress", "Subtarefa em execução", "live");
  }
  if (session.state === "starting") return card("in_progress", "Iniciando executor", "pending");
  if (session.state === "stopping") return card("in_progress", "Parando executor", "pending");
  if (session.state === "running") return card("in_progress", "Agente em execução", "live");
  if (pr?.state === "merged") return card("done", "PR integrado", "ok");

  const column = laneOfSession(session, pr?.state) ?? "backlog";
  if (session.last_error && column === "blocked") {
    return card(column, "Falha na sessão", "alert");
  }
  if (pr) {
    if (pr.state === "closed") return card(column, "PR fechado", "alert");
    if (pr.checks === "failure") return card(column, "CI falhando", "alert");
    if (pr.checks === "pending") {
      return card(column, `${pr.passed}/${pr.total} checks rodando`, "pending");
    }
    if (pr.checks === "success") {
      return card(column, `${pr.passed}/${pr.total} checks aprovados`, "ok");
    }
    if (pr.checks === "unavailable") return card(column, "Checks indisponíveis", "muted");
    if (pr.state === "open") return card(column, "Sem checks configurados", "wait");
  }
  if (session.github_pr_url || session.github_pr_number) {
    return card(column, "Aguardando revisão", "wait");
  }
  if (column === "done") return card(column, "Concluído", "ok");
  if (column === "blocked") return card(column, "Aguardando você", "alert");
  if (column === "review") return card(column, "Em revisão", "wait");
  if (column === "in_progress") return card(column, "Em execução", "live");
  return card(column, "Pronta para retomar", "muted");
}

/** Cards per column, most recently active first. */
export function groupBoard(
  sessions: BoardSession[],
  prs: Record<string, BoardPr | null> = {},
): Record<BoardColumn, BoardCard[]> {
  const columns = Object.fromEntries(
    BOARD_COLUMNS.map(({ id }) => [id, [] as BoardCard[]]),
  ) as Record<BoardColumn, BoardCard[]>;
  for (const session of sessions) {
    const card = boardCard(session, prs[session.id] ?? null);
    if (card) columns[card.column].push(card);
  }
  for (const cards of Object.values(columns)) {
    cards.sort(
      (a, b) => Date.parse(b.session.last_activity_at ?? "") - Date.parse(a.session.last_activity_at ?? ""),
    );
  }
  return columns;
}

/** First column in flow order with at least one card; phones scroll there instead of parking on an empty one. */
export function firstColumnWithCards(columns: Record<BoardColumn, BoardCard[]>): BoardColumn | null {
  return BOARD_COLUMNS.find(({ id }) => columns[id].length > 0)?.id ?? null;
}

/** "14 min", "2 h", "3 d": the card's elapsed time since its last change. */
export function elapsed(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** PR/MR number from its URL (GitHub or GitLab). */
export function prNumber(url: string | null | undefined): number | null {
  const match = url?.match(/\/(?:pull|merge_requests)\/(\d+)/);
  return match ? Number(match[1]) : null;
}

export type PrFilter = "open" | "merged" | "none";
export const PR_FILTERS: { id: PrFilter; label: string }[] = [
  { id: "open", label: "PR aberto" },
  { id: "merged", label: "PR integrado" },
  { id: "none", label: "Sem PR" },
];

export interface BoardFilters {
  query: string;
  pr: ReadonlySet<PrFilter>;
}

export const noFilters = (): BoardFilters => ({ query: "", pr: new Set() });
export const hasFilters = (f: BoardFilters) => f.query.trim() !== "" || f.pr.size > 0;

function prKind(card: BoardCard): PrFilter {
  if (!card.session.github_pr_url && !card.session.github_pr_number) return "none";
  return card.pr?.state === "merged" ? "merged" : "open";
}

/** A card matches when it fits the text and any one of the chosen PR states (OR within a group). */
export function matchesBoard(card: BoardCard, filters: BoardFilters): boolean {
  const q = filters.query.trim().toLowerCase();
  if (q) {
    const issue = card.session.issue_url ?? "";
    const text = [
      card.session.title,
      card.session.repository_url ?? "",
      card.session.work_branch ?? "",
      card.session.default_branch ?? "",
      issue,
    ]
      .join(" ")
      .toLowerCase();
    if (!text.includes(q)) return false;
  }
  return filters.pr.size === 0 || filters.pr.has(prKind(card));
}

export function filterBoard(
  columns: Record<BoardColumn, BoardCard[]>,
  filters: BoardFilters,
): Record<BoardColumn, BoardCard[]> {
  if (!hasFilters(filters)) return columns;
  const out = {} as Record<BoardColumn, BoardCard[]>;
  for (const id of Object.keys(columns) as BoardColumn[]) {
    out[id] = columns[id].filter((card) => matchesBoard(card, filters));
  }
  return out;
}
