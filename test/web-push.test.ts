import { describe, expect, it } from "bun:test";
import { createECDH, createPublicKey, verify } from "node:crypto";
import {
  encryptWebPushPayload,
  generateVapidKeys,
  isUsableSubscriptionKey,
  vapidAuthorization,
} from "../src/server/web-push";

const b64url = (value: string) => Buffer.from(value, "base64url");

describe("encryptWebPushPayload", () => {
  it("matches the RFC 8291 appendix A vector", () => {
    const result = encryptWebPushPayload({
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
      payload: "When I grow up, I want to be a watermelon",
      salt: b64url("DGv6ra1nlYgDCS1FRnbzlw"),
      asKeypair: {
        private: b64url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
        public: b64url(
          "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
        ),
      },
    });

    expect(result.body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
    );
  });

  it("refuses a subscription key that is not a P-256 point", () => {
    expect(isUsableSubscriptionKey("AAAA", "BTBZMqHH6r4Tts7J_aSIgg")).toBe(false);
    expect(
      isUsableSubscriptionKey(
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        "BTBZMqHH6r4Tts7J_aSIgg"
      )
    ).toBe(true);
  });
});

describe("vapidAuthorization", () => {
  it("still signs with a private key saved without its leading zero bytes", () => {
    // Keys generated before the padding fix were stored short. Node accepts them today; the padding on load keeps
    // them working if that ever tightens, and this guards that they still sign.
    let raw: Buffer;
    let publicKey: Buffer;
    do {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      raw = Buffer.concat([Buffer.alloc(32 - ecdh.getPrivateKey().length), ecdh.getPrivateKey()]);
      publicKey = ecdh.getPublicKey();
    } while (raw[0] !== 0);
    let start = 0;
    while (raw[start] === 0) start++;
    const keys = { publicKey: publicKey.toString("base64url"), privateKey: raw.subarray(start).toString("base64url") };
    const [, jwt] = /^vapid t=([^,]+), k=/.exec(vapidAuthorization("https://push.example.com/abc", keys, "mailto:ops@example.com", 0)) ?? [];
    const [encodedHeader, encodedClaims, signature] = jwt!.split(".");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: publicKey.subarray(1, 33).toString("base64url"), y: publicKey.subarray(33, 65).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${encodedHeader}.${encodedClaims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("signs an ES256 JWT the push service can verify", () => {
    const keys = generateVapidKeys();
    const header = vapidAuthorization(
      "https://push.example.com/abc",
      keys,
      "mailto:ops@example.com",
      0
    );
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();

    const [, jwt, publicKey] = match ?? [];
    expect(publicKey).toBe(keys.publicKey);
    const [encodedHeader, encodedClaims, signature] = jwt.split(".");
    const claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString());
    expect(claims).toEqual({
      aud: "https://push.example.com",
      exp: 12 * 60 * 60,
      sub: "mailto:ops@example.com",
    });

    const point = Buffer.from(publicKey, "base64url");
    const key = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33, 65).toString("base64url"),
      },
      format: "jwk",
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${encodedHeader}.${encodedClaims}`),
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url")
      )
    ).toBe(true);
  });
});
