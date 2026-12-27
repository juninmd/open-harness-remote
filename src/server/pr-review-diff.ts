export interface DiffLine {
  /** Line number in the new version of the file; absent for a removed line. */
  line?: number;
  text: string;
  kind: "added" | "removed" | "context";
}

export interface ParsedDiffFile {
  path: string;
  oldPath?: string;
  added: { line: number; text: string }[];
  deleted: number;
  isBinary: boolean;
  lines: DiffLine[];
}

export interface ParsedDiff {
  files: ParsedDiffFile[];
  changedFiles: string[];
  addedLines: number;
  deletedLines: number;
  totalLines: number;
}

/** Git quotes paths with special characters and writes their UTF-8 bytes in octal. */
function unquote(path: string): string {
  const quoted = /^"(.*)"$/.exec(path.trim())?.[1];
  if (quoted === undefined) return path.trim();
  const bytes: number[] = [];
  const escapes: Record<string, string> = { t: "\t", n: "\n", r: "\r" };
  for (const token of quoted.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (token[1]) bytes.push(Number.parseInt(token[1], 8));
    else bytes.push(...Buffer.from(token[2] ? escapes[token[2]] ?? token[2] : token[3]!));
  }
  return Buffer.from(bytes).toString("utf8");
}

const newFile = (path: string): ParsedDiffFile => ({ path, added: [], deleted: 0, isBinary: false, lines: [] });

export function parseUnifiedDiff(diff: string): ParsedDiff {
  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | null = null;
  let inHunk = false;
  let newLine = 0;
  let addedLines = 0;
  let deletedLines = 0;

  for (const line of diff.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git (?:"a\/.+?"|a\/.+?) ("b\/.+"|b\/.+)$/.exec(line);
      current = newFile(match ? unquote(match[1]!).replace(/^b\//, "") : "");
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) {
      if (line.startsWith("+++ ")) {
        current = newFile(unquote(line.slice(4)).replace(/^b\//, ""));
        files.push(current);
      }
      continue;
    }
    // Content lines always carry a prefix, so a bare "@@" starts the next hunk with its own numbering.
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("--- ")) {
        const oldPath = unquote(line.slice(4)).replace(/^a\//, "");
        if (oldPath !== "/dev/null") current.oldPath = oldPath;
      } else if (line.startsWith("+++ ")) {
        const path = unquote(line.slice(4));
        if (path !== "/dev/null") current.path = path.replace(/^b\//, "");
      } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
        current.isBinary = true;
      }
      continue;
    }
    const text = line.slice(1);
    if (line.startsWith("+")) {
      current.added.push({ line: newLine, text });
      current.lines.push({ line: newLine++, text, kind: "added" });
      addedLines++;
    } else if (line.startsWith("-")) {
      current.lines.push({ text, kind: "removed" });
      current.deleted++;
      deletedLines++;
    } else if (line.startsWith(" ")) {
      current.lines.push({ line: newLine++, text, kind: "context" });
    }
  }

  return {
    files,
    changedFiles: [...new Set(files.map(file => file.path).filter(Boolean))],
    addedLines,
    deletedLines,
    totalLines: addedLines + deletedLines,
  };
}
