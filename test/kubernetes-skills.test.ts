import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";
import { SKILL_CLONE_SCRIPT } from "../src/server/skill-sources";

async function podFor(env: Record<string, string>) {
  const created: any[] = [];
  const kube = new Kubernetes("harness-test") as any;
  kube.kubectl = async (args: string[], body?: any) => { if (args[0] === "create" && body) created.push(body); return ""; };
  await kube.createPod(crypto.randomUUID(), { env });
  return { pod: created.find(item => item.kind === "Pod"), secrets: created.filter(item => item.kind === "Secret") };
}

test("pod gets a bounded skills init container before the workspace one, and the repo list stays out of runtime secrets", async () => {
  const { pod, secrets } = await podFor({ HARNESS_SKILL_REPOS: "acme__skills https://github.com/acme/skills.git", OPENCODE_API_KEY: "k" });
  const names = pod.spec.initContainers.map((container: any) => container.name);
  expect(names).toEqual(["skills", "workspace"]);
  const skills = pod.spec.initContainers[0];
  expect(skills.args).toEqual([SKILL_CLONE_SCRIPT]);
  expect(skills.env).toEqual([{ name: "HARNESS_SKILL_REPOS", value: "acme__skills https://github.com/acme/skills.git" }]);
  expect(skills.resources.limits.memory).toBe("512Mi");
  expect(secrets.some(secret => Object.keys(secret.stringData ?? {}).includes("HARNESS_SKILL_REPOS"))).toBe(false);
});

test("pods without skill repositories keep the single workspace init container", async () => {
  const { pod } = await podFor({ OPENCODE_API_KEY: "k" });
  expect(pod.spec.initContainers.map((container: any) => container.name)).toEqual(["workspace"]);
});
