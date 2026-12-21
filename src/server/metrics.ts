import type { SQL } from "bun";
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function metricsAuthorized(request: Request, token: string) {
  const header = request.headers.get("authorization")?.trim() ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  return Boolean(token) && Boolean(bearer) && bearer.length <= 4096 && timingSafeEqual(digest(bearer), digest(token));
}

/** Prometheus text format; gauges come from PostgreSQL so every manager replica reports the same view. */
export async function renderMetrics(db: SQL, environment: string) {
  const states = await db<{ state: string; count: number }[]>`SELECT state, count(*)::int AS count FROM harness_sessions
    WHERE environment_id = ${environment} GROUP BY state`;
  const [row] = await db<{ capacity: number }[]>`SELECT capacity FROM harness_environments WHERE id = ${environment}`;
  const known = ["starting", "running", "stopping", "stopped", "archiving", "archived"];
  const counts = new Map(states.map(item => [item.state, item.count]));
  const occupied = states.filter(item => item.state !== "stopped" && item.state !== "archived").reduce((sum, item) => sum + item.count, 0);
  return [
    "# HELP harness_sessions Sessions by state.",
    "# TYPE harness_sessions gauge",
    ...known.map(state => `harness_sessions{state="${state}"} ${counts.get(state) ?? 0}`),
    "# HELP harness_capacity_slots Concurrent sessions the environment admits.",
    "# TYPE harness_capacity_slots gauge",
    `harness_capacity_slots ${row?.capacity ?? 0}`,
    "# HELP harness_occupied_slots Sessions holding a slot (not stopped or archived).",
    "# TYPE harness_occupied_slots gauge",
    `harness_occupied_slots ${occupied}`,
    "# HELP harness_process_uptime_seconds Seconds since this manager started.",
    "# TYPE harness_process_uptime_seconds gauge",
    `harness_process_uptime_seconds ${Math.round(process.uptime())}`,
    "",
  ].join("\n");
}
