import type { DiffHunk, DiffLine } from "./diffParse";

export interface SplitDiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/**
 * Aligns a unified hunk's lines into side-by-side pairs:
 * context lines appear on both sides; consecutive del/add runs pair index-by-index.
 */
export function buildSplitRows(hunk: DiffHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];

  const flush = () => {
    const count = Math.max(dels.length, adds.length);
    for (let i = 0; i < count; i += 1) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };

  for (const line of hunk.lines) {
    if (line.kind === "del") {
      if (adds.length > 0) flush();
      dels.push(line);
      continue;
    }
    if (line.kind === "add") {
      adds.push(line);
      continue;
    }
    if (line.kind === "meta") {
      if (adds.length > 0) {
        flush();
        rows.push({ left: null, right: line });
      } else if (dels.length > 0) {
        flush();
        rows.push({ left: line, right: null });
      } else {
        rows.push({ left: line, right: line });
      }
      continue;
    }
    flush();
    rows.push({ left: line, right: line });
  }

  flush();
  return rows;
}
