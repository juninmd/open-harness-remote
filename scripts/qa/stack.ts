import { SQL } from "bun";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishSeedArtifacts, seedRealStack, SEED_IDS } from "./seed";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export type RealStackState = {
  baseUrl: string;
  dbUrl: string;
  secret: string;
  tokens: { alice: string; bob: string; apiToken: string };
  ids: {
    aliceRunning: string;
    aliceStopped: string;
    aliceArchived: string;
    bobRunning: string;
    aliceRoutineEnabled: string;
    bobRoutine: string;
  };
  tempDir: string;
  statePath: string;
  opencodePort: number;
};

export type RealStack = {
  state: RealStackState;
  stop(): Promise<void>;
};

export async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop();
  if (!port) throw new Error("Could not reserve a local TCP port.");
  return port;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.href;
}

function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

async function stopProcess(process: ReturnType<typeof Bun.spawn> | undefined): Promise<void> {
  if (!process) return;
  if (process.exitCode === null) process.kill();
  await Promise.race([process.exited, Bun.sleep(3_000)]);
  if (process.exitCode === null) {
    process.kill("SIGKILL");
    await process.exited.catch(() => undefined);
  }
}

async function waitForHttp(url: string, label: string, isAlive: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error(`${label} exited before becoming ready.`);
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok) {
      await response.body?.cancel().catch(() => undefined);
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error(`${label} did not become ready at ${url} within ${timeoutMs}ms.`);
}

function writeKubectlWrapper(binDir: string): void {
  mkdirSync(binDir, { recursive: true });
  const script = join(ROOT, "scripts/qa/fake-kubectl.ts");
  const wrapper = join(binDir, "kubectl");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(wrapper, 0o755);
}

function readLog(path: string): string {
  try {
    return readFileSync(path, "utf8").slice(-4000);
  } catch {
    return "";
  }
}

export async function startRealStack(options: { prepublishArtifacts?: boolean } = {}): Promise<RealStack> {
  const baseDatabaseUrl = process.env.HARNESS_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error("Set HARNESS_TEST_DATABASE_URL (or DATABASE_URL) to an isolated PostgreSQL 17 database before running the real-stack suite.");
  }

  const tempDir = mkdtempSync(join(tmpdir(), "harness-real-stack-"));
  const binDir = join(tempDir, "bin");
  const kubeDir = join(tempDir, "kube");
  const opencodeStatePath = join(tempDir, "opencode-state.json");
  const statePath = join(tempDir, "state.json");
  const serverLog = join(tempDir, "server.log");
  const mockLog = join(tempDir, "mock-opencode.log");
  writeFileSync(serverLog, "");
  writeFileSync(mockLog, "");

  const admin = new SQL(baseDatabaseUrl);
  const suffix = `${Date.now()}_${randomBytes(4).toString("hex")}`;
  const testDatabase = `harness_real_stack_${suffix}`;
  let databaseCreated = false;
  let server: ReturnType<typeof Bun.spawn> | undefined;
  let mock: ReturnType<typeof Bun.spawn> | undefined;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopProcess(mock);
    await stopProcess(server);
    if (databaseCreated) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`).catch(() => undefined);
      databaseCreated = false;
    }
    await admin.close().catch(() => undefined);
    if (process.env.HARNESS_REAL_STACK_KEEP !== "1") rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    await admin.unsafe(`CREATE DATABASE "${testDatabase}"`);
    databaseCreated = true;
    const dbUrl = databaseUrlFor(baseDatabaseUrl, testDatabase);

    // Real client served by the real manager: build it so tests never run against a stale bundle.
    const build = Bun.spawnSync(["bun", "run", "build:web"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    if (build.exitCode !== 0) {
      throw new Error(`bun run build:web failed:\n${new TextDecoder().decode(build.stderr).slice(-2000)}`);
    }

    const port = await freePort();
    const opencodePort = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const secret = randomBytes(32).toString("base64url");
    const apiToken = randomBytes(32).toString("base64url");
    const aliceToken = randomBytes(32).toString("base64url");
    const bobToken = randomBytes(32).toString("base64url");
    writeKubectlWrapper(binDir);

    const serverFd = openSync(serverLog, "a");
    const serverEnv = {
      ...process.env,
      DATABASE_URL: dbUrl,
      HARNESS_NAMESPACE: "harness-qa",
      HARNESS_CAPACITY: "5",
      PORT: String(port),
      HARNESS_BIND_ADDRESS: "127.0.0.1",
      HARNESS_PUBLIC_URL: baseUrl,
      HARNESS_AUTH_SECRET: secret,
      HARNESS_API_TOKEN: apiToken,
      HARNESS_ALLOWED_ACCOUNTS: "alice,bob",
      HARNESS_ADMIN_ACCOUNTS: "",
      HARNESS_INTERNAL_URL: baseUrl,
      HARNESS_AUTOMATION_INTERVAL_MS: "600000",
      HARNESS_PR_AUTOMATION_INTERVAL_MS: "600000",
      HARNESS_ROUTINE_INTERVAL_MS: "600000",
      HARNESS_GOAL_INTERVAL_MS: "600000",
      HARNESS_WEB_ROOT: join(ROOT, "dist/web"),
      HARNESS_ENABLE_TERMINAL: "0",
      HARNESS_PUSH_ENABLED: "0",
      HARNESS_REAL_STACK_KUBE_DIR: kubeDir,
      HARNESS_REAL_STACK_OPENCODE_PORT: String(opencodePort),
      HARNESS_REAL_STACK_OPENCODE_STATE: opencodeStatePath,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
    };
    server = Bun.spawn([process.execPath, join(ROOT, "src/server/index.ts")], {
      cwd: ROOT,
      env: serverEnv,
      stdin: "ignore",
      stdout: serverFd,
      stderr: serverFd,
    });
    closeSync(serverFd);
    try {
      await waitForHttp(`${baseUrl}/api/auth`, "manager", () => server!.exitCode === null);
    } catch (failure) {
      throw new Error(`${failure instanceof Error ? failure.message : failure}\n${readLog(serverLog)}`);
    }

    await seedRealStack({
      dbUrl,
      environment: "harness-qa",
      kubeDir,
      opencodeStatePath,
      aliceToken,
      bobToken,
      apiToken,
    });

    const mockFd = openSync(mockLog, "a");
    mock = Bun.spawn([process.execPath, join(ROOT, "scripts/qa/mock-opencode.ts")], {
      cwd: ROOT,
      env: { ...process.env, HARNESS_REAL_STACK_OPENCODE_PORT: String(opencodePort), HARNESS_REAL_STACK_OPENCODE_STATE: opencodeStatePath },
      stdin: "ignore",
      stdout: mockFd,
      stderr: mockFd,
    });
    closeSync(mockFd);
    try {
      await waitForHttp(`http://127.0.0.1:${opencodePort}/api/info`, "mock OpenCode", () => mock!.exitCode === null);
    } catch (failure) {
      throw new Error(`${failure instanceof Error ? failure.message : failure}\n${readLog(mockLog)}`);
    }

    if (options.prepublishArtifacts) {
      await publishSeedArtifacts({ baseUrl, secret, sessionId: SEED_IDS.aliceRunning });
    }

    const state: RealStackState = {
      baseUrl,
      dbUrl,
      secret,
      tokens: { alice: aliceToken, bob: bobToken, apiToken },
      ids: { ...SEED_IDS },
      tempDir,
      statePath,
      opencodePort,
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    return { state, stop };
  } catch (failure) {
    await stop();
    throw failure;
  }
}
