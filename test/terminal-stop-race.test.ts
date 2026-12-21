import { expect, test } from "bun:test";
import { TerminalSessionService, type TerminalStarter } from "../src/server/terminal-sessions";

function fakeProcess(killed: string[], id: string) {
  return {
    stdin: undefined,
    stdout: undefined,
    exited: new Promise<number>(() => {}),
    kill() { killed.push(id); },
  } as unknown as Awaited<ReturnType<TerminalStarter>>;
}

test("stopping a terminal while it is starting kills the process when it arrives", async () => {
  const gate = Promise.withResolvers<void>();
  const killed: string[] = [];
  const start: TerminalStarter = async (id) => {
    await gate.promise;
    return fakeProcess(killed, id);
  };
  const service = new TerminalSessionService(start);
  const attaching = service.attach("s1", "uid-1", "shell", 80, 24, "Shell", { send: () => 1, close: () => {} });
  await Promise.resolve();
  expect(service.stop("s1", "shell", { code: 1000, reason: "Encerrado." })).toBe(true);
  gate.resolve();
  await expect(attaching).rejects.toThrow("encerrou");
  expect(killed).toEqual(["s1"]);
  expect(service.isOpen("s1", "shell")).toBe(false);
});

test("stopAll cancels pending terminals without poisoning the next attach", async () => {
  const first = Promise.withResolvers<void>();
  const killed: string[] = [];
  let launches = 0;
  const start: TerminalStarter = async (id) => {
    launches++;
    if (launches === 1) await first.promise;
    return fakeProcess(killed, `${id}-${launches}`);
  };
  const service = new TerminalSessionService(start);
  const attaching = service.attach("s1", "uid-1", "shell", 80, 24, "Shell", { send: () => 1, close: () => {} });
  await Promise.resolve();
  service.stopAll();
  first.resolve();
  await expect(attaching).rejects.toThrow("encerrou");
  expect(killed).toEqual(["s1-1"]);

  const live = await service.attach("s1", "uid-2", "shell", 80, 24, "Shell", { send: () => 1, close: () => {} });
  expect(service.isOpen("s1", "shell")).toBe(true);
  service.stopAll();
  expect(live.stopped).toBe(true);
  expect(killed).toEqual(["s1-1", "s1-2"]);
});
