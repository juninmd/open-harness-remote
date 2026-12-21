export type SkillMatchEntry = {
  name: string;
  description: string;
  tags?: string[];
  dependencies?: string[];
  [key: string]: unknown;
};

export type RuleMatchEntry = SkillMatchEntry & { applyTo?: string };

export type WorkflowMatchEntry = SkillMatchEntry;

export type AgentMatchEntry = SkillMatchEntry;
export type SkillEntry = SkillMatchEntry;
export type RuleEntry = RuleMatchEntry;
export type WorkflowEntry = WorkflowMatchEntry;
export type AgentEntry = AgentMatchEntry;
export type SkillEffectiveness = {
  name: string;
  totalRuns?: number;
  successRate: number;
  avgBlockers: number;
  avgWarnings: number;
};

export type SkillsIndex = {
  rules?: RuleEntry[];
  skills?: SkillEntry[];
  workflows?: WorkflowEntry[];
  agents?: AgentEntry[];
};

export type MatchContext = {
  recentFindings?: Array<{ persona: string; severity: string; content: string }>;
  skillEffectiveness?: SkillEffectiveness[];
  workflowHint?: string | null;
  taskGoal?: string | null;
  desiredOutcome?: string | null;
  fileExtensions?: string[];
};

export type RankedMatch = {
  name: string;
  score: number;
  reasons: string[];
};

export type MatchSelectionMetadata = {
  fileExtensions: string[];
  rankedRules: RankedMatch[];
  rankedSkills: RankedMatch[];
  rankedAgents: RankedMatch[];
  workflow: RankedMatch | null;
};

export type MatchedSkills = {
  rules: RuleEntry[];
  skills: SkillEntry[];
  workflow: WorkflowEntry | null;
  agents: AgentEntry[];
  metadata: MatchSelectionMetadata;
};

export const MAX_INJECTION_CHARS = 8000;

export function tokenize(text: string): string[] {
  return Array.from(new Set(text.toLowerCase().split(/[^a-z0-9_+#.-]+/).map(token => token.trim()).filter(token => token.length > 2)));
}

export function keywordOverlap(text: string, tokens: string[]): number {
  const lower = text.toLowerCase();
  return tokens.filter(token => lower.includes(token)).length;
}

export function metricBonus(name: string, metrics?: SkillEffectiveness[]): { score: number; reason?: string } {
  const metric = metrics?.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  if (!metric) return { score: 0 };
  const score = metric.successRate / 20 - metric.avgBlockers * 2 - metric.avgWarnings;
  if (!Number.isFinite(score) || score <= 0) return { score: 0 };
  return { score, reason: `historical-success:${metric.successRate}` };
}

export function rankEntries<T extends { name: string; description: string; tags?: string[] }>(
  entries: T[],
  taskTokens: string[],
  findingTokens: string[],
  metrics?: SkillEffectiveness[],
): Array<{ entry: T; score: number; reasons: string[] }> {
  return entries
    .map(entry => {
      const haystack = `${entry.name} ${entry.description ?? ""} ${entry.tags?.join(" ") ?? ""}`;
      const lexicalScore = keywordOverlap(haystack, taskTokens);
      const findingScore = findingTokens.length ? keywordOverlap(haystack, findingTokens) : 0;
      const metric = metricBonus(entry.name, metrics);
      const reasons = [
        lexicalScore > 0 ? `task-overlap:${lexicalScore}` : "",
        findingScore > 0 ? `review-signal:${findingScore}` : "",
        metric.reason ?? "",
      ].filter(Boolean);
      return { entry, score: lexicalScore * 3 + findingScore * 2 + metric.score, reasons };
    })
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.entry.name.localeCompare(right.entry.name));
}

/** Matches a glob-like rule pattern (`**\/*.{ts,tsx}` or `*.ts`) against the workdir extensions. */
export function ruleMatchesExtensions(applyTo: string | undefined, fileExtensions: ReadonlySet<string>): boolean {
  if (!applyTo) return true;
  const extMatch = applyTo.match(/\.\{([^}]+)\}/);
  if (extMatch) {
    const exts = extMatch[1]!.split(",").map(ext => ext.trim());
    return exts.some(ext => fileExtensions.has(ext));
  }
  const simpleMatch = applyTo.match(/\*\.(\w+)$/);
  if (simpleMatch) return fileExtensions.has(simpleMatch[1]!);
  return true;
}

export function matchRules(rules: RuleEntry[], fileExtensions: ReadonlySet<string>): RuleEntry[] {
  if (fileExtensions.size === 0) return rules.slice(0, 5);
  return rules.filter(rule => ruleMatchesExtensions(rule.applyTo, fileExtensions));
}

export function rankRules(
  rules: RuleEntry[],
  fileExtensions: ReadonlySet<string>,
  taskTokens: string[],
): Array<{ entry: RuleEntry; score: number; reasons: string[] }> {
  return rules
    .map(rule => {
      let score = 0;
      const reasons: string[] = [];
      if (!rule.applyTo) {
        score += 2;
        reasons.push("global-rule");
      }
      const surface = fileExtensions.size === 0 || ruleMatchesExtensions(rule.applyTo, fileExtensions);
      if (surface) {
        score += 8;
        reasons.push("surface-match");
      }
      const lexical = keywordOverlap(`${rule.name} ${rule.description ?? ""}`, taskTokens);
      if (lexical > 0) {
        score += lexical * 2;
        reasons.push(`task-overlap:${lexical}`);
      }
      return { entry: rule, score, reasons };
    })
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.entry.name.localeCompare(right.entry.name));
}

export function rankWorkflow(
  workflows: WorkflowEntry[],
  taskTokens: string[],
  workflowHint?: string | null,
): { workflow: WorkflowEntry | null; ranked: RankedMatch | null } {
  const ranked = workflows
    .map(workflow => {
      const overlap = keywordOverlap(`${workflow.name} ${workflow.description ?? ""}`, taskTokens);
      let score = overlap >= 2 ? overlap * 3 : 0;
      const reasons = score > 0 ? ["task-overlap"] : [];
      if (workflowHint && workflow.name.toLowerCase().includes(workflowHint.toLowerCase())) {
        score += 12;
        reasons.push("explicit-workflow-hint");
      }
      return { workflow, score, reasons };
    })
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.workflow.name.localeCompare(right.workflow.name));
  const top = ranked[0] ?? null;
  return {
    workflow: top?.workflow ?? null,
    ranked: top ? { name: top.workflow.name, score: top.score, reasons: top.reasons } : null,
  };
}

export function resolveDependencies<T extends { name: string; dependencies?: string[] }>(allEntries: T[], initialSelection: T[]): T[] {
  const result = new Map<string, T>();
  const queue = [...initialSelection];
  while (queue.length > 0) {
    const entry = queue.shift();
    if (!entry || result.has(entry.name)) continue;
    result.set(entry.name, entry);
    for (const dependencyName of entry.dependencies ?? []) {
      const dependency = allEntries.find(candidate => candidate.name === dependencyName);
      if (dependency && !result.has(dependency.name)) queue.push(dependency);
    }
  }
  return [...result.values()];
}

export function trimToBudget<T extends { name: string; description: string }>(entries: T[], budget = MAX_INJECTION_CHARS): T[] {
  let total = 0;
  const trimmed: T[] = [];
  for (const entry of entries) {
    const size = entry.name.length + (entry.description?.length ?? 0) + 50;
    if (total + size > budget) break;
    total += size;
    trimmed.push(entry);
  }
  return trimmed;
}

/** Pure ranking shared by the server matcher and the mobile composer suggestions. */
export function matchSkillsForText(
  index: SkillsIndex,
  taskText: string,
  context: MatchContext = {},
): MatchedSkills {
  const skills = index.skills ?? [];
  const rules = index.rules ?? [];
  const workflows = index.workflows ?? [];
  const agents = index.agents ?? [];
  const text = [taskText, context.taskGoal, context.desiredOutcome].filter(Boolean).join(" ");
  const fileExtensions = new Set(context.fileExtensions ?? []);
  const taskTokens = tokenize(text);
  const findingTokens = tokenize((context.recentFindings ?? []).map(finding => finding.content).join(" "));
  const rankedRules = rankRules(rules, fileExtensions, taskTokens);
  const rankedSkills = rankEntries(skills, taskTokens, findingTokens, context.skillEffectiveness);
  const workflowResult = rankWorkflow(workflows, taskTokens, context.workflowHint);
  const rankedAgents = rankEntries(agents, taskTokens, findingTokens);
  const agentSkills: SkillEntry[] = [];
  for (const agent of rankedAgents) {
    for (const skillName of Array.isArray(agent.entry.skills) ? agent.entry.skills as string[] : []) {
      const skill = skills.find(candidate => candidate.name === skillName);
      if (skill) agentSkills.push(skill);
    }
  }
  const allSkills = resolveDependencies(skills, [...rankedSkills.map(entry => entry.entry), ...agentSkills]);
  const allRules = resolveDependencies(rules, rankedRules.map(entry => entry.entry));
  let remaining = MAX_INJECTION_CHARS;
  const trimmedRules = trimToBudget(allRules, remaining);
  remaining -= trimmedRules.reduce((sum, rule) => sum + rule.name.length + (rule.description?.length ?? 0) + 50, 0);
  const trimmedSkills = trimToBudget(allSkills, remaining);
  const orderedSkills = rankedSkills.map(entry => entry.entry.name);
  trimmedSkills.sort((left, right) => {
    const leftIndex = orderedSkills.indexOf(left.name);
    const rightIndex = orderedSkills.indexOf(right.name);
    return (leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex) - (rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex);
  });
  return {
    rules: trimmedRules,
    skills: trimmedSkills,
    workflow: workflowResult.workflow,
    agents: rankedAgents.map(entry => entry.entry),
    metadata: {
      fileExtensions: [...fileExtensions],
      rankedRules: rankedRules.slice(0, 10).map(entry => ({ name: entry.entry.name, score: entry.score, reasons: entry.reasons })),
      rankedSkills: rankedSkills.slice(0, 10).map(entry => ({ name: entry.entry.name, score: entry.score, reasons: entry.reasons })),
      rankedAgents: rankedAgents.slice(0, 10).map(entry => ({ name: entry.entry.name, score: entry.score, reasons: entry.reasons })),
      workflow: workflowResult.ranked,
    },
  };
}
