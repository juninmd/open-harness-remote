import { expect, test } from "bun:test";
import { makePreviewToken, readPreviewToken, type PreviewClaims } from "../src/server/preview-auth";

const secret = "preview-token-test-secret-with-at-least-32-bytes";
const now = 1_800_000_000_000;
const claims: PreviewClaims = {
  id: "4f362e4c-fcf3-4d04-9c89-903487aa2df8",
  uid: "pod-uid-abc123",
  owner: "github:123456",
  port: 5173,
  exp: Math.floor(now / 1000) + 60,
};

test("preview tokens round-trip with a valid signature", () => {
  const token = makePreviewToken(secret, claims);
  expect(readPreviewToken(secret, token, now)).toEqual(claims);
});

test("preview tokens reject tampering and a different signing key", () => {
  const token = makePreviewToken(secret, claims);
  const [payload, signature] = token.split(".");
  const tampered = `${payload}.${signature!.startsWith("A") ? "B" : "A"}${signature!.slice(1)}`;
  expect(readPreviewToken(secret, tampered, now)).toBeUndefined();
  expect(readPreviewToken("a-different-secret-that-is-also-long-enough", token, now)).toBeUndefined();
});

test("preview tokens reject expired, malformed, and invalid-port claims", () => {
  const expired = makePreviewToken(secret, { ...claims, exp: Math.floor(now / 1000) });
  const invalidPort = makePreviewToken(secret, { ...claims, port: 80 });
  expect(readPreviewToken(secret, expired, now)).toBeUndefined();
  expect(readPreviewToken(secret, invalidPort, now)).toBeUndefined();
  expect(readPreviewToken(secret, "not-a-token", now)).toBeUndefined();
});
