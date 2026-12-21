/** Ports the session pod itself uses (OpenCode and the conversation proxy); never offered as an app preview. */
const INTERNAL_PORTS = new Set([4096, 14100]);
const MAX_PORTS = 32;

/** Listening TCP ports (1024+) from the concatenated `/proc/net/tcp` and `/proc/net/tcp6` tables, ascending. */
export function parseListeningPorts(table: string): number[] {
  const ports = new Set<number>();
  for (const line of table.split("\n")) {
    const columns = line.trim().split(/\s+/);
    // Columns: sl local_address rem_address st … — state 0A is LISTEN.
    if (columns.length < 4 || columns[3] !== "0A") continue;
    const port = Number.parseInt(columns[1]?.split(":")[1] ?? "", 16);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && !INTERNAL_PORTS.has(port)) ports.add(port);
  }
  return [...ports].sort((a, b) => a - b).slice(0, MAX_PORTS);
}
