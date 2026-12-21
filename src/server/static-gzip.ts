const COMPRESSIBLE = /\.(?:js|css|svg|html|webmanifest|json)$/;
const MIN_BYTES = 1024;

/** True when gzip is acceptable: explicit gzip wins over `*`, malformed q-values opt out. */
export function acceptsGzip(acceptEncoding: string | null): boolean {
  if (!acceptEncoding) return false;
  let wildcard: boolean | undefined;
  for (const part of acceptEncoding.split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";");
    const name = rawName?.trim();
    if (!name) continue;
    const q = params.map(param => /^\s*q\s*=\s*(.+?)\s*$/.exec(param)?.[1]).find(Boolean);
    const valid = q === undefined || /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(q);
    const allowed = q === undefined || (valid && Number(q) > 0);
    if (name === "gzip") return allowed;
    if (name === "*") wildcard = allowed;
  }
  return wildcard ?? false;
}

/** Gzips build assets once and serves the cached bytes (Bun.serve does not compress static files). */
export class GzipCache {
  private readonly entries = new Map<string, { key: string; packed: Uint8Array<ArrayBuffer> }>();

  /** Returns gzipped bytes when the client accepts gzip and the file is worth compressing; undefined otherwise. */
  async lookup(path: string, file: Blob, acceptEncoding: string | null): Promise<Uint8Array<ArrayBuffer> | undefined> {
    if (!acceptsGzip(acceptEncoding)) return undefined;
    if (!COMPRESSIBLE.test(path) || file.size < MIN_BYTES) return undefined;
    // Key by path and remember size/mtime, so rebuilds replace entries instead of growing the map forever.
    const key = `${file.size}:${(file as Blob & { lastModified?: number }).lastModified ?? 0}`;
    const cached = this.entries.get(path);
    if (cached?.key === key) return cached.packed;
    const packed = Bun.gzipSync(new Uint8Array(await file.arrayBuffer()));
    this.entries.set(path, { key, packed });
    return packed;
  }
}
