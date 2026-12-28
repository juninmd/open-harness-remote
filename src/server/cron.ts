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

/** `calendarDay` is midnight UTC of a calendar date, so its UTC getters read that date in any time zone. */
function matchesDay(spec: ParsedCron, calendarDay: Date): boolean {
  const dom = spec.daysOfMonth.includes(calendarDay.getUTCDate());
  const dow = spec.daysOfWeek.includes(calendarDay.getUTCDay());
  // POSIX cron: when both day fields are restricted, either may match.
  if (spec.domRestricted && spec.dowRestricted) return dom || dow;
  if (spec.domRestricted) return dom;
  if (spec.dowRestricted) return dow;
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? "";
  let format = formatterCache.get(key);
  if (!format) {
    if (formatterCache.size >= 64) formatterCache.clear();
    format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    formatterCache.set(key, format);
  }
  return format;
}

/** How far the zone's clock is ahead of UTC at an instant, in milliseconds. */
function zoneOffset(timeZone: string | undefined): (instant: number) => number {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return () => 0;
  const format = getFormatter(timeZone);
  return instant => {
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (const part of format.formatToParts(instant)) {
      switch (part.type) {
        case "year": year = Number(part.value); break;
        case "month": month = Number(part.value); break;
        case "day": day = Number(part.value); break;
        case "hour": hour = Number(part.value); break;
        case "minute": minute = Number(part.value); break;
        case "second": second = Number(part.value); break;
      }
    }
    const wall = Date.UTC(year, month - 1, day, hour, minute, second);
    return wall - Math.floor(instant / 1000) * 1000;
  };
}

/** Instant at which the zone's clock shows `wall`; the first one when it repeats, moved forward when it is skipped. */
function wallToInstant(wall: number, offsetAt: (instant: number) => number): number {
  const before = offsetAt(wall - DAY_MS);
  const after = offsetAt(wall + DAY_MS);
  const early = wall - before;
  if (before === after || offsetAt(early) === before) return early;
  const late = wall - after;
  return offsetAt(late) === after ? late : early;
}

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try { getFormatter(value); return true; } catch { return false; }
}

/**
 * Next matching minute strictly after `from`, or null when nothing matches within five years.
 * The expression is read on the clock of `timeZone`; without one, on the server's.
 */
export function nextCronRun(expression: string, from: Date = new Date(), timeZone?: string | null): Date | null {
  const spec = parseCron(expression);
  const offsetAt = zoneOffset(timeZone ?? undefined);
  const start = Math.floor(from.getTime() / 60_000) * 60_000;
  const firstMinute = start + 60_000;
  const limit = start + 5 * 366 * DAY_MS;
  const firstDay = Math.floor((firstMinute + offsetAt(firstMinute)) / DAY_MS) * DAY_MS;

  for (let day = firstDay; day <= limit; day += DAY_MS) {
    const calendarDay = new Date(day);
    if (!spec.months.includes(calendarDay.getUTCMonth() + 1) || !matchesDay(spec, calendarDay)) continue;
    // Fast path: when offset is constant across the surrounding window, no DST transition affects this day.
    const dayBefore = offsetAt(day - DAY_MS);
    const dayAfter = offsetAt(day + 2 * DAY_MS);
    if (dayBefore === dayAfter) {
      for (const hour of spec.hours) {
        const hourBase = day + hour * 60 * 60_000 - dayBefore;
        for (const minute of spec.minutes) {
          const candidate = hourBase + minute * 60_000;
          if (candidate >= firstMinute) return new Date(candidate);
        }
      }
      continue;
    }
    let next = Infinity;
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const candidate = wallToInstant(day + (hour * 60 + minute) * 60_000, offsetAt);
        if (candidate >= firstMinute && candidate < next) next = candidate;
      }
    }
    if (next !== Infinity) return new Date(next);
  }
  return null;
}

/** ISO string for storage/API; null when the expression never fires or is invalid. */
export function computeNextRun(expression: string, from: Date = new Date(), timeZone?: string | null): string | null {
  try { return nextCronRun(expression, from, timeZone)?.toISOString() ?? null; } catch { return null; }
}
