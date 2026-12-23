import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { query, withTransaction } from "../db/pool.js";
import { maskAadhaar } from "../lib/aadhaar.js";
import { agentDetailsSchema, checkArea, checkTaken, identityColumns } from "../lib/agent-details.js";
import { activeDevices, DEVICE_COOKIE, deviceSlots } from "../lib/devices.js";
import { maskPan } from "../lib/pan.js";
import {
  APPLICATION_FEE_PAISE,
  GST_PERCENT,
  membershipYears,
  nextInvoiceNo,
  PLAN_CODES,
  PLANS,
  quote,
  toRupees,
  type PlanCode,
  type Quote,
} from "../lib/pricing.js";
import { GRACE_DAYS, lastRenewDaySql, TODAY_IST, upgradeDeadlineSql } from "../lib/membership.js";
import { deleteOtherSessions, SESSION_COOKIE } from "../lib/sessions.js";
import { getDefaultRadius } from "../lib/settings.js";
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

/** A quote in rupees, for the website. */
const quoteInr = (q: Quote) => ({
  priceInr: toRupees(q.pricePaise),
  walletUsedInr: toRupees(q.walletUsedPaise),
  taxableInr: toRupees(q.taxablePaise),
  gstInr: toRupees(q.gstPaise),
  totalInr: toRupees(q.totalPaise),
});

/*
 * Payments. For now only the test payment ("fake") exists. It is off in production unless PAYMENT_MODE=fake
 * is set on purpose (the owner chose that until Razorpay is added). With a real gateway an order must only
 * be marked paid after the gateway confirms it to the server (signature / webhook), never because the
 * browser says it was paid.
 */
const paymentsEnabled = () => env.paymentMode === "fake";

/** A membership can be renewed from this many days before it ends (and any time after). */
const RENEW_WINDOW_DAYS = 30;

/**
 * GET /api/agent/me → the agent's own profile, plan, wallet, prices and logged-in devices.
 * Aadhaar and PAN are only ever shown masked. `serverTime` lets the site show an accurate trial countdown.
 * Demo IDs: `profile.upgradeDeadline` is when the demo ID is deactivated if not upgraded (trial end +
 * GRACE_DAYS, or later after the office reactivated it); null until the application fee is paid.
 */
agentRouter.get("/me", async (req, res) => {
  const userId = req.user!.id;
  const { rows } = await query<
    Record<string, unknown> & {
      aadhaarLast4: string | null; panLast4: string | null; wallet: number; plan: PlanCode | null; ownRadius: number | null;
      membershipDaysLeft: number | null; lastRenewDay: string | null; deactivateOn: string | null;
    }
  >(
    `SELECT u.id, u.name, u.phone, u.email, u.agent_code AS "agentCode", u.account_status AS "accountStatus",
            u.account_type AS "accountType", u.signup_type AS "signupType", u.trial_ends_at AS "trialEndsAt",
            u.upgraded_at AS "upgradedAt", u.plan, u.wallet_paise AS wallet,
            u.application_fee_paid_at AS "applicationFeePaidAt", u.geofence_radius_m AS "ownRadius",
            to_char(u.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", u.gender, u.address, u.pincode,
            to_char(u.joining_date, 'YYYY-MM-DD') AS "joiningDate",
            to_char(u.membership_valid_till, 'YYYY-MM-DD') AS "membershipValidTill",
            CASE WHEN u.account_type = 'real' THEN u.membership_valid_till - ${TODAY_IST} END AS "membershipDaysLeft",
            to_char(${lastRenewDaySql("u")}, 'YYYY-MM-DD') AS "lastRenewDay",
            to_char(${lastRenewDaySql("u")} + 1, 'YYYY-MM-DD') AS "deactivateOn",
            CASE WHEN u.account_type = 'demo' THEN ${upgradeDeadlineSql("u")} END AS "upgradeDeadline",
            u.aadhaar_last4 AS "aadhaarLast4", u.pan_last4 AS "panLast4",
            u.latitude::float8 AS "latitude", u.longitude::float8 AS "longitude",
            u.created_at AS "createdAt", u.last_login_at AS "lastLoginAt",
            s.code AS "stateCode", u.operated_district_code AS "districtCode", u.operated_taluk_code AS "talukCode",
            u.operated_village_code AS "villageCode",
            s.name AS "state", d.name AS "district", t.name AS "taluk", v.name AS "village"
       FROM users u
       LEFT JOIN districts d ON d.code = u.operated_district_code
       LEFT JOIN states s ON s.code = d.state_code
       LEFT JOIN taluks t ON t.code = u.operated_taluk_code
       LEFT JOIN villages v ON v.code = u.operated_village_code
      WHERE u.id = $1`,
    [userId],
  );
  const { aadhaarLast4, panLast4, wallet, ownRadius, membershipDaysLeft: daysLeft, lastRenewDay, deactivateOn, ...profile } = rows[0]!;
  const slots = deviceSlots(profile.accountType === "real" ? profile.plan : null);

  const { rows: payments } = await query(
    `SELECT purpose, plan, amount_paise / 100.0 AS "totalInr", gst_paise / 100.0 AS "gstInr",
            price_paise / 100.0 AS "priceInr", wallet_used_paise / 100.0 AS "walletUsedInr", taxable_paise / 100.0 AS "taxableInr",
            invoice_no AS "invoiceNo", paid_at AS "paidAt"
       FROM payments WHERE user_id = $1 AND status = 'paid' ORDER BY paid_at DESC`,
    [userId],
  );

  res.json({
    profile: { ...profile, walletInr: toRupees(wallet), aadhaar: maskAadhaar(aadhaarLast4), pan: maskPan(panLast4) },
    devices: (await activeDevices(userId, currentDevice(req.cookies))).map(({ name, kind, lastSeenAt, current }) => ({
      name,
      kind,
      lastSeenAt,
      current,
    })),
    deviceSlots: slots,
    maxDevices: "any" in slots ? slots.any : slots.mobile + slots.desktop,
    geofenceRadiusM: ownRadius ?? (await getDefaultRadius()),
    trialMinutes: env.demoTrialMinutes,
    pricing: {
      gstPercent: GST_PERCENT,
      applicationFee: quoteInr(quote(APPLICATION_FEE_PAISE)),
      walletInr: toRupees(wallet),
      plans: PLAN_CODES.map((id) => ({
        id,
        devices: PLANS[id].devices,
        membershipYears: PLANS[id].membershipYears,
        ...quoteInr(quote(PLANS[id].pricePaise, wallet)),
      })),
    },
    // Full accounts with a 2 or 3 year term: days left (the last valid day counts; below 0 = expired).
    // `renewable`: renewal is open (from RENEW_WINDOW_DAYS before the end). Renewal costs the full plan price + GST.
    // Not renewed by `lastRenewDay` (end + GRACE_DAYS, or later if the office reactivated the account):
    // the account is deactivated on `deactivateOn` until the office reactivates it.
    membership: {
      validTill: profile.membershipValidTill ?? null,
      daysLeft,
      expired: daysLeft !== null && daysLeft < 0,
      renewable: daysLeft !== null && daysLeft <= RENEW_WINDOW_DAYS,
      renewWindowDays: RENEW_WINDOW_DAYS,
      graceDays: GRACE_DAYS,
      lastRenewDay: profile.accountType === "real" ? lastRenewDay : null,
      deactivateOn: profile.accountType === "real" ? deactivateOn : null,
      plans: PLAN_CODES.map((id) => ({ id, devices: PLANS[id].devices, membershipYears: PLANS[id].membershipYears, ...quoteInr(quote(PLANS[id].pricePaise)) })),
    },
    paymentsAvailable: paymentsEnabled(),
    // Amounts come back from Postgres as strings; payments made before 006 have no breakdown (null).
    payments: payments.map((p) => {
      const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
      return { ...p, totalInr: Number(p.totalInr), gstInr: num(p.gstInr), priceInr: num(p.priceInr), walletUsedInr: num(p.walletUsedInr), taxableInr: num(p.taxableInr) };
    }),
    serverTime: new Date(),
  });
});

/** POST /api/agent/devices/logout-others → logs this agent out everywhere except this device. */
agentRouter.post("/devices/logout-others", async (req, res) => {
  await deleteOtherSessions(req.user!.id, req.cookies[SESSION_COOKIE] as string);
  res.status(204).end();
});

const newOrderRef = (prefix: string) => `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomBytes(4).toString("hex").toUpperCase()}`;

type Purpose = "application_fee" | "upgrade" | "renewal";
const ORDER_PREFIX: Record<Purpose, string> = { application_fee: "GSA", upgrade: "GSU", renewal: "GSR" };

const createOrder = async (userId: number, purpose: Purpose, q: Quote, plan: PlanCode | null = null) => {
  const orderRef = newOrderRef(ORDER_PREFIX[purpose]);
  await query(
    `INSERT INTO payments (user_id, purpose, gateway, order_ref, amount_paise, plan, price_paise, wallet_used_paise, taxable_paise, gst_paise)
     VALUES ($1, $2, 'fake', $3, $4, $5, $6, $7, $8, $9)`,
    [userId, purpose, orderRef, q.totalPaise, plan, q.pricePaise, q.walletUsedPaise, q.taxablePaise, q.gstPaise],
  );
  return { orderRef, purpose, plan, currency: "INR", gateway: "fake", amountPaise: q.totalPaise, ...quoteInr(q) };
};

/** POST /api/agent/application-fee/order → starts paying the demo ID's application fee (₹150 + GST). */
agentRouter.post("/application-fee/order", async (req, res) => {
  const user = req.user!;
  if (user.accountType === "real") throw new HttpError(409, "Your account is already a full account.");
  if (user.feePaid) throw new HttpError(409, "The application fee is already paid.");
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet. Please call the Grama Sindhu office.");
  res.status(201).json(await createOrder(user.id, "application_fee", quote(APPLICATION_FEE_PAISE)));
});

/**
 * POST /api/agent/upgrade/order { plan, ...details, consent: true } → saves the agent's details and starts
 * paying for the plan (plan price − wallet, + GST). The account becomes full once the payment is confirmed.
 */
agentRouter.post("/upgrade/order", async (req, res) => {
  const user = req.user!;
  if (user.accountType === "real") throw new HttpError(409, "Your account is already a full account.");
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet. Please call the Grama Sindhu office.");

  const input = parse(
    agentDetailsSchema.extend({
      plan: z.enum(PLAN_CODES, "Choose a plan."),
      consent: z.literal(true, "Please accept to continue."),
    }),
    req.body,
  );
  const { rows } = await query<{ hasAadhaar: boolean; hasPan: boolean; wallet: number }>(
    `SELECT aadhaar_hash IS NOT NULL AS "hasAadhaar", pan_hash IS NOT NULL AS "hasPan", wallet_paise AS wallet FROM users WHERE id = $1`,
    [user.id],
  );
  const me = rows[0]!;
  const missing = [
    !input.aadhaar && !me.hasAadhaar && { field: "aadhaar", message: "Enter a valid 12-digit Aadhaar number." },
    !input.pan && !me.hasPan && { field: "pan", message: "Enter a valid PAN, e.g. ABCDE1234F." },
  ].filter((f): f is { field: string; message: string } => !!f);
  if (missing.length) throw new HttpError(400, missing[0]!.message, { fields: missing });
  await checkArea(input);
  await checkTaken(user.id, input);

  const identity = identityColumns(input);
  const extra = Object.keys(identity);
  await query(
    `UPDATE users SET name = $2, email = $3, date_of_birth = $4, gender = $5, address = $6,
            operated_district_code = $7, operated_taluk_code = $8, operated_village_code = $9, pincode = $10,
            consent_at = now(), updated_at = now()
            ${extra.map((c, i) => `, ${c} = $${11 + i}`).join("")}
      WHERE id = $1`,
    [
      user.id, input.name, input.email, input.dateOfBirth, input.gender, input.address,
      input.districtCode, input.talukCode, input.villageCode ?? null, input.pincode,
      ...Object.values(identity),
    ],
  );
  res.status(201).json(await createOrder(user.id, "upgrade", quote(PLANS[input.plan].pricePaise, me.wallet), input.plan));
});

/**
 * POST /api/agent/renew/order { plan } → starts renewing a full account's membership (full plan price + GST).
 * Open from RENEW_WINDOW_DAYS before the membership ends, and any time after. The agent may pick another plan.
 */
agentRouter.post("/renew/order", async (req, res) => {
  const user = req.user!;
  if (user.accountType !== "real") throw new HttpError(409, "Upgrade your account first.");
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet. Please call the Grama Sindhu office.");
  const { plan } = parse(z.object({ plan: z.enum(PLAN_CODES, "Choose a plan.") }), req.body);
  const { rows } = await query<{ daysLeft: number | null }>(
    `SELECT membership_valid_till - ${TODAY_IST} AS "daysLeft" FROM users WHERE id = $1`,
    [user.id],
  );
  const daysLeft = rows[0]?.daysLeft ?? null;
  if (daysLeft === null) throw new HttpError(409, "Your membership is permanent; it does not need renewing.");
  if (daysLeft > RENEW_WINDOW_DAYS) {
    throw new HttpError(409, `You can renew from ${RENEW_WINDOW_DAYS} days before your membership ends.`);
  }
  res.status(201).json(await createOrder(user.id, "renewal", quote(PLANS[plan].pricePaise), plan));
});

/**
 * POST /api/agent/payments/confirm { orderRef } → TEST ONLY: marks the payment paid, with an invoice number.
 * - Application fee: ₹150 goes into the wallet and the free trial starts.
 * - Upgrade: the account becomes full with the chosen plan, the wallet is used up, the registered centre is
 *   cleared (the next login saves it) and the agent is logged out everywhere, to log in again on an allowed device.
 * - Renewal: a new 2 or 3 year term from the old end date (or from today if it has already ended), or permanent
 *   for premium. If the plan changed, the agent is logged out everywhere (the device rules changed).
 */
agentRouter.post("/payments/confirm", async (req, res) => {
  if (!paymentsEnabled()) throw new HttpError(503, "Online payment is not available yet.");
  const { orderRef } = parse(z.object({ orderRef: z.string().max(60) }), req.body);
  const userId = req.user!.id;

  const result = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: number; purpose: Purpose; plan: PlanCode | null; price: number; walletUsed: number }>(
      `SELECT id, purpose, plan, price_paise AS price, wallet_used_paise AS "walletUsed"
         FROM payments WHERE order_ref = $1 AND user_id = $2 AND status = 'created' AND gateway = 'fake' FOR UPDATE`,
      [orderRef, userId],
    );
    const payment = rows[0];
    if (!payment) throw new HttpError(400, "This payment was not found or is already complete.");
    const { rows: users } = await db.query<{ accountType: string; feePaid: boolean; wallet: number; plan: PlanCode | null; daysLeft: number | null }>(
      `SELECT account_type AS "accountType", application_fee_paid_at IS NOT NULL AS "feePaid", wallet_paise AS wallet,
              plan, membership_valid_till - ${TODAY_IST} AS "daysLeft"
         FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const u = users[0]!;
    if (payment.purpose === "renewal") {
      if (u.accountType !== "real" || u.daysLeft === null || u.daysLeft > RENEW_WINDOW_DAYS) {
        throw new HttpError(409, "Your membership does not need renewing now.");
      }
    } else if (u.accountType === "real") throw new HttpError(409, "Your account is already a full account.");
    if (payment.purpose === "application_fee" && u.feePaid) throw new HttpError(409, "The application fee is already paid.");
    // The wallet was counted when the order was made; it must still be there.
    if (payment.purpose === "upgrade" && u.wallet < payment.walletUsed) throw new HttpError(409, "Your wallet has changed. Please start again.");

    const invoiceNo = await nextInvoiceNo(db);
    await db.query(
      `UPDATE payments SET status = 'paid', paid_at = now(), gateway_payment_id = 'test_' || order_ref, invoice_no = $2 WHERE id = $1`,
      [payment.id, invoiceNo],
    );
    if (payment.purpose === "application_fee") {
      await db.query(
        `UPDATE users SET application_fee_paid_at = now(), wallet_paise = wallet_paise + $2,
                trial_ends_at = now() + make_interval(mins => $3), updated_at = now()
          WHERE id = $1`,
        [userId, payment.price, env.demoTrialMinutes],
      );
    } else if (payment.purpose === "renewal") {
      // The new term follows the old one without a gap; after a lapse it starts today.
      const { rows: renewed } = await db.query<{ validTill: string | null }>(
        `UPDATE users SET plan = $2,
                membership_started_on = greatest(membership_valid_till, ${TODAY_IST}),
                membership_grace_until = NULL, deactivated_reason = NULL, deactivated_at = NULL,
                membership_valid_till = CASE WHEN $3::int IS NULL THEN NULL
                  ELSE (greatest(membership_valid_till, ${TODAY_IST}) + make_interval(years => $3::int))::date END,
                updated_at = now()
          WHERE id = $1
          RETURNING to_char(membership_valid_till, 'YYYY-MM-DD') AS "validTill"`,
        [userId, payment.plan, membershipYears(payment.plan)],
      );
      const planChanged = payment.plan !== u.plan;
      if (planChanged) await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
      return { purpose: payment.purpose, invoiceNo, loggedOut: planChanged, membershipValidTill: renewed[0]!.validTill };
    } else {
      // Membership: 2 or 3 years from today, or permanent (no end date) for premium.
      await db.query(
        `UPDATE users SET account_type = 'real', plan = $2, wallet_paise = wallet_paise - $3, upgraded_at = now(),
                joining_date = coalesce(joining_date, ${TODAY_IST}),
                membership_started_on = ${TODAY_IST},
                membership_valid_till = CASE WHEN $4::int IS NULL THEN NULL
                                             ELSE (${TODAY_IST} + make_interval(years => $4::int))::date END,
                latitude = NULL, longitude = NULL, location_accuracy_m = NULL, location_updated_at = now(), updated_at = now()
          WHERE id = $1`,
        [userId, payment.plan, payment.walletUsed, membershipYears(payment.plan)],
      );
      await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    }
    return { purpose: payment.purpose, invoiceNo, loggedOut: payment.purpose === "upgrade" };
  });
  res.json(result);
});
