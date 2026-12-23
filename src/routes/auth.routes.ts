import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { activeDevices, deviceIdFor, deviceKindFor, deviceSlots } from "../lib/devices.js";
import { geoPointSchema, withinGeofence } from "../lib/geo.js";
import { deactivateLapsed, GRACE_DAYS, lapsedSql } from "../lib/membership.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { minPasswordLength, passwordProblem } from "../lib/password-rules.js";
import { normalizePhone, PHONE_RE } from "../lib/phone.js";
import type { PlanCode } from "../lib/pricing.js";
import { cookieOptions, createSession, deleteOtherSessions, deleteSession, SESSION_COOKIE } from "../lib/sessions.js";
import { getDefaultRadius } from "../lib/settings.js";
import { parse } from "../lib/validate.js";
import { requireRole } from "../middleware/auth.js";
import { loginLimiter, passwordChangeLimiter } from "../middleware/rate-limit.js";
import { HttpError } from "../utils/http-error.js";

export const authRouter = Router();

// Checked when the email is unknown, so a wrong email takes as long as a wrong password.
const dummyHash = hashPassword("not-a-real-password");

const fieldError = (field: string, message: string) => new HttpError(400, message, { fields: [{ field, message }] });

type LoginRow = { id: number; password_hash: string; is_active: boolean };

/**
 * Checks the password for `user` (or a dummy hash when there is no such user). An inactive user gets the same
 * answer as a wrong password, unless `inactiveError` explains it (only after the password was right).
 */
const checkPassword = async (user: LoginRow | undefined, password: string, failMessage: string, inactiveError?: () => HttpError | null) => {
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok) throw new HttpError(401, failMessage);
  if (!user.is_active) throw inactiveError?.() ?? new HttpError(401, failMessage);
  return user;
};

/** Starts a session for `userId` and sets the login cookie. */
const startSession = async (
  req: Request,
  res: Response,
  userId: number,
  deviceId: string | null = null,
  deviceKind: "mobile" | "desktop" | null = null,
) => {
  const { token, expiresAt } = await createSession(userId, req.ip, req.get("user-agent"), deviceId, deviceKind);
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

type AgentLoginRow = LoginRow & {
  account_type: "demo" | "real";
  plan: PlanCode | null;
  radius: number | null;
  lat: number | null;
  lng: number | null;
  lapsed: boolean;
  deactivated_reason: "membership_expired" | "trial_expired" | "office" | null;
  valid_till: string | null;
};

/**
 * POST /api/auth/agent-login { phone, password, location?, deviceKind?, logoutOtherDevices? }: agents (/agent).
 *
 * After the password is checked:
 * 1. Location (full accounts only; demo IDs can log in anywhere): the agent must be within their login
 *    radius (their own, or the default set by the admin) of their registered centre. A full account without
 *    a registered centre (just upgraded, or reset by the office) gets this position saved as its centre.
 *    400 { code: "location_required" } or 403 { code: "too_far", distance, radius }.
 * 2. Devices: a plan allows 1 phone ("mobile"), 1 computer ("desktop"), one of each ("both") or two of each
 *    ("premium"); no plan allows any 2 devices. The wrong kind gets 403 { code: "device_not_allowed", plan, kind }.
 *    One too many gets 409 { code: "device_limit", devices }, and can try again with logoutOtherDevices: true,
 *    which logs out the least recently used device(s) of that kind, just enough to make room.
 */
authRouter.post("/agent-login", loginLimiter, async (req, res) => {
  const input = parse(
    z.object({
      phone: z.string().max(20).transform(normalizePhone),
      password: z.string().max(200),
      location: geoPointSchema.optional(),
      deviceKind: z.enum(["mobile", "desktop"]).optional(),
      logoutOtherDevices: z.boolean().default(false),
    }),
    req.body,
  );
  const { rows } = PHONE_RE.test(input.phone)
    ? await query<AgentLoginRow>(
        `SELECT u.id, u.password_hash, u.is_active, u.account_type, u.plan, u.geofence_radius_m AS radius,
                u.latitude::float8 AS lat, u.longitude::float8 AS lng, ${lapsedSql("u")} AS lapsed,
                u.deactivated_reason, to_char(u.membership_valid_till, 'YYYY-MM-DD') AS valid_till
           FROM users u JOIN roles r ON r.id = u.role_id
          WHERE u.phone = $1 AND r.code = 'agent'`,
        [input.phone],
      )
    : { rows: [] };
  const row = rows[0];
  // Membership not renewed, or demo ID not upgraded, in time: turn the account off now (the hourly check
  // may not have yet).
  if (row?.is_active && row.lapsed) {
    const [done] = await deactivateLapsed(row.id);
    Object.assign(row, { is_active: false, deactivated_reason: done?.reason ?? row.deactivated_reason });
  }
  const user = await checkPassword(row, input.password, "Incorrect mobile number or password.", () =>
    row?.deactivated_reason === "membership_expired"
      ? new HttpError(403, "Your account was deactivated because the membership was not renewed in time. Please call the Grama Sindhu office to reactivate it.", {
          code: "membership_lapsed",
          validTill: row.valid_till,
        })
      : row?.deactivated_reason === "trial_expired"
        ? new HttpError(403, `Your demo ID was deactivated because it was not upgraded within ${GRACE_DAYS} days of the free trial. Please call the Grama Sindhu office to reactivate it.`, {
            code: "demo_lapsed",
          })
        : null,
  );
  const agent = row!;
  const full = agent.account_type === "real";

  // 1. Location (full accounts)
  if (full) {
    if (!input.location) throw new HttpError(400, "Allow location access to log in.", { code: "location_required" });
    if (agent.lat !== null && agent.lng !== null) {
      const radius = agent.radius ?? (await getDefaultRadius());
      const check = withinGeofence({ lat: agent.lat, lng: agent.lng }, input.location, radius);
      if (!check.ok) {
        throw new HttpError(403, `You can log in only within ${check.radius} m of your registered centre.`, {
          code: "too_far",
          distance: check.distance,
          radius: check.radius,
        });
      }
    }
  }

  // 2. Devices
  const kind = deviceKindFor(req, input.deviceKind);
  const slots = deviceSlots(full ? agent.plan : null);
  if ("mobile" in slots && slots[kind] === 0) {
    throw new HttpError(403, `Your plan allows only ${kind === "mobile" ? "a computer" : "a mobile phone"}.`, {
      code: "device_not_allowed",
      plan: agent.plan,
      kind,
    });
  }
  const deviceId = deviceIdFor(req, res);
  const others = (await activeDevices(user.id, deviceId)).filter((d) => !d.current);
  // Devices that use up the same slot as this one.
  const competing = "any" in slots ? others : others.filter((d) => d.kind === kind);
  const max = "any" in slots ? slots.any : slots[kind];
  if (competing.length >= max) {
    if (!input.logoutOtherDevices) {
      throw new HttpError(409, `You are already logged in on ${competing.length} other device(s).`, {
        code: "device_limit",
        max,
        kind: "any" in slots ? null : kind,
        devices: competing.map(({ name, kind: k, lastSeenAt }) => ({ name, kind: k, lastSeenAt })),
      });
    }
    // `competing` is sorted most recently used first: keep max − 1 of them, log out the rest.
    const ids = competing
      .slice(max - 1)
      .map((d) => d.deviceId)
      .filter((d): d is string => d !== null);
    await query("DELETE FROM sessions WHERE user_id = $1 AND (device_id = ANY($2::text[]) OR device_id IS NULL)", [user.id, ids]);
  }
  // Logging in again on the same device replaces its old session.
  await query("DELETE FROM sessions WHERE user_id = $1 AND device_id = $2", [user.id, deviceId]);

  if (full && agent.lat === null && input.location) {
    await query(
      `UPDATE users SET latitude = $2, longitude = $3, location_accuracy_m = $4, location_updated_at = now(), updated_at = now()
        WHERE id = $1`,
      [user.id, input.location.lat, input.location.lng, Math.round(input.location.accuracy * 10) / 10],
    );
  }
  await startSession(req, res, user.id, deviceId, kind);
  res.status(204).end();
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
