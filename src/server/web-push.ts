/**
 * Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payloads (RFC 8188/8291).
 *
 * Implemented on `node:crypto` so the server needs no extra dependency. Only
 * `sendWebPush` touches the network; the encoding functions are pure and are
 * covered by the RFC 8291 test vector.
 */

import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
} from "node:crypto";

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  /** Base64url uncompressed public key (65 bytes). */
  publicKey: string;
  /** Base64url EC private scalar `d` (32 bytes). */
  privateKey: string;
}

export interface EncryptOptions {
  /** Base64url subscription public key (uncompressed P-256 point). */
  p256dh: string;
  /** Base64url 16-byte auth secret. */
  auth: string;
  payload: string;
  /** Fixed salt/as keypair for tests; random in production. */
  salt?: Buffer;
  asKeypair?: { private: Buffer; public: Buffer };
}

export interface EncryptedPush {
  body: Buffer;
  /** Base64url ephemeral public key, for assertions and debugging. */
  asPublicKey: string;
  salt: Buffer;
}

const RECORD_SIZE = 4096;

function b64urlToBuffer(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function bufferToB64url(value: Buffer): string {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/** HKDF-Expand with SHA-256 (RFC 5869). */
function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
  const blocks: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(0);
  let counter = 1;
  while (Buffer.concat(blocks).length < length) {
    previous = hmac(prk, Buffer.concat([previous, info, Buffer.from([counter])]));
    blocks.push(previous);
    counter += 1;
  }
  return Buffer.concat(blocks).subarray(0, length);
}

/**
 * Encodes one aes128gcm record (RFC 8188): header with salt, record size and the
 * ephemeral public key, then the AES-128-GCM ciphertext and tag.
 */
export function encryptWebPushPayload(options: EncryptOptions): EncryptedPush {
  const uaPublic = b64urlToBuffer(options.p256dh);
  const authSecret = b64urlToBuffer(options.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("push subscription public key must be an uncompressed P-256 point");
  }
  if (authSecret.length !== 16) throw new Error("push subscription auth secret must be 16 bytes");

  let asPublic: Buffer;
  let sharedSecret: Buffer;
  if (options.asKeypair) {
    asPublic = options.asKeypair.public;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(options.asKeypair.private);
    sharedSecret = ecdh.computeSecret(uaPublic);
  } else {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    asPublic = ecdh.getPublicKey();
    sharedSecret = ecdh.computeSecret(uaPublic);
  }

  const salt = options.salt ?? randomBytes(16);

  // RFC 8291 §3.4: the auth secret extracts the ECDH secret, then the info
  // string binds both public keys into the input keying material.
  const prkKey = hmac(authSecret, sharedSecret);
  const info = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const ikm = hkdfExpand(prkKey, info, 32);

  const prk = hmac(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);

  // A single, last record: 0x02 marks the padding delimiter (RFC 8188 §2).
  const plaintext = Buffer.concat([Buffer.from(options.payload, "utf8"), Buffer.from([0x02])]);
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // RFC 8188 does not authenticate the header as additional data: the salt and
  // the ephemeral key are already mixed into the CEK, so a changed header
  // decrypts to garbage instead of being accepted.
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  return {
    body: Buffer.concat([header, ciphertext]),
    asPublicKey: bufferToB64url(asPublic),
    salt,
  };
}

/** A P-256 scalar as the 32 bytes RFC 7518 §6.2.2.1 asks for; Node drops leading zero bytes (about 1 key in 256). */
function scalar32(raw: Buffer) {
  return raw.length >= 32 ? raw : Buffer.concat([Buffer.alloc(32 - raw.length), raw]);
}

/** Generates a VAPID keypair (P-256) as base64url scalars. */
export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: bufferToB64url(ecdh.getPublicKey()),
    privateKey: bufferToB64url(scalar32(ecdh.getPrivateKey())),
  };
}

function vapidPrivateKey(keys: VapidKeys) {
  // Keys saved before the padding (or pasted in HARNESS_PUSH_VAPID_PRIVATE) may still be short.
  const d = scalar32(b64urlToBuffer(keys.privateKey));
  const publicKey = b64urlToBuffer(keys.publicKey);
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: bufferToB64url(d),
      x: bufferToB64url(publicKey.subarray(1, 33)),
      y: bufferToB64url(publicKey.subarray(33, 65)),
    },
    format: "jwk",
  });
}

/** ES256 JWT proving the sender is the application server (RFC 8292 §2). */
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  subject: string,
  now: number = Date.now()
): string {
  const audience = new URL(endpoint).origin;
  const header = bufferToB64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bufferToB64url(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(now / 1000) + 12 * 60 * 60,
        sub: subject,
      })
    )
  );
  const unsigned = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(unsigned, "utf8"), {
    key: vapidPrivateKey(keys),
    dsaEncoding: "ieee-p1363",
  });
  const jwt = `${unsigned}.${bufferToB64url(signature)}`;
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

export interface WebPushSenderOptions {
  keys: VapidKeys;
  /** Contact for the push service, e.g. `mailto:ops@example.com`. */
  subject: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export type WebPushOutcome = "sent" | "expired" | "failed";

export interface WebPushSender {
  send(subscription: PushSubscriptionRecord, payload: unknown): Promise<WebPushOutcome>;
}

/**
 * Sends one push message. 404/410 mean the subscription is gone and the caller
 * must delete it; anything else is retried by the next event.
 */
export function createWebPushSender(options: WebPushSenderOptions): WebPushSender {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;

  return {
    async send(subscription, payload) {
      const encrypted = encryptWebPushPayload({
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        payload: JSON.stringify(payload),
      });
      const response = await fetchFn(subscription.endpoint, {
        method: "POST",
        headers: {
          Authorization: vapidAuthorization(
            subscription.endpoint,
            options.keys,
            options.subject,
            now()
          ),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: "86400",
          Urgency: "high",
        },
        body: new Uint8Array(encrypted.body),
      });
      if (response.status === 404 || response.status === 410) return "expired";
      return response.ok ? "sent" : "failed";
    },
  };
}

/** Loads a P-256 public key (kept for callers that verify the key format). */
export function isUsableSubscriptionKey(p256dh: string, auth: string): boolean {
  try {
    const publicKey = b64urlToBuffer(p256dh);
    if (publicKey.length !== 65 || publicKey[0] !== 0x04) return false;
    createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: bufferToB64url(publicKey.subarray(1, 33)),
        y: bufferToB64url(publicKey.subarray(33, 65)),
      },
      format: "jwk",
    });
    return b64urlToBuffer(auth).length === 16;
  } catch {
    return false;
  }
}
