import { expect, test } from "bun:test";
import { Glob } from "bun";

const root = new URL("../", import.meta.url).pathname;
const text = (path: string) => Bun.file(root + path).text();

test(".env.example documents every setting the manager reads", async () => {
  const example = await text(".env.example");
  const names = new Set<string>();
  for await (const path of new Glob("src/server/**/*.ts").scan(root)) {
    const source = await text(path);
    for (const match of source.matchAll(/\benv\.(HARNESS_[A-Z0-9_]+)|\b(?:positiveInterval|nonNegativeInteger|cpu|memory|read)\("(HARNESS_[A-Z0-9_]+)"/g)) {
      names.add(match[1] ?? match[2]!);
    }
  }
  // Values the manager writes into the pod environment, never settings of the installation.
  const internal = new Set([
    "HARNESS_DEFAULT_BRANCH", "HARNESS_GITHUB_TOKEN", "HARNESS_GITLAB_TOKEN", "HARNESS_GLOBAL_INSTRUCTIONS",
    "HARNESS_HOOK_PLUGIN_CONTENT", "HARNESS_REPOSITORY_URL", "HARNESS_SKILL_REPOS", "HARNESS_WORK_BRANCH",
  ]);
  expect(names.size).toBeGreaterThan(30);
  expect([...names].filter(name => !internal.has(name) && !new RegExp(`\\b${name}=`).test(example)).sort()).toEqual([]);
});

test("manifests, clients and docs carry example hosts and accounts only", async () => {
  const files = ["deploy/kubernetes.yaml", "deploy/minikube.yaml", ".env.example", "README.md", "src/shared/desktop-config.ts", "src-tauri/tauri.conf.json", "src-tauri/src/config.rs"];
  const allowed = /^(?:([a-z0-9*-]+\.)*example\.com|127\.0\.0\.1(?:\.nip\.io)?|localhost|vibe\.127\.0\.0\.1\.nip\.io|[a-z0-9.-]+\.svc(?:\.cluster\.local)?|(?:[a-z0-9-]+\.)*(?:github\.com|ghcr\.io|opencode\.ai|img\.shields\.io|tauri\.app|kubernetes\.io))$/;
  for (const file of files) {
    const source = (await text(file)).split("#[cfg(test)]")[0]!;
    const hosts = [...source.matchAll(/https?:\/\/([a-z0-9*.-]+)/gi)].map(match => match[1]!.replace(/\.$/, ""));
    expect(hosts.filter(host => !allowed.test(host)), file).toEqual([]);
  }
  const manifest = await text("deploy/kubernetes.yaml");
  for (const match of manifest.matchAll(/github:(\d+)/g)) expect(match[1]).toBe("123456");
});
