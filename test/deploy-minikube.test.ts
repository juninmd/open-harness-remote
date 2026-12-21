import { describe, expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url)).text();

describe("minikube homologation assets", () => {
  test("development manifest wires the manager, database and unauthenticated local access", async () => {
    const manifest = await read("deploy/minikube.yaml");
    expect(manifest).toContain("name: harness-system");
    expect(manifest).toContain("name: harness-sessions");
    expect(manifest).toContain("HARNESS_DEV_NO_AUTH");
    expect(manifest).toContain('value: "1"');
    expect(manifest).toContain("HARNESS_STORAGE_CLASS");
    expect(manifest).toContain("value: standard");
    expect(manifest).toContain("HARNESS_RUNNER_IMAGE");
    expect(manifest).toContain("ghcr.io/juninmd/open-harness-remote-runner:2.4.5-tools4");
    expect(manifest).toContain("HARNESS_ENABLE_TERMINAL");
    expect(manifest).toContain("DATABASE_URL");
  });

  test("offline mock provider exposes the OpenAI-compatible surface", async () => {
    const mock = await read("deploy/mock-llm.ts");
    expect(mock).toContain("/v1/models");
    expect(mock).toContain("/v1/chat/completions");
    expect(mock).toContain("[DONE]");
    expect(mock).toContain("tool_calls");
  });

  test("the mock provider manifest embeds the same script as deploy/mock-llm.ts", async () => {
    const [config] = Bun.YAML.parse(await read("deploy/mock-llm.yaml")) as any[];
    expect(config.data["server.ts"].trimEnd()).toBe((await read("deploy/mock-llm.ts")).trimEnd());
  });

  test("runner health checks use curl because the runner image has no wget", async () => {
    const source = await read("src/server/kubernetes.ts");
    expect(source).not.toContain("wget -qSO-");
    expect(source).toContain("curl -s -o /dev/null -w '%{http_code}'");
  });

  test("archive safety reuses the init-container askpass script", async () => {
    const source = await read("src/server/kubernetes.ts");
    expect(source).toContain("export GIT_ASKPASS=/session/home/github-askpass");
    expect(source).not.toContain("HARNESS_GIT_TOKEN");
  });

  test("permission replies use the OpenCode v2 decision field", async () => {
    const source = await read("src/server/opencode.ts");
    expect(source).toContain("{ decision: fields.reply }");
  });

  test("preview trusts the ingress forwarded protocol and keeps the public port", async () => {
    const source = await read("src/server/index.ts");
    expect(source).toContain("x-forwarded-proto");
    expect(source).toContain("externalOrigin");
    expect(source).toContain("portSuffix");
    const proxy = await read("deploy/minikube-proxy.ts");
    expect(proxy).toContain("x-forwarded-proto");
    expect(proxy).toContain("websocket:");
    expect(proxy).toContain("server.upgrade");
    expect(proxy).toContain("decompress: false");
  });

  test("development auth bypass is explicit and documented", async () => {
    const source = await read("src/server/index.ts");
    const env = await read(".env.example");
    expect(source).toContain('HARNESS_DEV_NO_AUTH === "1"');
    expect(source).toContain("local development mode is enabled");
    expect(source).toContain("HARNESS_API_TOKEN");
    expect(source).toContain("/auth/token");
    expect(env).toContain("HARNESS_DEV_NO_AUTH=1");
    expect(env).toContain("HARNESS_API_TOKEN=");
  });

  test("homologation uses an API token while production stays on GitHub OAuth", async () => {
    const manifest = await read("deploy/minikube.yaml");
    expect(manifest).toContain("HARNESS_API_TOKEN");
    expect(manifest).toContain("local-homologation-token-");
    const production = await read("deploy/kubernetes.yaml");
    expect(production).not.toContain("HARNESS_API_TOKEN");
    expect(production).not.toContain("HARNESS_DEV_NO_AUTH");
  });
});
