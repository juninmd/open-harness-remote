import { expect, test } from "bun:test";
import { parseGoModels, listGoModels, resetGoModels } from "../src/server/go-models";
import { parseListeningPorts } from "../src/server/ports";

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (port: number, state = "0A") => `   0: 00000000:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 1 1 0000000000000000 100 0 0 10 0`;

test("lists only LISTEN sockets above 1023, without the pod's own ports, ascending and unique", () => {
  const table = [HEADER, row(5173), row(4096), row(14100), row(80), row(3000), row(3000), row(8080, "01"), HEADER, row(4173)].join("\n");
  expect(parseListeningPorts(table)).toEqual([3000, 4173, 5173]);
});

test("IPv6 rows and garbage are handled", () => {
  const v6 = "   1: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1";
  expect(parseListeningPorts(`${v6}\nnot a row\n\n`)).toEqual([8080]);
  expect(parseListeningPorts("")).toEqual([]);
});

test("Go models keep valid ids with the provider prefix, sorted by name", () => {
  const models = parseGoModels({ data: [{ id: "b-model", name: "Beta" }, { id: "a model", name: "bad" }, { id: "a-model" }, 7, { id: "../x" }] });
  expect(models).toEqual([{ id: "opencode-go/a-model", name: "a-model" }, { id: "opencode-go/b-model", name: "Beta" }]);
  expect(parseGoModels(null)).toEqual([]);
});

test("Go models are cached for ten minutes and upstream failures surface", async () => {
  resetGoModels();
  let calls = 0;
  const ok = (async () => { calls++; return Response.json({ data: [{ id: "m", name: "M" }] }); }) as unknown as typeof fetch;
  const t0 = Date.now() + 1e9;
  expect(await listGoModels(ok, t0)).toHaveLength(1);
  expect(await listGoModels(ok, t0 + 60_000)).toHaveLength(1);
  expect(calls).toBe(1);
  const down = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
  await expect(listGoModels(down, t0 + 11 * 60_000)).rejects.toThrow("HTTP 503");
  await expect(listGoModels(ok, t0 + 11 * 60_000 + 1000)).rejects.toThrow("HTTP 503");
  expect(calls).toBe(1);
});

test("an upstream failure is remembered for 30 seconds, then retried", async () => {
  resetGoModels();
  let calls = 0;
  const flaky = (async () => { calls++; return calls === 1 ? new Response("no", { status: 502 }) : Response.json({ data: [{ id: "m" }] }); }) as unknown as typeof fetch;
  const t0 = Date.now() + 2e9;
  await expect(listGoModels(flaky, t0)).rejects.toThrow("HTTP 502");
  await expect(listGoModels(flaky, t0 + 10_000)).rejects.toThrow("HTTP 502");
  expect(calls).toBe(1);
  expect(await listGoModels(flaky, t0 + 31_000)).toHaveLength(1);
});
