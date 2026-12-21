/** Five-field cron parser (minute hour day-of-month month day-of-week) with no external dependency. */

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const WEEKDAY_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

export type ParsedCron = {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
};

function parseValue(token: string, min: number, max: number, names?: Record<string, number>): number {
  const lower = token.toLowerCase();
  if (names && lower in names) return names[lower]!;
  if (!/^\d+$/.test(token)) throw new Error(`Invalid cron value: ${token}`);
  const value = Number.parseInt(token, 10);
  if (value < min || value > max) throw new Error(`Cron value out of range: ${token}`);
  return value;
}

function parseField(field: string, min: number, max: number, names?: Record<string, number>): { values: number[]; restricted: boolean } {
  if (!field) throw new Error("Empty cron field");
  const values = new Set<number>();
  for (const part of field.split(",")) {
    if (!part) throw new Error("Empty cron list item");
    const [rangePart = "", stepPart] = part.split("/");
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) throw new Error(`Invalid cron step: ${part}`);
      step = Number.parseInt(stepPart, 10);
    }
    if (rangePart === "*" || rangePart === "?") {
      for (let value = min; value <= max; value += step) values.add(value);
      continue;
    }
    const bounds = rangePart.split("-");
    if (bounds.length > 2) throw new Error(`Invalid cron range: ${part}`);
    if (bounds.length === 2) {
      const start = parseValue(bounds[0]!, min, max, names);
      const end = parseValue(bounds[1]!, min, max, names);
      if (end < start) throw new Error(`Invalid cron range: ${part}`);
      for (let value = start; value <= end; value += step) values.add(value);
    } else {
      const start = parseValue(bounds[0]!, min, max, names);
      if (stepPart !== undefined) {
        for (let value = start; value <= max; value += step) values.add(value);
      } else {
        values.add(start);
      }
    }
  }
  if (!values.size) throw new Error("Cron field produces no values");
  return {
    values: [...values].sort((a, b) => a - b),
    restricted: field !== "*" && field !== "?",
  };
}

export function parseCron(expression: string): ParsedCron {
  if (typeof expression !== "string") throw new Error("Cron expression must be a string");
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Cron expression must have five fields");
  const [minute, hour, day, month, week] = fields as [string, string, string, string, string];
  const minutes = parseField(minute, 0, 59);
  const hours = parseField(hour, 0, 23);
  const daysOfMonth = parseField(day, 1, 31);
  const months = parseField(month, 1, 12, MONTH_NAMES);
  const daysOfWeekRaw = parseField(week, 0, 7, WEEKDAY_NAMES);
  const daysOfWeek = [...new Set(daysOfWeekRaw.values.map(value => (value === 7 ? 0 : value)))].sort((a, b) => a - b);
  return {
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: daysOfMonth.values,
    months: months.values,
    daysOfWeek,
    domRestricted: daysOfMonth.restricted,
    dowRestricted: daysOfWeekRaw.restricted,
  };
}

export function isValidCron(expression: string): boolean {
  try { parseCron(expression); return true; } catch { return false; }
}

function matchesDay(spec: ParsedCron, date: Date): boolean {
  const dom = spec.daysOfMonth.includes(date.getDate());
  const dow = spec.daysOfWeek.includes(date.getDay());
  // POSIX cron: when both day fields are restricted, either may match.
  if (spec.domRestricted && spec.dowRestricted) return dom || dow;
  if (spec.domRestricted) return dom;
  if (spec.dowRestricted) return dow;
  return true;
}

/** Next matching minute strictly after `from`, or null when nothing matches within five years. */
export function nextCronRun(expression: string, from: Date = new Date()): Date | null {
  const spec = parseCron(expression);
  const start = new Date(from.getTime());
  start.setSeconds(0, 0);
  const firstMinute = new Date(start.getTime() + 60_000);
  const limit = start.getTime() + 5 * 366 * 24 * 60 * 60 * 1000;
  const cursor = new Date(firstMinute.getTime());
  cursor.setHours(0, 0, 0, 0);

  for (;;) {
    if (cursor.getTime() > limit) return null;
    if (spec.months.includes(cursor.getMonth() + 1) && matchesDay(spec, cursor)) {
      const dayStart = cursor.getTime();
      for (const hour of spec.hours) {
        for (const minute of spec.minutes) {
          const candidate = new Date(dayStart);
          candidate.setHours(hour, minute, 0, 0);
          if (candidate.getTime() >= firstMinute.getTime()) return candidate;
        }
      }
    }
    cursor.setDate(cursor.getDate() + 1);
  }
}

/** ISO string for storage/API; null when the expression never fires or is invalid. */
export function computeNextRun(expression: string, from: Date = new Date()): string | null {
  try { return nextCronRun(expression, from)?.toISOString() ?? null; } catch { return null; }
}
