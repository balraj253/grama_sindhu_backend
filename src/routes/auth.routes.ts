import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { query } from "../db/pool.js";
import { aadhaarHash, normalizeAadhaar, protectAadhaar } from "../lib/aadhaar.js";
import { activeDevices, deviceIdFor, MAX_AGENT_DEVICES } from "../lib/devices.js";
import { geoPointSchema, withinGeofence } from "../lib/geo.js";
import { locationMatches } from "../lib/locations.js";
import { normalizePan, panHash, protectPan } from "../lib/pan.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { minPasswordLength, passwordProblem } from "../lib/password-rules.js";
import { normalizePhone, PHONE_RE } from "../lib/phone.js";
import { cookieOptions, createSession, deleteOtherSessions, deleteSession, SESSION_COOKIE } from "../lib/sessions.js";
import { parse } from "../lib/validate.js";
import { requireRole } from "../middleware/auth.js";
import { loginLimiter, passwordChangeLimiter, signupAttemptLimiter, signupLimiter } from "../middleware/rate-limit.js";
import { HttpError } from "../utils/http-error.js";

export const authRouter = Router();

// Checked when the email is unknown, so a wrong email takes as long as a wrong password.
const dummyHash = hashPassword("not-a-real-password");

const fieldError = (field: string, message: string) => new HttpError(400, message, { fields: [{ field, message }] });

type LoginRow = { id: number; password_hash: string; is_active: boolean };

/** Checks the password for `user` (or a dummy hash when there is no such user). */
const checkPassword = async (user: LoginRow | undefined, password: string, failMessage: string) => {
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok || !user.is_active) throw new HttpError(401, failMessage);
  return user;
};

/** Starts a session for `userId` and sets the login cookie. */
const startSession = async (req: Request, res: Response, userId: number, deviceId: string | null = null) => {
  const { token, expiresAt } = await createSession(userId, req.ip, req.get("user-agent"), deviceId);
  await query("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  res.cookie(SESSION_COOKIE, token, cookieOptions(expiresAt));
};

/** POST /api/auth/login { email, password }: office staff (the /admin page). Sets the login cookie. */
authRouter.post("/login", loginLimiter, async (req, res) => {
  const { email, password } = parse(
    z.object({ email: z.string().trim().max(200), password: z.string().max(200) }),
    req.body,
  );
  const { rows } = await query<LoginRow>(
    "SELECT id, password_hash, is_active FROM users WHERE lower(email) = lower($1)",
    [email],
  );
  const user = await checkPassword(rows[0], password, "Incorrect email or password.");
  await startSession(req, res, user.id);
  res.status(204).end();
});

/**
 * POST /api/auth/agent-login { phone, password, location?, logoutOtherDevices? }: agents (the /agent page).
 *
 * After the password is checked:
 * 1. Location: the agent must be within GEOFENCE_RADIUS_M of their registered centre. An agent without a
 *    registered location (added by the office) gets this position saved as their centre.
 *    400 { code: "location_required" } or 403 { code: "too_far", distance, radius }.
 * 2. Devices: at most 2 at once. A 3rd device gets 409 { code: "device_limit", devices }, and can
 *    try again with logoutOtherDevices: true to log out the others.
 */
authRouter.post("/agent-login", loginLimiter, async (req, res) => {
  const input = parse(
    z.object({
      phone: z.string().max(20).transform(normalizePhone),
      password: z.string().max(200),
      location: geoPointSchema.optional(),
      logoutOtherDevices: z.boolean().default(false),
    }),
    req.body,
  );
  const { rows } = PHONE_RE.test(input.phone)
    ? await query<LoginRow & { lat: number | null; lng: number | null }>(
        `SELECT u.id, u.password_hash, u.is_active, u.latitude::float8 AS lat, u.longitude::float8 AS lng
           FROM users u JOIN roles r ON r.id = u.role_id
          WHERE u.phone = $1 AND r.code = 'agent'`,
        [input.phone],
      )
    : { rows: [] };
  const user = await checkPassword(rows[0], input.password, "Incorrect mobile number or password.");
  const agent = rows[0]!;

  // 1. Location
  if (!input.location) {
    throw new HttpError(400, "Allow location access to log in.", { code: "location_required" });
  }
  if (agent.lat !== null && agent.lng !== null) {
    const check = withinGeofence({ lat: agent.lat, lng: agent.lng }, input.location);
    if (!check.ok) {
      throw new HttpError(403, `You can log in only within ${check.radius} m of your registered centre.`, {
        code: "too_far",
        distance: check.distance,
        radius: check.radius,
      });
    }
  }

  // 2. Devices
  const deviceId = deviceIdFor(req, res);
  const others = (await activeDevices(user.id, deviceId)).filter((d) => !d.current);
  if (others.length >= MAX_AGENT_DEVICES) {
    if (!input.logoutOtherDevices) {
      throw new HttpError(409, `You are already logged in on ${MAX_AGENT_DEVICES} devices.`, {
        code: "device_limit",
        max: MAX_AGENT_DEVICES,
        devices: others.map(({ name, lastSeenAt }) => ({ name, lastSeenAt })),
      });
    }
    await query("DELETE FROM sessions WHERE user_id = $1 AND device_id IS DISTINCT FROM $2", [user.id, deviceId]);
  }
  // Logging in again on the same device replaces its old session.
  await query("DELETE FROM sessions WHERE user_id = $1 AND device_id = $2", [user.id, deviceId]);

  if (agent.lat === null) {
    await query(
      `UPDATE users SET latitude = $2, longitude = $3, location_accuracy_m = $4, location_updated_at = now(), updated_at = now()
        WHERE id = $1`,
      [user.id, input.location.lat, input.location.lng, Math.round(input.location.accuracy * 10) / 10],
    );
  }
  await startSession(req, res, user.id, deviceId);
  res.status(204).end();
});

const isAdult = (isoDate: string) => {
  const dob = new Date(`${isoDate}T00:00:00Z`);
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  if (now.getUTCMonth() < dob.getUTCMonth() || (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate())) age--;
  return age >= 18 && age <= 100;
};

const signupSchema = z
  .object({
    plan: z.enum(["demo", "real"], "Choose a demo or a full account."),
    name: z.string().trim().min(2, "Enter your full name.").max(100),
    phone: z.string().max(20).transform(normalizePhone).pipe(z.string().regex(PHONE_RE, "Enter a valid 10-digit mobile number.")),
    email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(200)),
    dateOfBirth: z.iso.date("Enter your date of birth.").refine(isAdult, "You must be at least 18 years old."),
    gender: z.enum(["male", "female", "other"], "Choose your gender."),
    aadhaar: z
      .string()
      .max(20)
      .transform((v, ctx) => normalizeAadhaar(v) ?? (ctx.addIssue({ code: "custom", message: "Enter a valid 12-digit Aadhaar number." }), z.NEVER)),
    pan: z
      .string()
      .max(20)
      .transform((v, ctx) => normalizePan(v) ?? (ctx.addIssue({ code: "custom", message: "Enter a valid PAN, e.g. ABCDE1234F." }), z.NEVER)),
    address: z.string().trim().min(10, "Enter your full address.").max(300),
    stateCode: z.number().int().positive("Choose your state."),
    districtCode: z.number().int().positive("Choose your district."),
    talukCode: z.number().int().positive("Choose your taluk."),
    villageCode: z.number().int().positive().optional(),
    pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code."),
    location: geoPointSchema,
    password: z.string().max(200),
    confirmPassword: z.string().max(200),
    consent: z.literal(true, "Please accept to continue."),
  })
  .refine((v) => v.password === v.confirmPassword, { path: ["confirmPassword"], message: "The passwords do not match." });

/**
 * POST /api/auth/agent-signup: an agent creates their own account and is logged in.
 * plan "demo": free trial of DEMO_TRIAL_MINUTES. plan "real": no trial; they go straight to payment.
 * Both start as account_type "demo"; only a confirmed payment makes an account "real".
 */
authRouter.post("/agent-signup", signupAttemptLimiter, signupLimiter, async (req, res) => {
  const input = parse(signupSchema, req.body);

  const problem = passwordProblem(input.password, { minLength: minPasswordLength("agent") });
  if (problem) throw fieldError("password", problem);
  if (!(await locationMatches(input.stateCode, input.districtCode, input.talukCode, input.villageCode))) {
    throw fieldError("talukCode", "This location does not match. Please choose it again.");
  }

  const aadhaar = protectAadhaar(input.aadhaar);
  const pan = protectPan(input.pan);
  const { rows: taken } = await query<{ phone: boolean; email: boolean; aadhaar: boolean; pan: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM users WHERE phone = $1) AS phone,
            EXISTS (SELECT 1 FROM users WHERE lower(email) = $2) AS email,
            EXISTS (SELECT 1 FROM users WHERE aadhaar_hash = $3) AS aadhaar,
            EXISTS (SELECT 1 FROM users WHERE pan_hash = $4) AS pan`,
    [input.phone, input.email, aadhaarHash(input.aadhaar), panHash(input.pan)],
  );
  const dup = taken[0]!;
  const fields = [
    dup.phone && { field: "phone", message: "An account with this mobile number already exists. Please log in." },
    dup.email && { field: "email", message: "An account with this email already exists." },
    dup.aadhaar && { field: "aadhaar", message: "This Aadhaar number is already registered." },
    dup.pan && { field: "pan", message: "This PAN is already registered." },
  ].filter(Boolean);
  if (fields.length) throw new HttpError(400, "Some details are already registered.", { fields });

  let userId: number;
  try {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO users (
         name, phone, email, password_hash, role_id, account_type, signup_type, trial_ends_at, consent_at,
         date_of_birth, gender, aadhaar_encrypted, aadhaar_last4, aadhaar_hash, pan_encrypted, pan_last4, pan_hash,
         address, operated_district_code, operated_taluk_code, operated_village_code, pincode,
         latitude, longitude, location_accuracy_m, location_updated_at)
       VALUES (
         $1, $2, $3, $4, (SELECT id FROM roles WHERE code = 'agent'), 'demo', $5,
         CASE WHEN $5 = 'demo' THEN now() + make_interval(mins => $6) ELSE now() END, now(),
         $7, $8, $9, $10, $11, $12, $13, $14,
         $15, $16, $17, $18, $19,
         $20, $21, $22, now())
       RETURNING id`,
      [
        input.name, input.phone, input.email, await hashPassword(input.password), input.plan, env.demoTrialMinutes,
        input.dateOfBirth, input.gender, aadhaar.encrypted, aadhaar.last4, aadhaar.hash, pan.encrypted, pan.last4, pan.hash,
        input.address, input.districtCode, input.talukCode, input.villageCode ?? null, input.pincode,
        input.location.lat, input.location.lng, Math.round(input.location.accuracy * 10) / 10,
      ],
    );
    userId = rows[0]!.id;
  } catch (err) {
    // Someone registered the same details at the same moment.
    if ((err as { code?: string }).code === "23505") throw new HttpError(400, "Some details are already registered. Please log in.");
    throw err;
  }

  await startSession(req, res, userId, deviceIdFor(req, res));
  res.status(201).json({ next: input.plan === "real" ? "payment" : "home" });
});

/** POST /api/auth/logout → ends this session. */
authRouter.post("/logout", async (req, res) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token) await deleteSession(token);
  res.clearCookie(SESSION_COOKIE, cookieOptions());
  res.status(204).end();
});

/**
 * POST /api/auth/change-password { currentPassword, newPassword }
 * For the logged-in user. Keeps this session and logs out every other device.
 */
authRouter.post("/change-password", passwordChangeLimiter, requireRole(), async (req, res) => {
  const input = parse(
    z.object({
      currentPassword: z.string().min(1, "Enter your current password.").max(200),
      newPassword: z.string().max(200, "Use at most 200 characters."),
    }),
    req.body,
  );
  const user = req.user!;

  const { rows } = await query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
  if (!rows[0] || !(await verifyPassword(input.currentPassword, rows[0].password_hash))) {
    throw fieldError("currentPassword", "Your current password is not correct.");
  }
  const problem = passwordProblem(input.newPassword, { minLength: minPasswordLength(user.role), current: input.currentPassword });
  if (problem) throw fieldError("newPassword", problem);

  await query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [user.id, await hashPassword(input.newPassword)]);
  await deleteOtherSessions(user.id, req.cookies[SESSION_COOKIE] as string);
  res.status(204).end();
});

/** GET /api/auth/me → the logged-in user. */
authRouter.get("/me", requireRole(), (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ user: req.user });
});
