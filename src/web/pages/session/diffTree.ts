export interface DiffTreeFile {
  path: string;
  status?: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  oldPath?: string;
}

export interface DiffTreeStat {
  additions: number;
  deletions: number;
}

export interface DiffTreeDirectoryNode {
  kind: "directory";
  name: string;
  path: string;
  stat: DiffTreeStat;
  children: DiffTreeNode[];
}

export interface DiffTreeFileNode {
  kind: "file";
  name: string;
  path: string;
  file: DiffTreeFile;
}

export type DiffTreeNode = DiffTreeDirectoryNode | DiffTreeFileNode;

interface MutableDir {
  name: string;
  path: string;
  stat: DiffTreeStat;
  dirs: Map<string, MutableDir>;
  files: DiffTreeFileNode[];
}

let collator: Intl.Collator | undefined;
function compareNames(a: { name: string }, b: { name: string }): number {
  collator ??= new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });
  return collator.compare(a.name, b.name);
}

function compactDirectory(node: DiffTreeDirectoryNode): DiffTreeDirectoryNode {
  let current = node;
  while (current.children.length === 1 && current.children[0]?.kind === "directory") {
    const only = current.children[0];
    current = {
      kind: "directory",
      name: `${current.name}/${only.name}`,
      path: only.path,
      stat: only.stat,
      children: only.children,
    };
  }
  return current;
}

function materialize(dir: MutableDir): DiffTreeNode[] {
  const dirs = [...dir.dirs.values()].sort(compareNames).map<DiffTreeDirectoryNode>(child =>
    compactDirectory({
      kind: "directory",
      name: child.name,
      path: child.path,
      stat: { ...child.stat },
      children: materialize(child),
    }));
  const files = [...dir.files].sort(compareNames);
  return [...dirs, ...files];
}

/** Builds a sorted, single-child-compacted directory tree with rolled-up +/- stats. */
export function buildDiffTree<T extends DiffTreeFile>(files: readonly T[]): DiffTreeNode[] {
  const root: MutableDir = { name: "", path: "", stat: { additions: 0, deletions: 0 }, dirs: new Map(), files: [] };
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    const fileName = segments[segments.length - 1]!;
    const ancestors: MutableDir[] = [root];
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      const nextPath = current.path ? `${current.path}/${segment}` : segment;
      let next = current.dirs.get(segment);
      if (!next) {
        next = { name: segment, path: nextPath, stat: { additions: 0, deletions: 0 }, dirs: new Map(), files: [] };
        current.dirs.set(segment, next);
      }
      current = next;
      ancestors.push(current);
    }
    current.files.push({ kind: "file", name: fileName, path: file.path, file });
    for (const ancestor of ancestors) {
      ancestor.stat.additions += file.additions;
      ancestor.stat.deletions += file.deletions;
    }
  }
  return materialize(root);
}

/** Collects every directory path present in the rendered tree (post-compaction). */
export function collectDirectoryPaths(nodes: readonly DiffTreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (list: readonly DiffTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "directory") {
        paths.push(node.path);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return paths;
}

export function areAllDirectoriesCollapsed(dirPaths: readonly string[], collapsed: ReadonlySet<string>): boolean {
  return dirPaths.length > 0 && dirPaths.every(path => collapsed.has(path));
}

export function toggleAllDirectories(dirPaths: readonly string[], collapsed: ReadonlySet<string>): ReadonlySet<string> {
  const shouldCollapse = !areAllDirectoriesCollapsed(dirPaths, collapsed);
  const next = new Set(collapsed);
  for (const path of dirPaths) {
    if (shouldCollapse) next.add(path);
    else next.delete(path);
  }
  return next;
}

/** Returns file paths in visual tree order (directories first, then files). */
export function flattenTreeFilePaths(nodes: readonly DiffTreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly DiffTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "file") out.push(node.path);
      else walk(node.children);
    }
  };
  walk(nodes);
  return out;
}
