import { describe, expect, test } from "bun:test";
import {
  buildExecutionWaves,
  buildPlanValidationPrompt,
  detectDependencyCycles,
  detectFileOverlaps,
  parsePlanValidationRequest,
  parsePlanValidationResponse,
  staticPlanFindings,
  validatePlan,
  type GeneratedTask,
} from "../src/server/plan-validation";
import { buildPlanNodes, buildTaskExecutionPlan, extractCandidateSteps, inferTaskType } from "../src/server/task-plan";
import { expandShortDescription } from "../src/server/planner";
import { createOpenAiCompatibleLlm, extractJsonObject } from "../src/server/llm";

const tasks: GeneratedTask[] = [
  { order: 1, title: "A", relevantFiles: ["x.ts"], dependsOn: [] },
  { order: 2, title: "B", relevantFiles: ["x.ts"], dependsOn: [1] },
  { order: 3, title: "C", dependsOn: [1] },
];

describe("plan validation", () => {
  test("detects cycles with Kahn's algorithm", () => {
    expect(detectDependencyCycles(tasks)).toBeNull();
    const cyclic = [
      { order: 1, title: "A", dependsOn: [2] },
      { order: 2, title: "B", dependsOn: [1] },
    ];
    expect(detectDependencyCycles(cyclic)?.[0]).toContain("Circular dependency");
    expect(detectDependencyCycles(cyclic)?.[0]).toContain("#1");
    expect(detectDependencyCycles(cyclic)?.[0]).toContain("#2");
  });

  test("groups tasks into parallel execution waves", () => {
    expect(buildExecutionWaves(tasks).map(wave => wave.map(task => task.order))).toEqual([[1], [2, 3]]);
    expect(buildExecutionWaves([{ order: 4, title: "D" }, { order: 2, title: "B" }]).map(wave => wave.map(t => t.order)))
      .toEqual([[2, 4]]);
  });

  test("detects file overlaps across tasks", () => {
    expect(detectFileOverlaps(tasks)).toEqual([{ file: "x.ts", issues: [1, 2] }]);
    expect(detectFileOverlaps([{ order: 1, title: "A", relevantFiles: ["a"] }])).toEqual([]);
  });

  test("static findings cover cycles, overlaps and missing verification", () => {
    const findings = staticPlanFindings([
      { order: 1, title: "A", relevantFiles: ["x.ts"], dependsOn: [2] },
      { order: 2, title: "B", relevantFiles: ["x.ts"], dependsOn: [1] },
      { order: 3, title: "C" },
    ]);
    expect(findings.map(finding => finding.dimension)).toEqual(["dependency_correctness", "file_scope", "verification", "verification", "verification"]);
    expect(findings.find(finding => finding.dimension === "verification")).toMatchObject({ issueOrder: 1, severity: "low" });
    expect(staticPlanFindings([{ order: 1, title: "A", doneCriteria: "ok" }])).toEqual([]);
    expect(staticPlanFindings([{ order: 1, title: "A", verifyCommand: "bun test" }])).toEqual([]);
    expect(staticPlanFindings([{ order: 1, title: "A", acceptanceCriteria: ["works"] }])).toEqual([]);
  });

  test("parses LLM validation responses and forces failure on high severity findings", () => {
    const high = parsePlanValidationResponse(
      'prefix ```json\n{"passed":true,"findings":[{"dimension":"gap_detection","severity":"high","description":"d","suggestion":"s"}]}\n``` suffix',
    );
    expect(high?.passed).toBe(false);
    expect(high?.findings).toHaveLength(1);
    const low = parsePlanValidationResponse('{"passed":true,"findings":[{"dimension":"x","severity":"low","description":"d","suggestion":"s"}]}');
    expect(low?.passed).toBe(true);
    const refined = parsePlanValidationResponse('{"passed":false,"findings":[],"refinedPlan":{"issues":[{"title":"Refined","order":1,"dependsOn":[2,"x"],"acceptanceCriteria":["a",1],"relevantFiles":["f.ts"],"verifyCommand":"bun test"}]}}');
    expect(refined?.refinedIssues).toEqual([
      { title: "Refined", description: "", category: "feature", priority: "media", acceptanceCriteria: ["a"], relevantFiles: ["f.ts"], order: 1, dependsOn: [2], verifyCommand: "bun test", doneCriteria: undefined },
    ]);
    expect(parsePlanValidationResponse("not json")).toBeNull();
    expect(parsePlanValidationResponse('{"findings":"nope"}')).toBeNull();
  });

  test("validatePlan combines deterministic findings with injected LLM output", async () => {
    const cyclic = [
      { order: 1, title: "A", dependsOn: [2] },
      { order: 2, title: "B", dependsOn: [1] },
    ];
    expect((await validatePlan("g", cyclic, null, undefined)).passed).toBe(false);
    expect((await validatePlan("g", [{ order: 1, title: "A", doneCriteria: "x" }], null, undefined)).passed).toBe(true);
    const llm = async () => '{"passed":false,"findings":[{"dimension":"gap_detection","severity":"high","description":"missing","suggestion":"add"}]}';
    const result = await validatePlan("g", [{ order: 1, title: "A", doneCriteria: "x" }], "ctx", llm);
    expect(result.passed).toBe(false);
    expect(result.findings[0]!.description).toBe("missing");
    expect(buildPlanValidationPrompt("g", tasks, "ctx")).toContain("## Context\nctx");
  });

  test("validates plan request payloads with pt-BR errors and bounds", () => {
    expect(parsePlanValidationRequest({
      goal: "  Ship it ",
      tasks: [{ title: " A ", order: 1, dependsOn: [2], acceptanceCriteria: ["ok"], relevantFiles: ["a.ts"], verifyCommand: "bun test" }],
      context: "ctx",
    })).toEqual({
      goal: "Ship it",
      context: "ctx",
      tasks: [{ title: "A", description: undefined, category: undefined, priority: undefined, acceptanceCriteria: ["ok"], relevantFiles: ["a.ts"], order: 1, dependsOn: [2], verifyCommand: "bun test", doneCriteria: undefined }],
    });
    const bads: unknown[] = [
      null, [], {}, { goal: "", tasks: [{ title: "A", order: 1 }] }, { goal: "g", tasks: [] },
      { goal: "g", tasks: [{ title: "", order: 1 }] }, { goal: "g", tasks: [{ title: "A", order: 1.5 }] },
      { goal: "g", tasks: [{ title: "A", order: 1, dependsOn: ["x"] }] },
      { goal: "g", tasks: [{ title: "A", order: 1, relevantFiles: "x" }] },
      { goal: "g", tasks: Array.from({ length: 201 }, (_, i) => ({ title: `T${i}`, order: i })) },
    ];
    for (const bad of bads) expect(() => parsePlanValidationRequest(bad)).toThrow();
  });
});

describe("backlog task plan", () => {
  test("extracts bullet steps, sentence steps and fallback steps", () => {
    expect(extractCandidateSteps({ title: "T", description: "- Do step 1\n* Do step 2\n1. Do step 3\n[x] Do step 4\n- [ ] Do step 5" })).toEqual([
      "Do step 1", "Do step 2", "Do step 3", "Do step 4", "Do step 5",
    ]);
    expect(extractCandidateSteps({ title: "T", description: "This is a long sentence that should become a step. This is another long sentence that should become a step." })).toHaveLength(2);
    expect(extractCandidateSteps({ title: "Title", description: "Short" })).toEqual([
      "Clarify the scope and constraints for Title.",
      "Implement the core changes required for Title.",
      "Validate, review, and document the outcome for Title.",
    ]);
    expect(extractCandidateSteps({ title: "T", description: "a\nb\nc\nd\ne\nf" })).toHaveLength(3);
  });

  test("infers task types by keyword", () => {
    expect(inferTaskType("update ui")).toBe("frontend");
    expect(inferTaskType("add coverage")).toBe("test");
    expect(inferTaskType("update doc")).toBe("docs");
    expect(inferTaskType("setup infra")).toBe("infra");
    expect(inferTaskType("cleanup code")).toBe("refactor");
    expect(inferTaskType("fix bug")).toBe("bugfix");
    expect(inferTaskType("upgrade dep")).toBe("chore");
    expect(inferTaskType("add generic logic")).toBe("backend");
  });

  test("builds nodes with preparation, execution and verification dependencies", () => {
    expect(buildPlanNodes(["Analyze scope", "Implement it", "Validate changes"]).map(node => node.dependsOn)).toEqual([
      [], ["node-1"], ["node-2"],
    ]);
    expect(buildPlanNodes(["Analyze it", "Analyze more", "Do A", "Do B", "Verify"]).map(node => node.dependsOn)).toEqual([
      [], ["node-1"], ["node-2"], ["node-2"], ["node-2"],
    ]);
    const plan = buildTaskExecutionPlan({ title: "T", description: "- Build UI\n- Validate" });
    expect(plan.source).toBe("heuristic");
    expect(plan.nodes).toHaveLength(2);
    expect(plan.nodes[0]!.tags).toContain("frontend");
    expect(plan.nodes[0]!.title.length).toBeLessThanOrEqual(96);
  });
});

describe("planner and LLM helpers", () => {
  test("expands only short descriptions and fails soft on LLM errors", async () => {
    const calls: { prompt: string; system?: string }[] = [];
    const llm = async (prompt: string, system?: string) => {
      calls.push({ prompt, system });
      return "  # Spec\nDeliver X  ";
    };
    expect(await expandShortDescription("T", "Short", llm)).toBe("# Spec\nDeliver X");
    expect(calls[0]!.prompt).toContain("Task: T\n\nContext: Short");
    expect(calls[0]!.system).toContain("product specification writer");
    expect(await expandShortDescription("T", "A".repeat(250), llm)).toBeNull();
    expect(await expandShortDescription("T", "   ", llm)).toBe("# Spec\nDeliver X");
    expect(await expandShortDescription("T", "short", undefined)).toBeNull();
    expect(await expandShortDescription("T", "short", async () => "   ")).toBeNull();
    expect(await expandShortDescription("T", "short", async () => { throw new Error("offline"); })).toBeNull();
  });

  test("extracts the first JSON object containing the desired key", () => {
    expect(extractJsonObject('```json\n{"criteria":[]}\n```', "criteria")).toEqual({ criteria: [] });
    expect(extractJsonObject('text {"a":1,"besides":"x"} tail', "besides")).toEqual({ a: 1, besides: "x" });
    expect(extractJsonObject('{"other":1}', "criteria")).toBeNull();
    expect(extractJsonObject("not json", "x")).toBeNull();
  });

  test("OpenAI-compatible LLM helper posts to /v1/chat/completions and fails soft", async () => {
    const calls: RequestInit[] = [];
    const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {});
      return Response.json({ choices: [{ message: { content: "result" } }] });
    }) as unknown as typeof fetch;
    const llm = createOpenAiCompatibleLlm({ baseUrl: "https://llm.example.test/v1/", headers: { Authorization: "Bearer secret" }, model: "gpt", request: fake });
    expect(await llm("hello", "system")).toBe("result");
    expect(new Headers(calls[0]!.headers).get("Authorization")).toBe("Bearer secret");
    expect(JSON.parse(String(calls[0]!.body))).toMatchObject({
      model: "gpt",
      messages: [{ role: "system", content: "system" }, { role: "user", content: "hello" }],
    });
    const failing = createOpenAiCompatibleLlm({
      baseUrl: "https://llm.example.test", headers: {}, model: "m",
      request: (async () => new Response("", { status: 500 })) as unknown as typeof fetch,
    });
    expect(await failing("x")).toBeUndefined();
    const offline = createOpenAiCompatibleLlm({
      baseUrl: "https://llm.example.test", headers: {}, model: "m",
      request: (async () => { throw new Error("offline"); }) as unknown as typeof fetch,
    });
    expect(await offline("x")).toBeUndefined();
  });
});
