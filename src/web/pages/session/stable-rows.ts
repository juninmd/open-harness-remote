import type { Message } from "./types";

export type RowCache = Map<string, { json: string; row: Message }>;

/**
 * Polling returns fresh objects every time. Reusing the previous object for a row whose content did not change lets
 * `React.memo` skip it, so a long conversation re-renders only the message that is still streaming.
 */
export function stabilizeRows(rows: Message[], cache: RowCache): { rows: Message[]; cache: RowCache } {
  const next: RowCache = new Map();
  const stable = rows.map((row, index) => {
    const key = row.info?.id ?? `#${index}`;
    const json = JSON.stringify(row);
    const hit = cache.get(key);
    const reuse = hit && hit.json === json ? hit.row : row;
    next.set(key, { json, row: reuse });
    return reuse;
  });
  return { rows: stable, cache: next };
}

export function sameRows(a: Message[], b: Message[]): boolean {
  return a.length === b.length && a.every((row, index) => row === b[index]);
}
