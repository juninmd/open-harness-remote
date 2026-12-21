import { expect, test } from "bun:test";
import { acceptsGzip } from "../src/server/static-gzip";

test("accepts gzip through a wildcard and rejects malformed or zero q-values", () => {
  expect(acceptsGzip("*")).toBe(true);
  expect(acceptsGzip("br, *;q=0.5")).toBe(true);
  expect(acceptsGzip("gzip;q=0, *")).toBe(false);
  expect(acceptsGzip("br, *;q=0")).toBe(false);
  expect(acceptsGzip("gzip;q=oops")).toBe(false);
  expect(acceptsGzip("gzip;q=0.000")).toBe(false);
  expect(acceptsGzip("gzip;q=0.5")).toBe(true);
});
