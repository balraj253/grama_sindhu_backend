/**
 * An agent's profile details: filled in by the agent when upgrading, and editable by the office.
 * Aadhaar and PAN are stored encrypted (see sensitive.ts) and each may belong to only one user.
 */
import { z } from "zod";
import { query } from "../db/pool.js";
import { HttpError } from "../utils/http-error.js";
import { aadhaarHash, normalizeAadhaar, protectAadhaar } from "./aadhaar.js";
import { locationMatches } from "./locations.js";
import { normalizePan, panHash, protectPan } from "./pan.js";

const isAdult = (isoDate: string) => {
  const dob = new Date(`${isoDate}T00:00:00Z`);
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  if (now.getUTCMonth() < dob.getUTCMonth() || (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate())) age--;
  return age >= 18 && age <= 100;
};

export const aadhaarSchema = z
  .string()
  .max(20)
  .transform((v, ctx) => normalizeAadhaar(v) ?? (ctx.addIssue({ code: "custom", message: "Enter a valid 12-digit Aadhaar number." }), z.NEVER));

export const panSchema = z
  .string()
  .max(20)
  .transform((v, ctx) => normalizePan(v) ?? (ctx.addIssue({ code: "custom", message: "Enter a valid PAN, e.g. ABCDE1234F." }), z.NEVER));

/** Every detail, all required (Aadhaar and PAN may be left out when they are already on file). */
export const agentDetailsSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name.").max(100),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(200)),
  dateOfBirth: z.iso.date("Enter your date of birth.").refine(isAdult, "You must be at least 18 years old."),
  gender: z.enum(["male", "female", "other"], "Choose your gender."),
  aadhaar: aadhaarSchema.optional(),
  pan: panSchema.optional(),
  address: z.string().trim().min(10, "Enter your full address.").max(300),
  stateCode: z.number().int().positive("Choose your state."),
  districtCode: z.number().int().positive("Choose your district."),
  talukCode: z.number().int().positive("Choose your taluk."),
  villageCode: z.number().int().positive().optional(),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code."),
});

/** The same details for the office: each one optional (only what changes is sent). */
export const agentDetailsPatchSchema = z.object({
  dateOfBirth: z.union([z.literal(""), z.iso.date("Enter a valid date.")]).optional(),
  gender: z.union([z.literal(""), z.enum(["male", "female", "other"])]).optional(),
  aadhaar: aadhaarSchema.optional(),
  pan: panSchema.optional(),
  address: z.string().trim().max(300).optional(),
  stateCode: z.number().int().positive().optional(),
  districtCode: z.number().int().positive().optional(),
  talukCode: z.number().int().positive().optional(),
  villageCode: z.number().int().positive().nullable().optional(),
  pincode: z.union([z.literal(""), z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code.")]).optional(),
});

const fieldError = (fields: { field: string; message: string }[]) => new HttpError(400, fields[0]!.message, { fields });

/** Checks that the place exists and fits together. */
export const checkArea = async (a: { stateCode: number; districtCode: number; talukCode: number; villageCode?: number | null }) => {
  if (!(await locationMatches(a.stateCode, a.districtCode, a.talukCode, a.villageCode ?? undefined))) {
    throw fieldError([{ field: "talukCode", message: "This location does not match. Please choose it again." }]);
  }
};

/** 400 with field messages when an email, Aadhaar or PAN already belongs to another user. */
export const checkTaken = async (userId: number, v: { email?: string | null; aadhaar?: string; pan?: string }) => {
  const { rows } = await query<{ email: boolean; aadhaar: boolean; pan: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM users WHERE $2::text IS NOT NULL AND lower(email) = lower($2) AND id <> $1) AS email,
            EXISTS (SELECT 1 FROM users WHERE $3::bytea IS NOT NULL AND aadhaar_hash = $3 AND id <> $1) AS aadhaar,
            EXISTS (SELECT 1 FROM users WHERE $4::bytea IS NOT NULL AND pan_hash = $4 AND id <> $1) AS pan`,
    [userId, v.email ?? null, v.aadhaar ? aadhaarHash(v.aadhaar) : null, v.pan ? panHash(v.pan) : null],
  );
  const t = rows[0]!;
  const fields = [
    t.email && { field: "email", message: "Another account already uses this email." },
    t.aadhaar && { field: "aadhaar", message: "This Aadhaar number is already registered." },
    t.pan && { field: "pan", message: "This PAN is already registered." },
  ].filter((f): f is { field: string; message: string } => !!f);
  if (fields.length) throw fieldError(fields);
};

/** SQL SET pieces and values for a new Aadhaar and/or PAN (encrypted, last 4, lookup hash). */
export const identityColumns = (v: { aadhaar?: string; pan?: string }) => {
  const cols: Record<string, unknown> = {};
  if (v.aadhaar) {
    const a = protectAadhaar(v.aadhaar);
    Object.assign(cols, { aadhaar_encrypted: a.encrypted, aadhaar_last4: a.last4, aadhaar_hash: a.hash });
  }
  if (v.pan) {
    const p = protectPan(v.pan);
    Object.assign(cols, { pan_encrypted: p.encrypted, pan_last4: p.last4, pan_hash: p.hash });
  }
  return cols;
};
