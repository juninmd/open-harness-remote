import type { SQL } from "bun";
import type { LaneLabelMap } from "../shared/lanes";

export interface StoredLaneSettings {
  enabled: boolean;
  labels: Partial<LaneLabelMap>;
  ignored: Record<string, number[]>;
}

export interface LaneStore {
  read(owner: string): Promise<StoredLaneSettings>;
  save(owner: string, settings: StoredLaneSettings): Promise<void>;
  enabledOwners(): Promise<string[]>;
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function parseStoredLaneSettings(
  row: { enabled?: boolean; labels?: unknown; ignored_issues?: unknown } | undefined,
): StoredLaneSettings {
  const labels = parseObject(row?.labels);
  const ignoredRaw = parseObject(row?.ignored_issues);
  const ignored: Record<string, number[]> = {};
  for (const [repository, value] of Object.entries(ignoredRaw)) {
    if (!Array.isArray(value)) continue;
    const numbers = value.filter((item): item is number => typeof item === "number" && Number.isSafeInteger(item) && item > 0);
    if (numbers.length) ignored[repository] = [...new Set(numbers)];
  }
  return {
    enabled: row?.enabled === true,
    labels: labels as Partial<LaneLabelMap>,
    ignored,
  };
}

export class SqlLaneStore implements LaneStore {
  constructor(private readonly db: SQL) {}

  async read(owner: string): Promise<StoredLaneSettings> {
    const [row] = await this.db<{ enabled: boolean; labels: unknown; ignored_issues: unknown }[]>`
      SELECT enabled, labels, ignored_issues FROM harness_lane_settings WHERE owner_id = ${owner}`;
    return parseStoredLaneSettings(row);
  }

  async save(owner: string, settings: StoredLaneSettings): Promise<void> {
    await this.db`INSERT INTO harness_lane_settings (owner_id, enabled, labels, ignored_issues, updated_at)
      VALUES (${owner}, ${settings.enabled}, ${this.db.json(settings.labels)}, ${this.db.json(settings.ignored)}, now())
      ON CONFLICT (owner_id) DO UPDATE SET enabled = EXCLUDED.enabled, labels = EXCLUDED.labels,
        ignored_issues = EXCLUDED.ignored_issues, updated_at = now()`;
  }

  async enabledOwners(): Promise<string[]> {
    const rows = await this.db<{ owner_id: string }[]>`SELECT owner_id FROM harness_lane_settings WHERE enabled = true`;
    return rows.map((row) => row.owner_id);
  }
}
