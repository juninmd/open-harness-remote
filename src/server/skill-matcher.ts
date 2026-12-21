import { readdir } from "node:fs/promises";
import { matchSkillsForText, type MatchContext, type MatchedSkills, type SkillsIndex } from "../shared/skill-match";

export * from "../shared/skill-match";

/** Reads top-level plus common source subdirectories for file extensions; an unreadable workdir yields an empty set. */
export async function detectExtensions(workdir: string): Promise<Set<string>> {
  const exts = new Set<string>();
  for (const folder of [workdir, `${workdir}/src`, `${workdir}/lib`, `${workdir}/app`]) {
    try {
      const entries = await readdir(folder, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const dot = entry.name.lastIndexOf(".");
        if (dot > 0) exts.add(entry.name.slice(dot + 1));
      }
    } catch { /* Missing or unreadable directories simply contribute no extensions. */ }
  }
  return exts;
}

export async function matchSkillsForTask(
  index: SkillsIndex,
  taskTitle: string,
  taskDescription: string,
  workdir: string,
  context: MatchContext = {},
): Promise<MatchedSkills> {
  const fileExtensions = context.fileExtensions ?? [...await detectExtensions(workdir)];
  return matchSkillsForText(index, `${taskTitle} ${taskDescription}`, { ...context, fileExtensions });
}
