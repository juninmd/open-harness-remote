import { expect, test } from "bun:test";

test("the proxy process handles SIGTERM itself, because PID 1 has no default action for it", async () => {
  const child = Bun.spawn([Bun.argv[0], "prototypes/opencode/conversation-proxy.ts"], {
    cwd: new URL("../", import.meta.url).pathname,
    stdout: "pipe", stderr: "ignore",
    env: {
      ...process.env, HARNESS_PROXY_PORT: "14191", HARNESS_OPENCODE_UPSTREAM: "http://127.0.0.1:9",
      HARNESS_OPENCODE_UPSTREAM_PASSWORD: "x".repeat(32), HARNESS_OPENCODE_SESSION: "ses_own", HARNESS_PROXY_PASSWORD: "y".repeat(32),
    },
  });
  await child.stdout.getReader().read();
  child.kill("SIGTERM");
  // Exit code 0 means the handler ran; the default action would report a signal.
  expect(await child.exited).toBe(0);
  expect(child.signalCode).toBeNull();
});
