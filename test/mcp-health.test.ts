import { describe, expect, test } from "bun:test";
import { checkMcpServers, classifyMcp, parseMcpServers, type McpServerStatus } from "../src/server/mcp-health";
import type { Session } from "../src/server/sessions";
import { REDACTED } from "../src/server/utils/secret-redactor";

const session = (id = "a"): Session => ({ id, title: `Sessão ${id}`, state: "running", pod_uid: "pod", last_error: null });
const failed = (error: string): McpServerStatus => ({ name: "s", status: "failed", error });

describe("classifyMcp", () => {
  // Texts answered by OpenCode 2.4.5 to real servers with each problem.
  test.each([
    ["auth", "Version negotiation failed: the server denied access (HTTP 403)"],
    ["unreachable", "Version negotiation probe failed: ECONNREFUSED: Unable to connect. Is the computer able to access the url?"],
    ["unreachable", "Version negotiation probe failed: getaddrinfo ENOTFOUND nao-existe.invalid"],
    ["unreachable", "Version negotiation probe failed: EPROTO: The TLS handshake failed. Does the server speak TLS on this port?"],
    ["unreachable", "Error POSTing to endpoint: erro (HTTP 500)"],
    ["command", "NotFound: ChildProcess.spawn (nao-existe-cmd )"],
    ["command", "Connection closed: MCP server process exited with code 1: falta configurar"],
    ["invalid", "Error POSTing to endpoint: erro (HTTP 404)"],
    ["invalid", "Version negotiation probe failed: the server answered with an unusable reply (Unexpected content type: text/html)"],
    ["error", "algo novo"],
  ] as const)("%s: %s", (health, error) => {
    expect(classifyMcp(failed(error))).toEqual({ name: "s", health, detail: error });
  });

  test("a refused credential is told apart from a server that never answered", () => {
    expect(classifyMcp({ name: "s", status: "needs_auth", error: "Unauthorized" }).health).toBe("auth");
    expect(classifyMcp({ name: "s", status: "pending", error: "" }).health).toBe("unreachable");
  });

  test("never returns a credential the server echoed", () => {
    expect(classifyMcp(failed(`HTTP 401 for Bearer ${"x".repeat(24)}`)).detail).toContain(REDACTED);
  });
});

test("parseMcpServers tolerates unknown rows and refuses unreadable bodies", () => {
  expect(parseMcpServers("<html>")).toBeUndefined();
  expect(parseMcpServers(JSON.stringify({ data: [null, { name: "x" }, { name: "y", status: { status: "novo" } }, { name: "ok", status: { status: "connected" } }] })))
    .toEqual([{ name: "ok", status: "connected", error: "" }]);
});

describe("checkMcpServers", () => {
  test("retries what failed, waits for it, and never touches a working connection", async () => {
    let round = 0;
    const connected: string[] = [];
    const report = await checkMcpServers({
      running: async () => [session()],
      servers: async () => {
        round++;
        if (round === 1) return []; // still loading
        if (round === 2) return [{ name: "bom", status: "connected", error: "" }, { name: "voltou", status: "failed", error: "ECONNREFUSED" }, { name: "chave", status: "needs_auth", error: "Unauthorized" }];
        return [{ name: "bom", status: "connected", error: "" }, { name: "voltou", status: round > 3 ? "connected" : "pending", error: "" }, { name: "chave", status: "needs_auth", error: "Unauthorized" }];
      },
      connect: async (_session, name) => { connected.push(name); if (name === "chave") throw new Error("curl timeout"); },
      sleep: async () => {},
    });
    expect(connected).toEqual(["voltou", "chave"]);
    expect(report.session).toEqual({ id: "a", title: "Sessão a" });
    expect(report.servers.map(server => [server.name, server.health])).toEqual([["bom", "connected"], ["voltou", "connected"], ["chave", "auth"]]);
  });

  test("gives up on a server that never answers", async () => {
    let sleeps = 0;
    const report = await checkMcpServers({
      running: async () => [session()], connect: async () => {}, sleep: async () => { sleeps++; },
      servers: async () => [{ name: "lento", status: "pending", error: "" }],
    });
    expect(report.servers[0]!.health).toBe("unreachable");
    expect(sleeps).toBeLessThanOrEqual(10);
  });

  test("uses the next session when one does not answer, and says what to do when none can", async () => {
    const deps = { connect: async () => {}, sleep: async () => {} };
    const report = await checkMcpServers({
      ...deps, running: async () => [session("a"), session("b")],
      servers: async target => { if (target.id === "a") throw new Error("exec failed"); return [{ name: "x", status: "connected", error: "" }]; },
    });
    expect(report.session.id).toBe("b");
    await expect(checkMcpServers({ ...deps, running: async () => [], servers: async () => [] })).rejects.toMatchObject({ status: 409 });
    await expect(checkMcpServers({ ...deps, running: async () => [session()], servers: async () => undefined })).rejects.toMatchObject({ status: 502 });
  });
});
