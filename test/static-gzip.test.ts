import { describe, expect, test } from "bun:test";
import { acceptsGzip, GzipCache } from "../src/server/static-gzip";

const big = new Blob(["console.log('harness');\n".repeat(200)], { type: "text/javascript" });

describe("GzipCache", () => {
  test("compresses large text assets for clients that accept gzip and round-trips the bytes", async () => {
    const cache = new GzipCache();
    const packed = await cache.lookup("/a.js", big, "br, gzip;q=0.8");
    expect(packed).toBeDefined();
    expect(packed!.length).toBeLessThan(big.size / 4);
    expect(new TextDecoder().decode(Bun.gunzipSync(packed!))).toBe(await big.text());
  });

  test("serves the same cached bytes on the next request", async () => {
    const cache = new GzipCache();
    expect(await cache.lookup("/a.js", big, "gzip")).toBe(await cache.lookup("/a.js", big, "gzip"));
  });

  test("skips clients without gzip, tiny files and binary types", async () => {
    const cache = new GzipCache();
    expect(await cache.lookup("/a.js", big, null)).toBeUndefined();
    expect(await cache.lookup("/a.js", big, "identity")).toBeUndefined();
    expect(await cache.lookup("/tiny.js", new Blob(["x"]), "gzip")).toBeUndefined();
    expect(await cache.lookup("/font.woff2", big, "gzip")).toBeUndefined();
  });
});

describe("acceptsGzip", () => {
  test("honours q-values so gzip;q=0 opts out", () => {
    expect(acceptsGzip("gzip, deflate, br")).toBe(true);
    expect(acceptsGzip("br;q=1.0, gzip;q=0.5")).toBe(true);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip(null)).toBe(false);
  });
});

test("a file rewritten in place is not served from the stale cache", async () => {
  const cache = new GzipCache();
  const first = await cache.lookup("/a.js", new Blob(["a".repeat(2000)]), "gzip");
  const second = await cache.lookup("/a.js", new Blob(["b".repeat(3000)]), "gzip");
  expect(new TextDecoder().decode(Bun.gunzipSync(second!))).toBe("b".repeat(3000));
  expect(second).not.toBe(first);
});
