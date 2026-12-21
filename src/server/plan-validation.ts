import { extractJsonObject, type LlmFn } from "./llm";
import { SessionError } from "./sessions";

export interface GeneratedTask {
  title?: string;
  description?: string;
  category?: string;
  priority?: string;
  acceptanceCriteria?: string[];
  relevantFiles?: string[];
  order?: number;
  dependsOn?: number[];
  verifyCommand?: string;
  doneCriteria?: string;
}

export interface ValidationFinding {
  dimension: string;
  severity: "low" | "medium" | "high";
  description: string;
  suggestion: string;
  issueOrder?: number;
}

export interface PlanValidationResult {
  passed: boolean;
  findings: ValidationFinding[];
  refinedIssues?: GeneratedTask[];
}

/** Kahn's algorithm. Null when the graph is a DAG, else cycle descriptions. */
export function detectDependencyCycles(tasks: GeneratedTask[]): string[] | null {
  const nodes = tasks.filter(task => typeof task.order === "number");
  const adjacency = new Map<number, number[]>();
  const indegree = new Map<number, number>();
  for (const task of nodes) {
    adjacency.set(task.order as number, []);
    indegree.set(task.order as number, 0);
  }
  for (const task of nodes) {
    for (const dependency of task.dependsOn ?? []) {
      if (!adjacency.has(dependency)) continue;
      adjacency.get(dependency)?.push(task.order as number);
      indegree.set(task.order as number, (indegree.get(task.order as number) ?? 0) + 1);
    }
  }
  const queue = [...indegree].filter(([, degree]) => degree === 0).map(([order]) => order);
  const sorted = new Set<number>();
  while (queue.length) {
    const node = queue.shift() as number;
    sorted.add(node);
    for (const next of adjacency.get(node) ?? []) {
      const degree = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, degree);
      if (degree === 0) queue.push(next);
    }
  }
  if (sorted.size === nodes.length) return null;
  const cycle = nodes
    .filter(task => !sorted.has(task.order as number))
    .map(task => `#${task.order} "${task.title ?? ""}"`);
  return [`Circular dependency involving: ${cycle.join(" -> ")}`];
}

/** Groups tasks into waves; tasks in one wave can run in parallel. */
export function buildExecutionWaves(tasks: GeneratedTask[]): GeneratedTask[][] {
  const byOrder = new Map<number, GeneratedTask>();
  const remaining = new Map<number, Set<number>>();
  for (const task of tasks) {
    if (typeof task.order !== "number") continue;
    byOrder.set(task.order, task);
    remaining.set(task.order, new Set(task.dependsOn ?? []));
  }
  const waves: number[][] = [];
  while (remaining.size > 0) {
    const wave = [...remaining]
      .filter(([, dependencies]) => dependencies.size === 0)
      .map(([order]) => order)
      .sort((a, b) => a - b);
    if (wave.length === 0) {
      waves.push([...remaining.keys()].sort((a, b) => a - b));
      break;
    }
    waves.push(wave);
    for (const order of wave) remaining.delete(order);
    for (const dependencies of remaining.values()) for (const order of wave) dependencies.delete(order);
  }
  return waves.map(wave => wave.map(order => byOrder.get(order) as GeneratedTask));
}

/** Files touched by 2+ tasks (merge-conflict risk). */
export function detectFileOverlaps(tasks: GeneratedTask[]): Array<{ file: string; issues: number[] }> {
  const map = new Map<string, number[]>();
  for (const task of tasks) {
    if (typeof task.order !== "number") continue;
    for (const file of task.relevantFiles ?? []) map.set(file, [...(map.get(file) ?? []), task.order]);
  }
  return [...map].filter(([, orders]) => orders.length >= 2).map(([file, issues]) => ({ file, issues }));
}

/** Deterministic checks (no LLM): cycles, overlaps, missing verification. */
export function staticPlanFindings(tasks: GeneratedTask[]): ValidationFinding[] {
  const out: ValidationFinding[] = [];
  const cycles = detectDependencyCycles(tasks);
  if (cycles) {
    out.push({
      dimension: "dependency_correctness",
      severity: "high",
      description: cycles[0] as string,
      suggestion: "Break the cycle.",
    });
  }
  for (const overlap of detectFileOverlaps(tasks)) {
    out.push({
      dimension: "file_scope",
      severity: "medium",
      description: `${overlap.file} is touched by tasks ${overlap.issues.join(", ")}`,
      suggestion: "Serialize these tasks with dependsOn.",
    });
  }
  for (const task of tasks) {
    if (!task.verifyCommand && !task.doneCriteria && !task.acceptanceCriteria?.length) {
      out.push({
        dimension: "verification",
        severity: "low",
        description: `Task #${task.order} "${task.title}" has no verification`,
        suggestion: "Add acceptance criteria or a verify command.",
        issueOrder: task.order,
      });
    }
  }
  return out;
}

export function buildPlanValidationPrompt(
  goal: string,
  issues: GeneratedTask[],
  contextMd?: string | null,
): string {
  const block = issues
    .map(issue => {
      const parts = [
        issue.dependsOn?.length ? `depends on: ${issue.dependsOn.join(", ")}` : "",
        issue.relevantFiles?.length ? `files: ${issue.relevantFiles.join(", ")}` : "",
        issue.acceptanceCriteria?.length ? `criteria: ${issue.acceptanceCriteria.join("; ")}` : "",
        issue.verifyCommand ? `verify: ${issue.verifyCommand}` : "",
      ].filter(Boolean);
      return `${issue.order}. ${issue.title}${parts.length ? `\n  ${parts.join("\n  ")}` : ""}`;
    })
    .join("\n\n");
  return `You are a plan quality validator. Evaluate whether the plan is well-structured and complete. Do NOT modify files or run commands. Answer in the language of the goal.

## Goal
${goal}
${contextMd ? `\n## Context\n${contextMd}\n` : ""}
## Plan
${block}

## Dimensions
requirement_coverage, task_atomicity, dependency_correctness, file_scope, verification, gap_detection.

Respond with ONLY JSON:
{"passed":true,"findings":[{"dimension":"gap_detection","severity":"low|medium|high","description":"...","suggestion":"..."}],"refinedPlan":null}
Set "passed" false ONLY for high-severity findings; then include "refinedPlan":{"issues":[...]}.`;
}

function refine(parsed: Record<string, unknown>): GeneratedTask[] | undefined {
  const refinedPlan = parsed.refinedPlan && typeof parsed.refinedPlan === "object"
    ? parsed.refinedPlan as Record<string, unknown> : undefined;
  const issues = refinedPlan?.issues;
  if (!Array.isArray(issues)) return undefined;
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return issues
    .filter((issue): issue is Record<string, unknown> => Boolean(issue) && typeof issue === "object" && typeof (issue as Record<string, unknown>).title === "string")
    .map((issue, index) => ({
      title: String(issue.title),
      description: typeof issue.description === "string" ? issue.description : "",
      category: typeof issue.category === "string" ? issue.category : "feature",
      priority: typeof issue.priority === "string" ? issue.priority : "media",
      acceptanceCriteria: strings(issue.acceptanceCriteria),
      relevantFiles: strings(issue.relevantFiles),
      order: typeof issue.order === "number" ? issue.order : index + 1,
      dependsOn: Array.isArray(issue.dependsOn)
        ? issue.dependsOn.filter((dependency): dependency is number => typeof dependency === "number")
        : [],
      verifyCommand: typeof issue.verifyCommand === "string" ? issue.verifyCommand : undefined,
      doneCriteria: typeof issue.doneCriteria === "string" ? issue.doneCriteria : undefined,
    }));
}

export function parsePlanValidationResponse(output: string): PlanValidationResult | null {
  const parsed = extractJsonObject<Record<string, unknown>>(output, "findings");
  if (!parsed || !Array.isArray(parsed.findings)) return null;
  const findings = parsed.findings as ValidationFinding[];
  const high = findings.some(finding => finding?.severity === "high");
  return {
    passed: high ? false : parsed.passed !== false,
    findings,
    refinedIssues: refine(parsed),
  };
}

/** Static checks first; LLM review is best-effort (skipped when no LLM is configured). */
export async function validatePlan(
  goal: string,
  tasks: GeneratedTask[],
  contextMd?: string | null,
  llm?: LlmFn,
): Promise<PlanValidationResult> {
  const findings = staticPlanFindings(tasks);
  const output = llm
    ? await llm(buildPlanValidationPrompt(goal, tasks, contextMd), "You return JSON plan validation results.")
    : undefined;
  const parsed = output ? parsePlanValidationResponse(output) : null;
  const all = [...findings, ...(parsed?.findings ?? [])];
  const passed = !all.some(finding => finding.severity === "high") && (parsed?.passed ?? true);
  return { passed, findings: all, refinedIssues: parsed?.refinedIssues };
}

const MAX_PLAN_TASKS = 200;

export function parsePlanValidationRequest(input: unknown): {
  goal: string;
  tasks: GeneratedTask[];
  context?: string;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new SessionError(400, "Dados de validação de plano inválidos.");
  }
  const body = input as Record<string, unknown>;
  const goal = typeof body.goal === "string" ? body.goal.trim() : "";
  if (!goal || goal.length > 2000) throw new SessionError(400, "Informe um objetivo de até 2000 caracteres.");
  if (!Array.isArray(body.tasks) || body.tasks.length < 1 || body.tasks.length > MAX_PLAN_TASKS) {
    throw new SessionError(400, "Informe entre 1 e 200 tarefas no plano.");
  }
  const tasks: GeneratedTask[] = body.tasks.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SessionError(400, `Tarefa #${index + 1} inválida.`);
    const task = raw as Record<string, unknown>;
    const title = typeof task.title === "string" ? task.title.trim() : "";
    if (!title || title.length > 300) throw new SessionError(400, `Tarefa #${index + 1}: informe um título de até 300 caracteres.`);
    if (!Number.isInteger(task.order)) throw new SessionError(400, `Tarefa #${index + 1}: informe um order inteiro.`);
    const strings = (value: unknown) => {
      if (value === undefined) return undefined;
      if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
        throw new SessionError(400, `Tarefa #${index + 1}: listas devem conter apenas texto.`);
      }
      return value as string[];
    };
    let dependsOn: number[] | undefined;
    if (task.dependsOn !== undefined) {
      if (!Array.isArray(task.dependsOn) || task.dependsOn.some(item => !Number.isInteger(item))) {
        throw new SessionError(400, `Tarefa #${index + 1}: dependsOn deve conter inteiros.`);
      }
      dependsOn = task.dependsOn as number[];
    }
    const text = (value: unknown) => value === undefined ? undefined : typeof value === "string" ? value : undefined;
    return {
      title,
      description: text(task.description),
      category: text(task.category),
      priority: text(task.priority),
      acceptanceCriteria: strings(task.acceptanceCriteria),
      relevantFiles: strings(task.relevantFiles),
      order: task.order as number,
      dependsOn,
      verifyCommand: text(task.verifyCommand),
      doneCriteria: text(task.doneCriteria),
    };
  });
  const context = body.context === undefined ? undefined : typeof body.context === "string" ? body.context : undefined;
  if (context && context.length > 20_000) throw new SessionError(400, "O contexto do plano excede 20 mil caracteres.");
  return { goal, tasks, context };
}
