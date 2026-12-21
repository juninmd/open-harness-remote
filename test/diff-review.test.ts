import { describe, expect, test } from "bun:test";
import { changeKind, totalsByKind } from "../src/web/pages/session/changeStats";
import { formatNotes, noteKey, parseNotes } from "../src/web/pages/session/diffNotes";
import { lineAnchor, parsePatch } from "../src/web/pages/session/diffParse";
import { buildSplitRows } from "../src/web/pages/session/diffSplit";
import {
  areAllDirectoriesCollapsed,
  buildDiffTree,
  collectDirectoryPaths,
  flattenTreeFilePaths,
  toggleAllDirectories,
} from "../src/web/pages/session/diffTree";
import { nextUnviewed } from "../src/web/pages/session/reviewProgress";
import { turnScopes } from "../src/web/pages/session/turnScope";

const PATCH = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -3,4 +3,4 @@ fn
 keep
-old
+new
 tail
\\ No newline at end of file
`;

describe("parsePatch", () => {
  test("renders a patch that has no hunk header yet", () => {
    const parsed = parsePatch("--- /dev/null\n+++ b/new.md\n+a\n+b\n");
    expect(parsed.preamble).toHaveLength(2);
    expect(parsed.hunks).toHaveLength(1);
    expect(parsed.hunks[0]!.lines).toMatchObject([
      { kind: "add", text: "a", newNo: 1 },
      { kind: "add", text: "b", newNo: 2 },
    ]);
  });

  test("numbers old and new lines per hunk", () => {
    const parsed = parsePatch(PATCH);
    expect(parsed.preamble).toHaveLength(4);
    const [keep, del, add, tail, marker] = parsed.hunks[0]!.lines;
    expect(keep).toMatchObject({ kind: "ctx", oldNo: 3, newNo: 3 });
    expect(del).toMatchObject({ kind: "del", oldNo: 4 });
    expect(add).toMatchObject({ kind: "add", newNo: 4 });
    expect(tail).toMatchObject({ oldNo: 5, newNo: 5 });
    expect(marker?.kind).toBe("meta");
  });

  test("anchors removed lines to the old file and everything else to the new one", () => {
    const [, del, add] = parsePatch(PATCH).hunks[0]!.lines;
    expect(lineAnchor(del!)).toEqual({ side: "old", no: 4 });
    expect(lineAnchor(add!)).toEqual({ side: "new", no: 4 });
  });

  test("handles an empty patch", () => {
    expect(parsePatch("")).toEqual({ preamble: [], hunks: [] });
  });
});

describe("review notes", () => {
  const base = { id: "1", path: "a.ts", side: "new" as const, line: 4, snippet: "  new", text: "renomear", resolved: false };

  test("sends only open notes and quotes the line", () => {
    const text = formatNotes([
      base,
      { id: "2", path: "b.ts", side: "old", line: 9, snippet: "x", text: "ok", resolved: true },
    ]);
    expect(text).toContain("(1)");
    expect(text).toContain("`a.ts:4`: renomear");
    expect(text).not.toContain("b.ts");
  });

  test("keys notes by path, side and line", () => {
    expect(noteKey("a.ts", "old", 9)).toBe("a.ts:old:9");
  });

  test("survives corrupt storage", () => {
    expect(parseNotes("nope")).toEqual([]);
    expect(parseNotes('[{"id":"1"}]')).toEqual([]);
    expect(parseNotes(JSON.stringify([base]))).toEqual([base]);
  });
});

describe("changeKind", () => {
  test("separates tests and generated files from code", () => {
    expect(changeKind("src/a.test.ts")).toBe("test");
    expect(changeKind("e2e/x.spec.ts")).toBe("test");
    expect(changeKind("bun.lock")).toBe("generated");
    expect(changeKind("src/generated/schema.ts")).toBe("generated");
    expect(changeKind("src/a.ts")).toBe("code");
    expect(totalsByKind([{ path: "a.test.ts", additions: 2, deletions: 1 }]).test).toEqual({ add: 2, del: 1 });
  });
});

const SPLIT_SAMPLE = `diff --git a/app.ts b/app.ts
--- a/app.ts
+++ b/app.ts
@@ -1,5 +1,6 @@
 const a = 1;
-const b = 2;
-const c = 3;
+const b = 20;
+const c = 30;
+const d = 40;
 export { a };
\\ No newline at end of file
`;

describe("buildSplitRows", () => {
  test("pairs contiguous deletions and additions and pads unequal runs with null", () => {
    const rows = buildSplitRows(parsePatch(SPLIT_SAMPLE).hunks[0]!);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ left: { kind: "ctx" }, right: { kind: "ctx" } });
    expect(rows[1]).toMatchObject({
      left: { kind: "del", text: "const b = 2;", oldNo: 2 },
      right: { kind: "add", text: "const b = 20;", newNo: 2 },
    });
    expect(rows[2]).toMatchObject({
      left: { kind: "del", text: "const c = 3;", oldNo: 3 },
      right: { kind: "add", text: "const c = 30;", newNo: 3 },
    });
    expect(rows[3]).toEqual({ left: null, right: { kind: "add", text: "const d = 40;", newNo: 4 } });
    expect(rows[4]).toMatchObject({ left: { kind: "ctx" }, right: { kind: "ctx" } });
    expect(rows[5]).toMatchObject({ left: { kind: "meta" }, right: { kind: "meta" } });
  });

  test("preserves lineAnchor compatibility on both sides", () => {
    const rows = buildSplitRows(parsePatch(SPLIT_SAMPLE).hunks[0]!);
    expect(rows[1]!.left && lineAnchor(rows[1]!.left)).toEqual({ side: "old", no: 2 });
    expect(rows[1]!.right && lineAnchor(rows[1]!.right)).toEqual({ side: "new", no: 2 });
    expect(rows[0]!.right && lineAnchor(rows[0]!.right)).toEqual({ side: "new", no: 1 });
  });

  test("flushes when a deletion follows an addition without context", () => {
    const rows = buildSplitRows({
      header: "@@ -1,2 +1,2 @@",
      lines: [
        { kind: "add", text: "first", newNo: 1 },
        { kind: "del", text: "old", oldNo: 1 },
      ],
    });
    expect(rows).toEqual([
      { left: null, right: { kind: "add", text: "first", newNo: 1 } },
      { left: { kind: "del", text: "old", oldNo: 1 }, right: null },
    ]);
  });
});

describe("diffTree", () => {
  const files = [
    { path: "README.md", additions: 2, deletions: 1 },
    { path: "packages/web/src/features/a.ts", additions: 10, deletions: 3 },
    { path: "packages/web/src/features/b.ts", additions: 5, deletions: 2 },
    { path: "packages/web/src/utils/c.ts", additions: 4, deletions: 0 },
  ];

  test("compacts single-child directories and rolls up additions and deletions", () => {
    const tree = buildDiffTree(files);
    expect(tree).toHaveLength(2);
    const rootDir = tree[0];
    expect(rootDir?.kind).toBe("directory");
    if (!rootDir || rootDir.kind !== "directory") throw new Error("expected directory");
    expect(rootDir.name).toBe("packages/web/src");
    expect(rootDir.path).toBe("packages/web/src");
    expect(rootDir.stat).toEqual({ additions: 19, deletions: 5 });
    expect(rootDir.children.map(child => child.name)).toEqual(["features", "utils"]);
    expect(tree[1]).toMatchObject({ kind: "file", name: "README.md" });
  });

  test("flattens file paths in visual tree order and toggles directories", () => {
    const tree = buildDiffTree(files);
    expect(flattenTreeFilePaths(tree)).toEqual([
      "packages/web/src/features/a.ts",
      "packages/web/src/features/b.ts",
      "packages/web/src/utils/c.ts",
      "README.md",
    ]);
    const dirs = collectDirectoryPaths(tree);
    expect(dirs).toEqual(["packages/web/src", "packages/web/src/features", "packages/web/src/utils"]);
    expect(areAllDirectoriesCollapsed(dirs, new Set())).toBe(false);
    const collapsed = toggleAllDirectories(dirs, new Set());
    expect(areAllDirectoriesCollapsed(dirs, collapsed)).toBe(true);
    const expanded = toggleAllDirectories(dirs, collapsed);
    expect(areAllDirectoriesCollapsed(dirs, expanded)).toBe(false);
    expect(expanded.size).toBe(0);
  });

  test("returns an empty list for empty inputs and ignores blank paths", () => {
    expect(buildDiffTree([])).toEqual([]);
    expect(buildDiffTree([{ path: "", additions: 1, deletions: 0 }])).toEqual([]);
    expect(areAllDirectoriesCollapsed([], new Set())).toBe(false);
  });
});

describe("review progress and turn scopes", () => {
  const paths = ["a", "b", "c", "d"];

  test("walks unviewed files with wrap-around", () => {
    expect(nextUnviewed(paths, "a", new Set(["b"]))).toBe("c");
    expect(nextUnviewed(paths, "d", new Set(["b"]))).toBe("a");
    expect(nextUnviewed(paths, "a", new Set(["b", "c", "d"]))).toBeNull();
    expect(nextUnviewed(paths, undefined, new Set())).toBe("a");
    expect(nextUnviewed([], undefined, new Set())).toBeNull();
  });

  test("keeps only turns with a checkpoint that were not undone, oldest first", () => {
    const turns = [
      { id: "c", started_at: "2026-01-01T12:00:00Z", checkpoint: "sha3" },
      { id: "b", started_at: "2026-01-01T11:00:00Z", checkpoint: "sha2", rewound_at: "x" },
      { id: "a", started_at: "2026-01-01T10:00:00Z", checkpoint: "sha1" },
      { id: "n", started_at: "2026-01-01T09:00:00Z", checkpoint: null },
    ];
    const scopes = turnScopes(turns, () => "hh");
    expect(scopes.map(scope => scope.id)).toEqual(["a", "c"]);
    expect(scopes[1]?.label).toBe("Turno 2 · hh");
  });
});
