/**
 * Aadhaar numbers are stored encrypted (AES-256-GCM, see sensitive.ts), with the last 4 digits for
 * display and an HMAC to detect duplicates. Never log or return the full number except to staff who need it.
 */
import { lookupHash, protect, reveal } from "./sensitive.js";

// Verhoeff checksum tables (the check digit scheme Aadhaar uses).
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** Removes spaces/dashes; returns the 12 digits, or null if it is not a valid Aadhaar number. */
export const normalizeAadhaar = (input: string): string | null => {
  const digits = input.replace(/[\s-]/g, "");
  if (!/^[2-9][0-9]{11}$/.test(digits)) return null;
  let c = 0;
  [...digits].reverse().forEach((ch, i) => {
    c = D[c][P[i % 8][Number(ch)]];
  });
  return c === 0 ? digits : null;
};

/** Values for the aadhaar_encrypted, aadhaar_last4 and aadhaar_hash columns. */
export const protectAadhaar = (aadhaar: string) => protect("aadhaar", aadhaar);

/** The HMAC for a number, to look up whether it is already registered. */
export const aadhaarHash = (aadhaar: string) => lookupHash("aadhaar", aadhaar);

export const decryptAadhaar = (stored: Buffer): string => reveal("aadhaar", stored);

/** For display: "XXXX XXXX 1234". */
export const maskAadhaar = (last4: string | null) => (last4 ? `XXXX XXXX ${last4}` : null);
