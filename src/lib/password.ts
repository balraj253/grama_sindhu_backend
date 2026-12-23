import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

// scrypt (built into Node) with N=2^15, r=8, p=1. Stored as: scrypt$N$r$p$salt$hash (base64).
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const MAX_MEM = 128 * N * R * 2;

const derive = (password: string, salt: Buffer, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );

export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(16);
  const key = await derive(password, salt, { N, r: R, p: P, maxmem: MAX_MEM });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
};

export const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const opts = { N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2 };
  const actual = await derive(password, Buffer.from(salt, "base64"), opts);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

/** Ending of every default password. */
export const DEFAULT_PASSWORD_SUFFIX = "@123";
/** Used when a name has no English letters (e.g. written in Kannada script). */
const FALLBACK_NAME = "GramaSindhu";

/**
 * The default password the office gives out (new demo IDs, new users, password resets): the person's
 * first name + "@123", e.g. "Ramesh Kumar" → "Ramesh@123". The owner chose this so it can be told
 * over the phone. It is easy to guess for anyone who knows the name, so people should change it after
 * logging in; logins are rate limited, and full agent accounts are also tied to their centre's location.
 */
export const defaultPassword = (name: string): string => {
  const words = name.match(/[A-Za-z]+/g) ?? [];
  // Skip initials such as "K." in "K. Ramesh".
  const first = words.find((w) => w.length >= 2) ?? words[0] ?? FALLBACK_NAME;
  const word = first === FALLBACK_NAME ? first : first[0]!.toUpperCase() + first.slice(1).toLowerCase();
  return `${word}${DEFAULT_PASSWORD_SUFFIX}`;
};

/** A random password that is easy to type: 4 groups of 5 letters/digits (no look-alike characters). */
export const generatePassword = (): string => {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const chars = Array.from({ length: 20 }, () => alphabet[randomInt(alphabet.length)]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join("")).join("-");
};
