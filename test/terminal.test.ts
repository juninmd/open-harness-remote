import { expect, test } from "bun:test";
import { terminalSockets, type TerminalSocket } from "../src/server/terminal";
import type { Kubernetes } from "../src/server/kubernetes";

test("closes a connected terminal and stops its process after authorization is revoked", async () => {
  let allowed = true;
  let process: Awaited<ReturnType<Kubernetes["terminal"]>> | undefined;
  const websocket = terminalSockets({
    async terminal() {
      process = Bun.spawn([Bun.argv[0], "-e", 'console.log("terminal-ready"); setInterval(() => {}, 1000)'], {
        stdin: "pipe", stdout: "pipe", stderr: "ignore",
      });
      return process;
    },
  });
  let activityCount = 0;
  const server = Bun.serve<TerminalSocket>({
    hostname: "127.0.0.1",
    port: 0,
    websocket,
    fetch(request, instance) {
      if (instance.upgrade(request, { data: {
        id: "test-session", uid: "test-pod", columns: 80, rows: 24, title: "Test session",
        async authorized() { return allowed; },
        async recordActivity() { activityCount++; },
      } })) return;
      return new Response(null, { status: 426 });
    },
  });
  const output = Promise.withResolvers<void>();
  const closure = Promise.withResolvers<CloseEvent>();
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`);
  socket.binaryType = "arraybuffer";
  socket.onmessage = event => {
    if (new TextDecoder().decode(event.data).includes("terminal-ready")) output.resolve();
  };
  socket.onerror = () => output.reject(new Error("WebSocket connection failed"));
  socket.onclose = event => closure.resolve(event);
  try {
    await output.promise;
    await Bun.sleep(20);
    expect(activityCount).toBe(1);
    allowed = false;
    expect((await closure.promise).code).toBe(1008);
    expect(process).toBeDefined();
    expect(await process!.exited).toEqual(expect.any(Number));
  } finally {
    socket.close();
    process?.kill();
    await server.stop(true);
  }
}, 12000);

function socketHarness(websocket: ReturnType<typeof terminalSockets>, onData?: (data: TerminalSocket) => void) {
  const server = Bun.serve<TerminalSocket>({
    hostname: "127.0.0.1",
    port: 0,
    websocket,
    fetch(request, instance) {
      const url = new URL(request.url);
      const mode = url.searchParams.get("mode") === "shell" ? "shell" : "tui";
      const data: TerminalSocket = {
        id: url.searchParams.get("id") ?? "s1",
        uid: "pod-1",
        columns: 80,
        rows: 24,
        title: "Shell session",
        mode,
        async authorized() { return true; },
        async recordActivity() {},
      };
      onData?.(data);
      if (instance.upgrade(request, { data })) return;
      return new Response(null, { status: 426 });
    },
  });
  return { server, url: (id = "s1", mode = "shell") => `ws://127.0.0.1:${server.port}/?id=${id}&mode=${mode}` };
}

function connect(url: string) {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  let text = "";
  const waiters: (() => void)[] = [];
  socket.onmessage = event => {
    text += new TextDecoder().decode(event.data);
    for (const waiter of waiters.splice(0)) waiter();
  };
  const waitFor = async (needle: string, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (!text.includes(needle)) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${needle}; got ${text}`);
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 50);
        waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  };
  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("WebSocket connection failed"));
  });
  return { socket, waitFor, opened, text: () => text };
}

test("keeps the shell PTY alive after the WebSocket closes and replays the screen on reconnect", async () => {
  let process: Awaited<ReturnType<Kubernetes["terminal"]>> | undefined;
  const modes: string[] = [];
  const websocket = terminalSockets({
    async terminal(_id, _uid, _cols, _rows, _title, mode = "tui") {
      modes.push(mode);
      process = Bun.spawn([Bun.argv[0], "-e", [
        "process.stdout.write('SHELL-READY\\n');",
        "process.stdin.on('data', d => process.stdout.write('ECHO:' + d));",
        "setInterval(() => {}, 1000);",
      ].join(" ")], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      return process;
    },
  });
  const { server, url } = socketHarness(websocket);
  try {
    const first = connect(url("s1", "shell"));
    await first.opened;
    await first.waitFor("SHELL-READY");
    first.socket.close();
    await Bun.sleep(60);
    expect(process).toBeDefined();
    expect(process!.exitCode).toBeNull();
    expect(modes).toEqual(["shell"]);

    const second = connect(url("s1", "shell"));
    await second.opened;
    await second.waitFor("SHELL-READY");
    second.socket.send("ping\n");
    await second.waitFor("ECHO:ping");
    expect(modes).toEqual(["shell"]);
    expect(process!.exitCode).toBeNull();

    websocket.stop("s1", "shell", { code: 1000, reason: "Terminal encerrado." });
    expect(await process!.exited).toEqual(expect.any(Number));
    second.socket.close();
  } finally {
    process?.kill();
    websocket.stopAll();
    await server.stop(true);
  }
}, 12000);

test("keeps TUI and shell PTYs separate for the same session", async () => {
  const modes: string[] = [];
  const processes: Awaited<ReturnType<Kubernetes["terminal"]>>[] = [];
  const websocket = terminalSockets({
    async terminal(_id, _uid, _cols, _rows, _title, mode = "tui") {
      modes.push(mode);
      const child = Bun.spawn([Bun.argv[0], "-e", `process.stdout.write('MODE-${mode}\\n'); setInterval(() => {}, 1000)`], {
        stdin: "pipe", stdout: "pipe", stderr: "ignore",
      });
      processes.push(child);
      return child;
    },
  });
  const { server, url } = socketHarness(websocket);
  try {
    const tui = connect(url("s1", "tui"));
    const shell = connect(url("s1", "shell"));
    await Promise.all([tui.opened, shell.opened]);
    await Promise.all([tui.waitFor("MODE-tui"), shell.waitFor("MODE-shell")]);
    expect(modes.sort()).toEqual(["shell", "tui"]);
    expect(processes).toHaveLength(2);
    tui.socket.close();
    shell.socket.close();
  } finally {
    websocket.stopAll();
    for (const child of processes) child.kill();
    await server.stop(true);
  }
}, 12000);
