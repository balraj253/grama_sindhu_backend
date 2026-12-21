/** PAN numbers: stored encrypted like Aadhaar (see sensitive.ts), shown masked as "XXXXXX234F". */
import { lookupHash, protect } from "./sensitive.js";

/** 5 letters, 4 digits, 1 letter, e.g. ABCDE1234F. */
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Upper-cases and removes spaces; returns the PAN, or null if the format is wrong. */
export const normalizePan = (input: string): string | null => {
  const pan = input.replace(/\s/g, "").toUpperCase();
  return PAN_RE.test(pan) ? pan : null;
};

/** Values for the pan_encrypted, pan_last4 and pan_hash columns. */
export const protectPan = (pan: string) => protect("pan", pan);

export const panHash = (pan: string) => lookupHash("pan", pan);

export const maskPan = (last4: string | null) => (last4 ? `XXXXXX${last4}` : null);
