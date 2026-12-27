import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kubernetes } from "../src/server/kubernetes";

test("delivers the variables straight to OpenCode, even when the account uses a proxy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-env-"));
  writeFileSync(join(dir, "password"), "senha-do-servidor\n");
  const proxied: string[] = [];
  const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => { proxied.push(request.url); return new Response(null, { status: 204 }); } });
  let received: { authorization: string | null; variables: Record<string, string> } | undefined;
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      received = { authorization: request.headers.get("authorization"), ...await request.json() as { variables: Record<string, string> } };
      return new Response(null, { status: 204 });
    },
  });
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  try {
    const kube = new Kubernetes("ns");
    // Runs the real script; only the paths of the pod are replaced.
    const kubectl = async (args: string[], input = "") => {
      const command = args.slice(args.indexOf("--") + 1).map(part => part
        .replaceAll("/run/harness-auth/server-password", join(dir, "password"))
        .replaceAll("http://127.0.0.1:4096", `http://127.0.0.1:${server.port}`));
      const child = Bun.spawn(command, {
        stdin: new Blob([input]), stdout: "pipe", stderr: "inherit",
        env: { PATH: process.env.PATH!, HTTP_PROXY: proxyUrl, http_proxy: proxyUrl },
      });
      return await new Response(child.stdout).text();
    };
    Object.assign(kube, { kubectl, getPod: async () => ({ uid: "pod-1", ready: true, terminating: false }) });
    await kube.setConversationEnvironment("11111111-2222-4333-8444-555555555555", "pod-1", { API_KEY: "linha \"um\"\nlinha dois" });
    expect(proxied).toEqual([]);
    expect(received?.authorization).toBe(`Basic ${btoa("opencode:senha-do-servidor")}`);
    // The commands of the agent keep the proxy the person configured.
    expect(received?.variables).toMatchObject({ API_KEY: "linha \"um\"\nlinha dois", HTTP_PROXY: proxyUrl });
  } finally {
    await server.stop(true);
    await proxy.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
