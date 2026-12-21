import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { locationMatches } from "../lib/locations.js";
import { isServiced } from "../lib/service-area.js";
import { parse } from "../lib/validate.js";
import { enquiryLimiter } from "../middleware/rate-limit.js";
import { HttpError } from "../utils/http-error.js";

export const PROFESSIONS = ["online_centre", "personal", "business", "other"] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

const enquirySchema = z
  .object({
    name: z.string().trim().min(2, "Enter your full name.").max(100),
    // Accepts "98765 43210", "+91 9876543210", "09876543210"; stored as 10 digits.
    phone: z
      .string()
      .transform((v) => v.replace(/[\s-]/g, "").replace(/^(\+91|91|0)(?=\d{10}$)/, ""))
      .pipe(z.string().regex(/^[6-9][0-9]{9}$/, "Enter a valid 10-digit mobile number.")),
    email: z
      .union([z.literal(""), z.email("Enter a valid email address.").max(200)])
      .optional()
      .transform((v) => (v ? v.toLowerCase() : undefined)),
    profession: z.enum(PROFESSIONS, "Choose your profession."),
    professionOther: optionalText(100),
    stateCode: z.coerce.number().int().positive("Choose your state."),
    districtCode: z.coerce.number().int().positive("Choose your district."),
    talukCode: z.coerce.number().int().positive("Choose your taluk."),
    villageCode: z.coerce.number().int().positive().optional(),
    pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code."),
    language: z.enum(["kn", "en"]).default("kn"),
  })
  .refine((v) => v.profession !== "other" || v.professionOther, {
    path: ["professionOther"],
    message: "Tell us your profession.",
  });

export const enquiriesRouter = Router();

/** POST /api/enquiries: the "Apply now" form. */
enquiriesRouter.post("/", enquiryLimiter, async (req, res) => {
  // "website" is a hidden field people never see; bots tend to fill it in.
  // Answer as if it worked so the bot learns nothing, but store nothing.
  const website: unknown = req.body?.website;
  if (typeof website === "string" && website.trim() !== "") {
    const fake = String(Math.floor(Math.random() * 900000) + 100000);
    res.status(201).json({ reference: `GS-${new Date().getFullYear() % 100}-${fake}`, duplicate: false });
    return;
  }

  const input = parse(enquirySchema, req.body);

  // The chosen state, district, taluk and village must belong together.
  if (!(await locationMatches(input.stateCode, input.districtCode, input.talukCode, input.villageCode))) {
    throw new HttpError(400, "Please choose your location again.", {
      fields: [{ field: "talukCode", message: "This location does not match. Please choose it again." }],
    });
  }

  // Same phone number again within 10 minutes (double click, retry): return the earlier enquiry.
  const { rows: recent } = await query<{ reference: string }>(
    `SELECT reference FROM enquiries WHERE phone = $1 AND created_at > now() - interval '10 minutes'
      ORDER BY created_at DESC LIMIT 1`,
    [input.phone],
  );
  if (recent[0]) {
    res.status(200).json({ reference: recent[0].reference, duplicate: true });
    return;
  }

  const areaAvailable = await isServiced(input.stateCode, input.districtCode);
  const { rows } = await query<{ reference: string }>(
    `INSERT INTO enquiries (
       reference, applicant_name, phone, email, profession, profession_other,
       state_code, district_code, taluk_code, village_code, pincode, area_available, language, ip, user_agent)
     VALUES (
       'GS-' || to_char(now(), 'YY') || '-' || lpad(nextval('enquiry_reference_seq')::text, 6, '0'),
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING reference`,
    [
      input.name,
      input.phone,
      input.email ?? null,
      input.profession,
      input.profession === "other" ? input.professionOther : null,
      input.stateCode,
      input.districtCode,
      input.talukCode,
      input.villageCode ?? null,
      input.pincode,
      areaAvailable,
      input.language,
      req.ip ?? null,
      req.get("user-agent")?.slice(0, 300) ?? null,
    ],
  );
  res.status(201).json({ reference: rows[0].reference, duplicate: false });
});
