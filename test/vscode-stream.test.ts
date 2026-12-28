import { expect, test } from "bun:test";
import { VsCodeService } from "../src/server/vscode";
import { VsCodeProxy } from "../src/server/vscode-proxy";

function serviceFor(port: number) {
  return new VsCodeService({
    async ensureVsCode() { return { host: "127.0.0.1", port }; },
    async stopVsCode() {},
  });
}

test("streams a long response after the upstream header timeout is cleared", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      const body = new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode("first"));
          await Bun.sleep(180);
          controller.enqueue(new TextEncoder().encode("second"));
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/plain" } });
    },
  });
  try {
    const service = serviceFor(upstream.port!);
    const proxy = new VsCodeProxy(service, 80);
    await service.ensure({ id: "s1", pod_uid: "pod-1" });
    const response = await proxy.handleRequest(new Request("https://app.test/vscode/s1/stream"), "s1", () => false);
    expect(response?.status).toBe(200);
    expect(await response!.text()).toBe("firstsecond");
  } finally {
    upstream.stop(true);
  }
});

test("still returns 502 when headers exceed the upstream timeout", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      await Bun.sleep(160);
      return new Response("late");
    },
  });
  try {
    const service = serviceFor(upstream.port!);
    const proxy = new VsCodeProxy(service, 40);
    await service.ensure({ id: "s1", pod_uid: "pod-1" });
    const response = await proxy.handleRequest(new Request("https://app.test/vscode/s1/slow"), "s1", () => false);
    expect(response?.status).toBe(502);
  } finally {
    upstream.stop(true);
  }
});
