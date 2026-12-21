import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { query, withTransaction } from "../db/pool.js";
import { maskAadhaar } from "../lib/aadhaar.js";
import { activeDevices, DEVICE_COOKIE, MAX_AGENT_DEVICES } from "../lib/devices.js";
import { maskPan } from "../lib/pan.js";
import { deleteOtherSessions, SESSION_COOKIE } from "../lib/sessions.js";
import { parse } from "../lib/validate.js";
import { requireRole } from "../middleware/auth.js";
import { HttpError } from "../utils/http-error.js";

/** /api/agent: the agent's own pages (the /agent site). Agents only. */
export const agentRouter = Router();

agentRouter.use(requireRole("agent"), (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const currentDevice = (cookies: Record<string, unknown> | undefined) => {
  const id = cookies?.[DEVICE_COOKIE];
  return typeof id === "string" ? id : null;
};

/**
 * GET /api/agent/me → the agent's own profile, plan and logged-in devices.
 * Aadhaar and PAN are only ever shown masked. `serverTime` lets the site show an accurate trial countdown.
 */
agentRouter.get("/me", async (req, res) => {
  const { rows } = await query<Record<string, unknown> & { aadhaarLast4: string | null; panLast4: string | null }>(
    `SELECT u.id, u.name, u.phone, u.email, u.agent_code AS "agentCode", u.account_status AS "accountStatus",
            u.account_type AS "accountType", u.signup_type AS "signupType", u.trial_ends_at AS "trialEndsAt",
            u.upgraded_at AS "upgradedAt",
            to_char(u.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", u.gender, u.address, u.pincode,
            to_char(u.joining_date, 'YYYY-MM-DD') AS "joiningDate",
            to_char(u.membership_valid_till, 'YYYY-MM-DD') AS "membershipValidTill",
            u.aadhaar_last4 AS "aadhaarLast4", u.pan_last4 AS "panLast4",
            u.latitude::float8 AS "latitude", u.longitude::float8 AS "longitude",
            u.created_at AS "createdAt", u.last_login_at AS "lastLoginAt",
            s.name AS "state", d.name AS "district", t.name AS "taluk", v.name AS "village"
       FROM users u
       LEFT JOIN districts d ON d.code = u.operated_district_code
       LEFT JOIN states s ON s.code = d.state_code
       LEFT JOIN taluks t ON t.code = u.operated_taluk_code
       LEFT JOIN villages v ON v.code = u.operated_village_code
      WHERE u.id = $1`,
    [req.user!.id],
  );
  const { aadhaarLast4, panLast4, ...profile } = rows[0]!;
  res.json({
    profile: { ...profile, aadhaar: maskAadhaar(aadhaarLast4), pan: maskPan(panLast4) },
    devices: (await activeDevices(req.user!.id, currentDevice(req.cookies))).map(({ name, lastSeenAt, current }) => ({
      name,
      lastSeenAt,
      current,
    })),
    maxDevices: MAX_AGENT_DEVICES,
    geofenceRadiusM: env.geofenceRadiusM,
    upgrade: { priceInr: env.upgradePriceInr, available: paymentsEnabled() },
    serverTime: new Date(),
  });
});

/** POST /api/agent/devices/logout-others → logs this agent out everywhere except this device. */
agentRouter.post("/devices/logout-others", async (req, res) => {
  await deleteOtherSessions(req.user!.id, req.cookies[SESSION_COOKIE] as string);
  res.status(204).end();
});

/*
 * Upgrading a demo account to a real one.
 * For now only the test payment ("fake") exists. It is off in production unless PAYMENT_MODE=fake is set
 * on purpose (the owner chose that until Razorpay is added). With a real gateway the account must only be
 * upgraded after the gateway confirms the payment to the server (signature / webhook), never because the
 * browser says it was paid.
 */
const paymentsEnabled = () => env.paymentMode === "fake";

/** POST /api/agent/upgrade/order → starts a payment for the upgrade. */
agentRouter.post("/upgrade/order", async (req, res) => {
  if (req.user!.accountType === "real") throw new HttpError(409, "Your account is already a full account.");
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet. Please call the Grama Sindhu office.");

  const orderRef = `GSU-${Date.now().toString(36).toUpperCase()}-${randomBytes(4).toString("hex").toUpperCase()}`;
  const amountPaise = Math.round(env.upgradePriceInr * 100);
  await query(
    `INSERT INTO payments (user_id, purpose, gateway, order_ref, amount_paise) VALUES ($1, 'upgrade', 'fake', $2, $3)`,
    [req.user!.id, orderRef, amountPaise],
  );
  res.status(201).json({ orderRef, amountPaise, currency: "INR", gateway: "fake" });
});

/** POST /api/agent/upgrade/confirm { orderRef } → TEST ONLY: marks the payment paid and upgrades the account. */
agentRouter.post("/upgrade/confirm", async (req, res) => {
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet.");
  const { orderRef } = parse(z.object({ orderRef: z.string().max(60) }), req.body);
  const userId = req.user!.id;

  await withTransaction(async (db) => {
    const paid = await db.query(
      `UPDATE payments SET status = 'paid', paid_at = now(), gateway_payment_id = 'test_' || order_ref
        WHERE order_ref = $1 AND user_id = $2 AND status = 'created' AND gateway = 'fake'
        RETURNING id`,
      [orderRef, userId],
    );
    if (paid.rowCount === 0) throw new HttpError(400, "This payment was not found or is already complete.");
    await db.query(
      `UPDATE users SET account_type = 'real', upgraded_at = now(), joining_date = coalesce(joining_date, current_date),
              updated_at = now()
        WHERE id = $1`,
      [userId],
    );
  });
  res.json({ accountType: "real" });
});
