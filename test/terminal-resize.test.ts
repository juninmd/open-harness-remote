import { expect, test } from "bun:test";
import { TerminalSessionService, type TerminalStarter } from "../src/server/terminal-sessions";
import { terminalSockets, type TerminalSocket } from "../src/server/terminal";

const listener = { send: () => 1, close: () => {} };
const idleProcess = () => ({
  stdin: undefined, stdout: undefined, exited: new Promise<number>(() => {}), kill() {},
}) as unknown as Awaited<ReturnType<TerminalStarter>>;

test("a terminal reopened on another screen takes the size of that screen", async () => {
  const sizes: string[] = [];
  const service = new TerminalSessionService(async () => idleProcess(), async (_id, _uid, columns, rows, mode) => {
    sizes.push(`${mode}:${columns}x${rows}`);
  });
  const live = await service.attach("s1", "pod-1", "tui", 120, 40, "T", listener);
  await Bun.sleep(1);
  expect(sizes).toEqual([]);
  service.detach(live, listener);
  await service.attach("s1", "pod-1", "tui", 45, 60, "T", listener);
  await Bun.sleep(1);
  expect(sizes).toEqual(["tui:45x60"]);
});

test("coalesces a burst of resizes, ignores invalid sizes and survives a failure", async () => {
  const sizes: string[] = [];
  let fail = true;
  const service = new TerminalSessionService(async () => idleProcess(), async (_id, _uid, columns, rows) => {
    await Bun.sleep(2);
    if (fail) { fail = false; throw new Error("pod busy"); }
    sizes.push(`${columns}x${rows}`);
  });
  const live = await service.attach("s1", "pod-1", "tui", 80, 24, "T", listener);
  await service.resize(live, 90, 24);
  expect(sizes).toEqual([]);
  await service.resize(live, 5, 1);
  await Promise.all([service.resize(live, 91, 24), service.resize(live, 92, 24), service.resize(live, 93, 24)]);
  expect(sizes).toEqual(["91x24", "93x24"]);
});

test("a binary frame resizes the terminal and never reaches it as input", async () => {
  const sizes: string[] = [];
  const child = Bun.spawn([Bun.argv[0], "-e", "process.stdin.on('data', d => process.stdout.write('IN:' + d)); setInterval(() => {}, 1000)"], {
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  const websocket = terminalSockets({
    async terminal() { return child; },
    async resizeTerminal(_id, _uid, columns, rows) { sizes.push(`${columns}x${rows}`); },
  });
  const server = Bun.serve<TerminalSocket>({
    hostname: "127.0.0.1", port: 0, websocket,
    fetch(request, instance) {
      if (instance.upgrade(request, { data: {
        id: "s1", uid: "pod-1", columns: 80, rows: 24, title: "T",
        async authorized() { return true; }, async recordActivity() {},
      } })) return;
      return new Response(null, { status: 426 });
    },
  });
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`);
  socket.binaryType = "arraybuffer";
  let output = "";
  socket.onmessage = event => { output += new TextDecoder().decode(event.data as ArrayBuffer); };
  try {
    await new Promise(resolve => { socket.onopen = resolve; });
    await Bun.sleep(50);
    socket.send(new TextEncoder().encode('{"columns":50,"rows":30}'));
    socket.send(new TextEncoder().encode("not a size"));
    socket.send("ola");
    for (let attempt = 0; attempt < 100 && !output.includes("ola"); attempt++) await Bun.sleep(20);
    expect(output).toBe("IN:ola");
    expect(sizes).toEqual(["50x30"]);
  } finally {
    socket.close();
    websocket.stopAll();
    await server.stop(true);
  }
});
