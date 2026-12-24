// Zero-network, dependency-free visual renderers used inside the artifact sandbox iframe.

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value: string) => value.replace(/[&<>"']/g, character => ESC[character]!);

export type ChartSeries = { type: "bar" | "line" | "pie"; labels: string[]; values: number[] };

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function seriesFromList(list: unknown[]): { labels: string[]; values: number[] } | null {
  if (!list.length) return null;
  if (list.every(item => typeof item === "number")) {
    return { labels: list.map((_, index) => String(index + 1)), values: list as number[] };
  }
  const labels: string[] = [];
  const values: number[] = [];
  for (const [index, item] of list.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    const value = finiteNumber(row.value ?? row.count ?? row.total ?? row.y);
    if (value === null) return null;
    const label = row.label ?? row.name ?? row.key ?? row.x ?? row.category;
    labels.push(typeof label === "string" || typeof label === "number" ? String(label) : String(index + 1));
    values.push(value);
  }
  return { labels, values };
}

/** Accepts common chart JSON shapes while rejecting anything non-numeric or malformed. */
export function parseChartSeries(raw: unknown): ChartSeries | null {
  if (Array.isArray(raw)) {
    const series = seriesFromList(raw);
    return series ? { type: "bar", ...series } : null;
  }
  if (!raw || typeof raw !== "object") return null;
  const object = raw as Record<string, unknown>;
  const type = object.type === "line" || object.type === "pie" || object.type === "bar" ? object.type : "bar";
  if (Array.isArray(object.labels) && Array.isArray(object.values) && object.labels.length === object.values.length) {
    const values = object.values.map(finiteNumber);
    if (values.some(value => value === null)) return null;
    return { type, labels: object.labels.map(String), values: values as number[] };
  }
  if (Array.isArray(object.data)) {
    const series = seriesFromList(object.data);
    return series ? { type, ...series } : null;
  }
  if (Array.isArray(object.datasets) && Array.isArray(object.labels) && object.datasets.length) {
    const first = object.datasets[0] as Record<string, unknown> | undefined;
    if (first && Array.isArray(first.data) && first.data.length === object.labels.length) {
      const values = first.data.map(finiteNumber);
      if (values.some(value => value === null)) return null;
      return { type, labels: object.labels.map(String), values: values as number[] };
    }
  }
  return null;
}

export function renderChartSvg(raw: unknown): string | null {
  const series = parseChartSeries(raw);
  if (!series) return null;
  const { type, labels, values } = series;
  const width = 640;
  const height = 360;
  const max = Math.max(...values, 0) || 1;
  if (type === "pie") {
    const total = values.reduce((sum, value) => sum + Math.max(0, value), 0) || 1;
    const colors = ["#c25d3a", "#8f6b4f", "#6d8a6b", "#b08a3e", "#7a6a9a", "#4f7f85", "#a35b62", "#8a8a5c"];
    const cx = 200;
    const cy = 185;
    const radius = 125;
    let angle = -Math.PI / 2;
    const slices = values.map((value, index) => {
      const sweep = (Math.max(0, value) / total) * Math.PI * 2;
      const start = angle;
      const end = angle + sweep;
      angle = end;
      if (sweep >= Math.PI * 2 - 0.0001) {
        return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${colors[index % colors.length]}" />`;
      }
      const x1 = cx + radius * Math.cos(start);
      const y1 = cy + radius * Math.sin(start);
      const x2 = cx + radius * Math.cos(end);
      const y2 = cy + radius * Math.sin(end);
      const large = sweep > Math.PI ? 1 : 0;
      return `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${colors[index % colors.length]}" stroke="#fbfaf6" stroke-width="1" />`;
    });
    const legend = labels.map((label, index) =>
      `<g transform="translate(380, ${80 + index * 28})"><rect width="12" height="12" rx="3" fill="${colors[index % colors.length]}" /><text x="20" y="11" font-size="13" fill="currentColor">${esc(label)} — ${esc(String(values[index]))}</text></g>`,
    );
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Gráfico de pizza">${slices.join("")}${legend.join("")}</svg>`;
  }
  const left = 48;
  const right = 24;
  const top = 28;
  const bottom = 52;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const step = plotW / Math.max(values.length, 1);
  const baseline = top + plotH;
  const y = (value: number) => top + plotH - (Math.max(0, value) / max) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1].map(fraction => {
    const gy = top + plotH - fraction * plotH;
    const label = Math.round(max * fraction);
    return `<line x1="${left}" y1="${gy}" x2="${width - right}" y2="${gy}" stroke="currentColor" stroke-opacity="0.12" /><text x="${left - 8}" y="${gy + 4}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.55">${label}</text>`;
  }).join("");
  const axis = labels.map((label, index) => {
    const cx = left + step * index + step / 2;
    const clipped = label.length > 10 ? `${label.slice(0, 9)}…` : label;
    return `<text x="${cx.toFixed(1)}" y="${height - 22}" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity="0.65">${esc(clipped)}</text>`;
  }).join("");
  let marks = "";
  if (type === "line") {
    const points = values.map((value, index) => `${(left + step * index + step / 2).toFixed(1)},${y(value).toFixed(1)}`);
    const circles = values.map((value, index) =>
      `<circle cx="${(left + step * index + step / 2).toFixed(1)}" cy="${y(value).toFixed(1)}" r="4.5" fill="#c25d3a" stroke="#fbfaf6" stroke-width="2" />`,
    );
    marks = `<polyline points="${points.join(" ")}" fill="none" stroke="#c25d3a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />${circles.join("")}`;
  } else {
    const barW = Math.max(10, Math.min(54, step * 0.58));
    marks = values.map((value, index) => {
      const cx = left + step * index + step / 2;
      const by = y(value);
      const h = Math.max(1, baseline - by);
      return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#c25d3a" /><text x="${cx.toFixed(1)}" y="${(by - 7).toFixed(1)}" text-anchor="middle" font-size="11" fill="currentColor">${esc(String(value))}</text>`;
    }).join("");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Gráfico de ${type === "line" ? "linha" : "barras"}">${grid}<line x1="${left}" y1="${baseline}" x2="${width - right}" y2="${baseline}" stroke="currentColor" stroke-opacity="0.3" />${marks}${axis}</svg>`;
}

type MermaidNode = { id: string; label: string };
type MermaidEdge = { from: string; to: string; label: string };

function parseMermaidEdge(line: string): MermaidEdge | null {
  const match = /^(.+?)\s*(-->|---|-.->|==>)\s*(?:\|([^|]+)\|\s*)?(.+?)$/.exec(line);
  if (!match) return null;
  const left = /^([A-Za-z0-9_][\w-]*)/.exec(match[1]!.trim())?.[1];
  const right = /^([A-Za-z0-9_][\w-]*)/.exec(match[4]!.trim())?.[1];
  if (!left || !right) return null;
  return { from: left, to: right, label: (match[3] ?? "").trim() };
}

function registerNode(line: string, nodes: Map<string, MermaidNode>) {
  const pattern = /([A-Za-z0-9_][\w-]*)\s*(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})/g;
  for (const match of line.matchAll(pattern)) {
    const id = match[1]!;
    const label = (match[2] ?? match[3] ?? match[4] ?? id).trim();
    nodes.set(id, { id, label });
  }
  const plain = /^([A-Za-z0-9_][\w-]*)$/.exec(line.trim());
  if (plain && !nodes.has(plain[1]!)) nodes.set(plain[1]!, { id: plain[1]!, label: plain[1]! });
}

/** Small flowchart renderer: parses common Mermaid edge/node syntax into a static SVG. */
export function renderMermaidSvg(source: string): string | null {
  const lines = source.replace(/\r\n?/g, "\n").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("%%") && !line.startsWith("#"));
  if (!lines.length) return null;
  if (!/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram)/i.test(lines[0]!)) {
    // A bare edge list is still a valid flowchart.
    if (!lines.some(line => parseMermaidEdge(line))) return null;
  }
  const nodes = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];
  for (const line of lines) {
    if (/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram)/i.test(line)) continue;
    const edge = parseMermaidEdge(line);
    if (edge) {
      edges.push(edge);
      if (!nodes.has(edge.from)) nodes.set(edge.from, { id: edge.from, label: edge.from });
      if (!nodes.has(edge.to)) nodes.set(edge.to, { id: edge.to, label: edge.to });
    }
    registerNode(line, nodes);
  }
  if (!nodes.size) return null;
  // Use left-hand node definitions on edge lines as labels too.
  for (const edge of edges) {
    const left = lines.find(line => line.includes(edge.from) && /[\[\(\{]/.test(line));
    if (left) registerNode(left, nodes);
  }
  const level = new Map<string, number>();
  for (const node of nodes.keys()) level.set(node, 0);
  for (let pass = 0; pass < nodes.size; pass++) {
    let changed = false;
    for (const edge of edges) {
      const from = level.get(edge.from) ?? 0;
      const to = level.get(edge.to) ?? 0;
      if (to < from + 1 && from + 1 < nodes.size + 1) {
        level.set(edge.to, from + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const rows = new Map<number, MermaidNode[]>();
  for (const node of nodes.values()) {
    const row = level.get(node.id) ?? 0;
    rows.set(row, [...(rows.get(row) ?? []), node]);
  }
  const rowCount = Math.max(...rows.keys(), 0) + 1;
  const maxCols = Math.max(...[...rows.values()].map(list => list.length), 1);
  const boxW = 180;
  const boxH = 48;
  const gapX = 28;
  const gapY = 56;
  const width = Math.max(320, maxCols * boxW + (maxCols - 1) * gapX + 48);
  const height = rowCount * boxH + (rowCount - 1) * gapY + 48;
  const positions = new Map<string, { x: number; y: number }>();
  for (const [row, list] of rows) {
    const total = list.length * boxW + (list.length - 1) * gapX;
    const startX = (width - total) / 2;
    list.forEach((node, index) => {
      positions.set(node.id, { x: startX + index * (boxW + gapX), y: 24 + row * (boxH + gapY) });
    });
  }
  const edgePaths = edges.map(edge => {
    const a = positions.get(edge.from);
    const b = positions.get(edge.to);
    if (!a || !b) return "";
    const x1 = a.x + boxW / 2;
    const y1 = a.y + boxH;
    const x2 = b.x + boxW / 2;
    const y2 = b.y;
    const midY = (y1 + y2) / 2;
    const label = edge.label ? `<text x="${((x1 + x2) / 2).toFixed(1)}" y="${(midY - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="#8a6b5a">${esc(edge.label)}</text>` : "";
    return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="#a89a8b" stroke-width="2" marker-end="url(#arrow)" />${label}`;
  }).join("");
  const boxes = [...positions.entries()].map(([id, pos]) => {
    const label = nodes.get(id)?.label ?? id;
    const clipped = label.length > 24 ? `${label.slice(0, 23)}…` : label;
    return `<g transform="translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})"><rect width="${boxW}" height="${boxH}" rx="12" fill="#ffffff" stroke="#d9d5c8" /><text x="${boxW / 2}" y="${boxH / 2 + 4}" text-anchor="middle" font-size="13" fill="#1f1e1b">${esc(clipped)}</text></g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Diagrama"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a89a8b" /></marker></defs>${edgePaths}${boxes}</svg>`;
}
