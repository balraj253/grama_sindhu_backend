/**
 * Encryption for identity numbers (Aadhaar, PAN): AES-256-GCM for the value and an HMAC to find
 * duplicates without decrypting. Keys are derived from AADHAAR_SECRET, separately for each kind.
 *
 * AADHAAR_SECRET (in .env) is a random 32-byte value, base64. Generate one with:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 * Keep it out of git and back it up: without it, stored numbers cannot be read.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

export type SensitiveKind = "aadhaar" | "pan";

const keyCache = new Map<SensitiveKind, { enc: Buffer; mac: Buffer }>();

const keysFor = (kind: SensitiveKind) => {
  let keys = keyCache.get(kind);
  if (!keys) {
    const secret = Buffer.from(process.env.AADHAAR_SECRET ?? "", "base64");
    if (secret.length < 32) throw new Error("AADHAAR_SECRET must be set in .env (32 random bytes, base64).");
    keys = {
      enc: Buffer.from(hkdfSync("sha256", secret, "", `grama-sindhu ${kind} encryption`, 32)),
      mac: Buffer.from(hkdfSync("sha256", secret, "", `grama-sindhu ${kind} lookup`, 32)),
    };
    keyCache.set(kind, keys);
  }
  return keys;
};

/** HMAC of a value, to look up whether it is already registered. */
export const lookupHash = (kind: SensitiveKind, value: string) => createHmac("sha256", keysFor(kind).mac).update(value).digest();

/** Values for the *_encrypted, *_last4 and *_hash columns. */
export const protect = (kind: SensitiveKind, value: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keysFor(kind).enc, iv);
  return {
    encrypted: Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]),
    last4: value.slice(-4),
    hash: lookupHash(kind, value),
  };
};

export const reveal = (kind: SensitiveKind, stored: Buffer): string => {
  const decipher = createDecipheriv("aes-256-gcm", keysFor(kind).enc, stored.subarray(0, 12));
  decipher.setAuthTag(stored.subarray(stored.length - 16));
  return Buffer.concat([decipher.update(stored.subarray(12, stored.length - 16)), decipher.final()]).toString("utf8");
};
