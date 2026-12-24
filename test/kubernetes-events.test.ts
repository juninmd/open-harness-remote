import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";

type FakeProcess = {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill: () => void;
};

function withFakeSpawn(
  factory: (signal?: AbortSignal) => FakeProcess,
  run: (kube: Kubernetes, id: string, uid: string) => Promise<void>,
) {
  return async () => {
    const original = Bun.spawn;
    (Bun as unknown as { spawn: typeof Bun.spawn }).spawn = ((_command: string[], options?: { signal?: AbortSignal }) => factory(options?.signal)) as unknown as typeof Bun.spawn;
    const kube = new Kubernetes("harness-test") as any;
    const uid = "pod-uid-1";
    const id = crypto.randomUUID();
    kube.getPod = async () => ({ ready: true, terminating: false, uid });
    kube.executorProxyPasswords.set(`${id}:${uid}`, "proxy-password");
    try {
      await run(kube, id, uid);
    } finally {
      (Bun as unknown as { spawn: typeof Bun.spawn }).spawn = original;
    }
  };
}

let cancelledKills = 0;

test("cancelling the event stream kills the child process without surfacing an error", withFakeSpawn(() => {
  let finish!: (code: number) => void;
  const exited = new Promise<number>(resolve => { finish = resolve; });
  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"ok":true}\n\n'));
    },
    cancel() {
      finish(143);
    },
  });
  return {
    stdout,
    exited,
    kill() {
      cancelledKills += 1;
      finish(143);
    },
  };
}, async (kube, id, uid) => {
  cancelledKills = 0;
  const stream = await kube.openCodeEvents(id, uid);
  const reader = stream.getReader();
  const first = await reader.read();
  expect(first.done).toBe(false);
  expect(new TextDecoder().decode(first.value)).toContain('"ok":true');
  await expect(reader.cancel()).resolves.toBeUndefined();
  expect(cancelledKills).toBe(1);
}));

test("an abort signal closes the event stream quietly instead of rejecting", withFakeSpawn(signal => {
  let finish!: (code: number) => void;
  const exited = new Promise<number>(resolve => { finish = resolve; });
  let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      stdoutController = controller;
      signal?.addEventListener("abort", () => {
        try { stdoutController.close(); } catch {}
        finish(143);
      }, { once: true });
    },
  });
  return { stdout, exited, kill() { finish(143); } };
}, async (kube, id, uid) => {
  const controller = new AbortController();
  const stream = await kube.openCodeEvents(id, uid, controller.signal);
  const reader = stream.getReader();
  controller.abort();
  await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
}));

test("a non-zero exit without cancellation still errors the stream", withFakeSpawn(() => ({
  stdout: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }),
  exited: Promise.resolve(2),
  kill() {},
}), async (kube, id, uid) => {
  const stream = await kube.openCodeEvents(id, uid);
  const reader = stream.getReader();
  await expect(reader.read()).rejects.toThrow("OpenCode event stream ended");
}));
