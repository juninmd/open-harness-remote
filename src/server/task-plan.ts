/** Pure backlog planning helpers adapted from the task-plan ideas: steps, nodes, waves and validation metadata. */

const MAX_PLAN_NODES = 5;

export interface PlanSource {
  title: string;
  description?: string;
  goal?: string;
  desiredOutcome?: string;
  plannerSpec?: string;
  maxCost?: number | null;
}

export interface TaskExecutionPlanNode {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  acceptanceCriteria: string[];
  tags: string[];
}

export interface TaskExecutionPlan {
  objective: string;
  summary: string;
  source: "heuristic";
  generatedAt: string;
  nodes: TaskExecutionPlanNode[];
}

function uniqueLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of lines) {
    const normalized = line.trim().replace(/\s+/g, " ");
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

export function extractCandidateSteps(task: PlanSource): string[] {
  const sources = [task.plannerSpec, task.goal, task.desiredOutcome, task.description]
    .filter((value): value is string => Boolean(value?.trim()))
    .join("\n");
  const bulletLines = Array.from(
    sources.matchAll(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+|\[[ xX]\]\s+)(.+)$/gm),
    match => match[1],
  );
  if (bulletLines.length > 0) return uniqueLines(bulletLines).slice(0, MAX_PLAN_NODES);
  const sentenceLines = sources
    .split(/(?<=[.!?])\s+|\n+/)
    .map(part => part.trim())
    .filter(part => part.length > 24);
  if (sentenceLines.length > 0) return uniqueLines(sentenceLines).slice(0, MAX_PLAN_NODES);
  return [
    `Clarify the scope and constraints for ${task.title}.`,
    `Implement the core changes required for ${task.title}.`,
    `Validate, review, and document the outcome for ${task.title}.`,
  ];
}

export function inferTaskType(text: string): string {
  const lower = text.toLowerCase();
  if (/(ui|ux|component|css|layout|screen|page|react|frontend)/.test(lower)) return "frontend";
  if (/(test|assert|coverage|vitest|integration|e2e)/.test(lower)) return "test";
  if (/(doc|readme|guide|changelog|spec|workflow)/.test(lower)) return "docs";
  if (/(infra|docker|deploy|pipeline|ci|kubernetes|terraform)/.test(lower)) return "infra";
  if (/(refactor|cleanup|simplify|restructure)/.test(lower)) return "refactor";
  if (/(bug|fix|regression|broken|failure|error)/.test(lower)) return "bugfix";
  if (/(chore|maintenance|upgrade|dependency|rename)/.test(lower)) return "chore";
  return "backend";
}

function inferAcceptanceCriteria(step: string): string[] {
  const criteria = [step];
  if (!/(test|validate|verify|review)/i.test(step)) {
    criteria.push("Validation artifacts and deterministic checks are attached.");
  }
  return criteria;
}

function isTerminalNode(step: string): boolean {
  return /(validate|verification|review|document|handoff|qa|test)/i.test(step);
}

function isPreparationNode(step: string): boolean {
  return /(clarify|analy[sz]e|prepare|audit|inspect|map|triage)/i.test(step);
}

export function buildPlanNodes(steps: string[]): TaskExecutionPlanNode[] {
  const effectiveSteps = steps.slice(0, MAX_PLAN_NODES);
  const preparationIds: string[] = [];
  const executionIds: string[] = [];
  return effectiveSteps.map((step, index) => {
    const id = `node-${index + 1}`;
    let dependsOn: string[] = [];
    if (isTerminalNode(step)) {
      dependsOn = executionIds.length > 0
        ? [...executionIds]
        : index > 0 ? [`node-${index}`] : [];
    } else if (isPreparationNode(step)) {
      dependsOn = preparationIds.length > 0 ? [preparationIds[preparationIds.length - 1]!] : [];
      preparationIds.push(id);
    } else if (preparationIds.length > 0) {
      dependsOn = [preparationIds[preparationIds.length - 1]!];
      executionIds.push(id);
    } else if (executionIds.length > 0) {
      dependsOn = [executionIds[executionIds.length - 1]!];
      executionIds.push(id);
    } else {
      executionIds.push(id);
    }
    return {
      id,
      title: step.length > 96 ? `${step.slice(0, 93).trimEnd()}...` : step,
      description: step,
      dependsOn,
      acceptanceCriteria: inferAcceptanceCriteria(step),
      tags: [inferTaskType(step), "planned"],
    };
  });
}

export function buildTaskExecutionPlan(task: PlanSource): TaskExecutionPlan {
  const steps = extractCandidateSteps(task);
  const nodes = buildPlanNodes(steps);
  return {
    objective: task.goal?.trim() || task.title,
    summary: `Execution plan for ${task.title} with ${nodes.length} delegated steps.`,
    source: "heuristic",
    generatedAt: new Date().toISOString(),
    nodes,
  };
}
