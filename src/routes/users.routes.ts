import { Router, type Request } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { maskAadhaar } from "../lib/aadhaar.js";
import { agentDetailsPatchSchema, checkArea, checkTaken, identityColumns } from "../lib/agent-details.js";
import { nextAgentId } from "../lib/agent-id.js";
import { activeDevices, deviceSlots } from "../lib/devices.js";
import { maskPan } from "../lib/pan.js";
import { defaultPassword, hashPassword } from "../lib/password.js";
import { minPasswordLength, passwordProblem } from "../lib/password-rules.js";
import { membershipYears, PLAN_CODES, toRupees, type PlanCode } from "../lib/pricing.js";
import { getDefaultRadius } from "../lib/settings.js";
import { normalizePhone, PHONE_RE } from "../lib/phone.js";
import { ROLES, type RoleCode } from "../lib/roles.js";
import { GRACE_DAYS, lastRenewDaySql, TODAY_IST, upgradeDeadlineSql } from "../lib/membership.js";
import { parse } from "../lib/validate.js";
import { HttpError } from "../utils/http-error.js";

/**
 * /api/admin/users: logins for staff and agents. Mounted behind requireRole("admin", "mini_admin").
 * Admins manage everyone; mini admins manage telecallers and agents only.
 * Nobody can change their own role, deactivate themselves or reset their own password here,
 * so the last admin can never lock themselves out.
 */
export const usersRouter = Router();

const ROLE_CODES = ROLES.map((r) => r.code) as [RoleCode, ...RoleCode[]];

const manageableRoles = (req: Request): RoleCode[] => (req.user!.role === "admin" ? ROLE_CODES : ["telecaller", "agent"]);

const canManage = (req: Request, role: RoleCode) => manageableRoles(req).includes(role);

/** Optional Indian mobile number: "" clears it; accepts "+91 98765 43210", "09876543210" etc.; stored as 10 digits. */
const phoneSchema = z
  .string()
  .transform(normalizePhone)
  .refine((v) => v === "" || PHONE_RE.test(v), "Enter a valid 10-digit mobile number.")
  .transform((v) => v || null);

/** Optional email: "" clears it (agents only; staff log in with email, so they must have one). */
const emailSchema = z
  .union([z.literal(""), z.email("Enter a valid email address.").max(200)])
  .transform((v) => (v ? v.toLowerCase() : null));

const nameSchema = z.string().trim().min(2, "Enter the full name.").max(100);

const fieldError = (field: string, message: string) => new HttpError(400, message, { fields: [{ field, message }] });

/** Agents log in with their mobile number; office staff log in with their email. */
const checkLoginDetails = (role: RoleCode, email: string | null, phone: string | null) => {
  if (role === "agent" && !phone) throw fieldError("phone", "Agents log in with their mobile number, so it is required.");
  if (role !== "agent" && !email) throw fieldError("email", "Office staff log in with their email, so it is required.");
};

/** Turns a duplicate email or mobile number into a message on that field. */
const duplicateError = (err: unknown) => {
  const e = err as { code?: string; constraint?: string };
  if (e.code !== "23505") return err;
  if (e.constraint === "users_phone_key") return fieldError("phone", "Another user already has this mobile number.");
  return fieldError("email", "A user with this email already exists.");
};

const USER_COLUMNS = `
  u.id, u.agent_code AS "agentId", u.name, u.email, u.phone, r.code AS role, r.name AS "roleName", u.is_active AS "isActive",
  u.account_type AS "accountType", u.plan, u.latitude IS NOT NULL AS "hasLocation",
  u.last_login_at AS "lastLoginAt", u.created_at AS "createdAt", u.updated_at AS "updatedAt",
  u.deactivated_reason AS "deactivatedReason", to_char(u.membership_valid_till, 'YYYY-MM-DD') AS "membershipValidTill",
  coalesce(u.account_type = 'real' AND u.membership_valid_till < ${TODAY_IST}, false) AS "membershipExpired",
  CASE WHEN u.account_type = 'demo' THEN ${upgradeDeadlineSql("u")} END AS "upgradeDeadline"`;

type UserRow = {
  id: number;
  agentId: string | null;
  name: string;
  role: RoleCode;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  accountType: "demo" | "real";
  plan: PlanCode | null;
};

const findUser = async (id: number) => {
  const { rows } = await query<UserRow>(`SELECT ${USER_COLUMNS} FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, "User not found.");
  return rows[0];
};

const idParam = (req: Request) => parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;

/** GET /api/admin/users?role=&status=active|inactive|all&account=demo|real&q=&page=&pageSize= */
usersRouter.get("/", async (req, res) => {
  const f = parse(
    z.object({
      role: z.enum(ROLE_CODES).optional(),
      status: z.enum(["all", "active", "inactive"]).default("all"),
      account: z.enum(["demo", "real"]).optional(),
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(5).max(100).default(20),
    }),
    req.query,
  );

  const where: string[] = [];
  const params: unknown[] = [];
  const param = (value: unknown) => `$${params.push(value)}`;

  if (f.status !== "all") where.push(`u.is_active = ${param(f.status === "active")}`);
  if (f.account) where.push(`u.account_type = ${param(f.account)}`);
  if (f.q) {
    const like = param(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`);
    where.push(`(u.name ILIKE ${like} OR u.email ILIKE ${like} OR u.phone LIKE ${like} OR u.agent_code ILIKE ${like})`);
  }
  const baseWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // Per-role counts ignore the role filter, so every tab shows its number.
  const { rows: counts } = await query<{ role: string; count: number }>(
    `SELECT r.code AS role, count(*) AS count FROM users u JOIN roles r ON r.id = u.role_id ${baseWhere} GROUP BY r.code`,
    params,
  );

  const listWhere = f.role ? `${baseWhere ? `${baseWhere} AND` : "WHERE"} r.code = ${param(f.role)}` : baseWhere;
  const { rows: items } = await query(
    `SELECT ${USER_COLUMNS}, count(*) OVER () AS "total"
       FROM users u JOIN roles r ON r.id = u.role_id
       ${listWhere}
      ORDER BY u.is_active DESC, r.id, lower(u.name)
      LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
    params,
  );

  res.json({
    items: items.map(({ total: _t, ...rest }) => rest),
    total: (items[0]?.total as number | undefined) ?? 0,
    page: f.page,
    pageSize: f.pageSize,
    counts: Object.fromEntries(counts.map((c) => [c.role, c.count])),
    // Roles this user may give out, for the "Role" dropdown.
    assignableRoles: manageableRoles(req),
  });
});

/** POST /api/admin/users { name, email, phone?, role } → { user, password }: the default password (first name + @123), shown once. */
usersRouter.post("/", async (req, res) => {
  const input = parse(
    z.object({
      name: nameSchema,
      email: emailSchema.optional(),
      phone: phoneSchema.optional(),
      role: z.enum(ROLE_CODES, "Choose a role."),
    }),
    req.body,
  );
  if (!canManage(req, input.role)) throw new HttpError(403, "You cannot create users with this role.");
  checkLoginDetails(input.role, input.email ?? null, input.phone ?? null);

  const password = defaultPassword(input.name);
  let id: number;
  try {
    // Agents get the next agent ID (GSDID0001, ...); office staff have none.
    const agentId = input.role === "agent" ? await nextAgentId() : null;
    const { rows } = await query<{ id: number }>(
      `INSERT INTO users (name, email, phone, password_hash, role_id, agent_code)
       VALUES ($1, $2, $3, $4, (SELECT id FROM roles WHERE code = $5), $6)
       RETURNING id`,
      [input.name, input.email ?? null, input.phone ?? null, await hashPassword(password), input.role, agentId],
    );
    id = rows[0]!.id;
  } catch (err) {
    throw duplicateError(err);
  }
  res.status(201).json({ user: await findUser(id), password });
});

/**
 * GET /api/admin/users/:id/details → everything about one user. For agents also their profile, plan, wallet,
 * login radius, logged-in devices and payments. Aadhaar and PAN are shown masked only.
 */
usersRouter.get("/:id/details", async (req, res) => {
  const user = await findUser(idParam(req));
  if (user.role !== "agent") return res.json({ user, agent: null });

  const { rows } = await query<Record<string, unknown> & { aadhaarLast4: string | null; panLast4: string | null; wallet: number }>(
    `SELECT to_char(u.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", u.gender, u.address, u.pincode,
            s.code AS "stateCode", u.operated_district_code AS "districtCode", u.operated_taluk_code AS "talukCode",
            u.operated_village_code AS "villageCode", s.name AS "state", d.name AS "district", t.name AS "taluk", v.name AS "village",
            u.aadhaar_last4 AS "aadhaarLast4", u.pan_last4 AS "panLast4",
            u.signup_type AS "signupType", u.wallet_paise AS wallet, u.application_fee_paid_at AS "applicationFeePaidAt",
            u.trial_ends_at AS "trialEndsAt", u.upgraded_at AS "upgradedAt",
            to_char(u.membership_valid_till, 'YYYY-MM-DD') AS "membershipValidTill",
            CASE WHEN u.account_type = 'real' AND u.membership_valid_till IS NOT NULL
                 THEN to_char(${lastRenewDaySql("u")}, 'YYYY-MM-DD') END AS "lastRenewDay",
            CASE WHEN u.account_type = 'demo' THEN ${upgradeDeadlineSql("u")} END AS "upgradeDeadline",
            u.deactivated_reason AS "deactivatedReason", u.deactivated_at AS "deactivatedAt",
            u.geofence_radius_m AS "radiusM", u.latitude::float8 AS latitude, u.longitude::float8 AS longitude,
            u.location_updated_at AS "locationUpdatedAt"
       FROM users u
       LEFT JOIN districts d ON d.code = u.operated_district_code
       LEFT JOIN states s ON s.code = d.state_code
       LEFT JOIN taluks t ON t.code = u.operated_taluk_code
       LEFT JOIN villages v ON v.code = u.operated_village_code
      WHERE u.id = $1`,
    [user.id],
  );
  const { aadhaarLast4, panLast4, wallet, ...agent } = rows[0]!;
  const { rows: payments } = await query(
    `SELECT purpose, plan, amount_paise / 100.0 AS "totalInr", status, invoice_no AS "invoiceNo", created_at AS "createdAt", paid_at AS "paidAt"
       FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [user.id],
  );
  const slots = deviceSlots(user.accountType === "real" ? user.plan : null);
  res.json({
    user,
    agent: {
      ...agent,
      aadhaar: maskAadhaar(aadhaarLast4),
      pan: maskPan(panLast4),
      walletInr: toRupees(wallet),
      defaultRadiusM: await getDefaultRadius(),
      graceDays: GRACE_DAYS,
      deviceSlots: slots,
      devices: (await activeDevices(user.id, null)).map(({ name, kind, lastSeenAt }) => ({ name, kind, lastSeenAt })),
      payments: payments.map((p) => ({ ...p, totalInr: Number(p.totalInr) })),
    },
  });
});

/**
 * PATCH /api/admin/users/:id { name?, email?, phone?, role?, isActive?, resetLocation?, ...agent fields }
 * resetLocation (agents): forgets the registered centre location; the agent's next login saves a new one.
 * Agent fields: dateOfBirth, gender, aadhaar, pan, address, stateCode + districtCode + talukCode (+ villageCode),
 * pincode, plan (null = any 2 devices), accountType, geofenceRadiusM (null = the default for everyone).
 * Changing the plan or account type logs the agent out everywhere, so the new device rules apply at once.
 */
usersRouter.patch("/:id", async (req, res) => {
  const target = await findUser(idParam(req));
  const input = parse(
    agentDetailsPatchSchema.extend({
      name: nameSchema.optional(),
      email: emailSchema.optional(),
      phone: phoneSchema.optional(),
      role: z.enum(ROLE_CODES).optional(),
      isActive: z.boolean().optional(),
      resetLocation: z.boolean().optional(),
      plan: z.enum(PLAN_CODES).nullable().optional(),
      accountType: z.enum(["demo", "real"]).optional(),
      geofenceRadiusM: z.number().int().min(50, "Use at least 50 metres.").max(100_000, "Use at most 100 km.").nullable().optional(),
    }),
    req.body,
  );
  const agentFields = (
    ["dateOfBirth", "gender", "aadhaar", "pan", "address", "stateCode", "districtCode", "talukCode", "villageCode", "pincode", "plan", "accountType", "geofenceRadiusM"] as const
  ).filter((k) => input[k] !== undefined);
  if ((input.resetLocation || agentFields.length) && target.role !== "agent") {
    throw new HttpError(400, "Only agents have a profile, plan and registered location.");
  }
  // Demo accounts belong to agents; they cannot be turned into staff.
  if (input.role && input.role !== "agent" && target.accountType === "demo") {
    throw new HttpError(400, "A demo account cannot be given a staff role.");
  }

  if (!canManage(req, target.role)) throw new HttpError(403, "You cannot change this user.");
  if (input.role && !canManage(req, input.role)) throw new HttpError(403, "You cannot give this role.");
  if (target.id === req.user!.id && ((input.role && input.role !== target.role) || input.isActive === false)) {
    throw new HttpError(400, "You cannot change your own role or deactivate yourself.");
  }
  checkLoginDetails(
    input.role ?? target.role,
    input.email !== undefined ? input.email : target.email,
    input.phone !== undefined ? input.phone : target.phone,
  );
  const areaGiven = [input.stateCode, input.districtCode, input.talukCode].filter((v) => v !== undefined).length;
  if (areaGiven && areaGiven < 3) throw new HttpError(400, "Choose the state, district and taluk together.");
  if (areaGiven) await checkArea({ stateCode: input.stateCode!, districtCode: input.districtCode!, talukCode: input.talukCode!, villageCode: input.villageCode });
  if (input.aadhaar || input.pan) await checkTaken(target.id, { aadhaar: input.aadhaar, pan: input.pan });

  // A staff member turned into an agent gets the next agent ID.
  const newAgentId = input.role === "agent" && !target.agentId ? await nextAgentId() : null;

  try {
    await query(
      `UPDATE users SET
         agent_code = coalesce(agent_code, $10),
         name = coalesce($2, name),
         phone = CASE WHEN $3 THEN $4 ELSE phone END,
         role_id = coalesce((SELECT id FROM roles WHERE code = $5), role_id),
         is_active = coalesce($6, is_active),
         email = CASE WHEN $7 THEN $8 ELSE email END,
         latitude = CASE WHEN $9 THEN NULL ELSE latitude END,
         longitude = CASE WHEN $9 THEN NULL ELSE longitude END,
         location_accuracy_m = CASE WHEN $9 THEN NULL ELSE location_accuracy_m END,
         location_updated_at = CASE WHEN $9 THEN now() ELSE location_updated_at END,
         updated_at = now()
       WHERE id = $1`,
      [
        target.id,
        input.name ?? null,
        input.phone !== undefined,
        input.phone ?? null,
        input.role ?? null,
        input.isActive ?? null,
        input.email !== undefined,
        input.email ?? null,
        input.resetLocation === true,
        newAgentId,
      ],
    );

    // Agent profile, plan and radius: only the fields that were sent.
    const set: Record<string, unknown> = {};
    if (input.dateOfBirth !== undefined) set.date_of_birth = input.dateOfBirth || null;
    if (input.gender !== undefined) set.gender = input.gender || null;
    if (input.address !== undefined) set.address = input.address || null;
    if (input.pincode !== undefined) set.pincode = input.pincode || null;
    if (areaGiven) {
      set.operated_district_code = input.districtCode;
      set.operated_taluk_code = input.talukCode;
      set.operated_village_code = input.villageCode ?? null;
    }
    if (input.plan !== undefined) set.plan = input.plan;
    if (input.geofenceRadiusM !== undefined) set.geofence_radius_m = input.geofenceRadiusM;
    Object.assign(set, identityColumns(input));
    const keys = Object.keys(set);
    const typeSql =
      input.accountType === "real"
        ? ", account_type = 'real', upgraded_at = coalesce(upgraded_at, now()), joining_date = coalesce(joining_date, current_date)"
        : input.accountType === "demo"
          ? ", account_type = 'demo'"
          : "";
    if (keys.length || typeSql) {
      await query(
        `UPDATE users SET updated_at = now()${keys.map((k, i) => `, ${k} = $${i + 2}`).join("")}${typeSql} WHERE id = $1`,
        [target.id, ...Object.values(set)],
      );
    }
  } catch (err) {
    throw duplicateError(err);
  }
  // A deactivated user is logged out everywhere at once; so is an agent whose device rules changed.
  const planChanged = (input.plan !== undefined && input.plan !== target.plan) || (input.accountType !== undefined && input.accountType !== target.accountType);
  if (input.isActive === false || planChanged) await query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
  // The membership end follows the plan, counted from the start of the current term (the upgrade or the last
  // renewal): 2 or 3 years, or none (premium is permanent).
  if (planChanged) {
    await query(
      `UPDATE users SET
         membership_started_on = CASE WHEN account_type = 'real'
              THEN coalesce(membership_started_on, (upgraded_at AT TIME ZONE 'Asia/Kolkata')::date, ${TODAY_IST}) END,
         membership_valid_till = CASE WHEN account_type = 'real' AND $2::int IS NOT NULL
              THEN (coalesce(membership_started_on, (upgraded_at AT TIME ZONE 'Asia/Kolkata')::date, ${TODAY_IST})
                    + make_interval(years => $2::int))::date END
        WHERE id = $1`,
      [target.id, membershipYears(input.plan !== undefined ? input.plan : target.plan)],
    );
  }
  // Who turned the account off is kept. Reactivating an agent whose membership has ended gives them
  // GRACE_DAYS from today to log in and renew, and a demo ID whose trial has ended GRACE_DAYS from now to
  // upgrade; otherwise the hourly check would turn it off again.
  if (input.isActive === false && target.isActive) {
    await query("UPDATE users SET deactivated_reason = 'office', deactivated_at = now() WHERE id = $1", [target.id]);
  } else if (input.isActive === true && !target.isActive) {
    await query(
      `UPDATE users SET deactivated_reason = NULL, deactivated_at = NULL,
         membership_grace_until = CASE WHEN account_type = 'real' AND membership_valid_till < ${TODAY_IST}
                                       THEN ${TODAY_IST} + ${GRACE_DAYS} ELSE membership_grace_until END,
         trial_grace_until = CASE WHEN account_type = 'demo' AND trial_ends_at < now()
                                  THEN now() + interval '${GRACE_DAYS} days' ELSE trial_grace_until END
        WHERE id = $1`,
      [target.id],
    );
  }

  res.json({ user: await findUser(target.id) });
});

/**
 * POST /api/admin/users/:id/reset-password { password? } → logs the user out everywhere.
 * With a password: sets that one (agents 6+ characters, staff 10+). Without: back to the default password
 * (first name + @123), returned once.
 */
usersRouter.post("/:id/reset-password", async (req, res) => {
  const target = await findUser(idParam(req));
  if (!canManage(req, target.role)) throw new HttpError(403, "You cannot change this user.");
  if (target.id === req.user!.id) throw new HttpError(400, "You cannot reset your own password here.");
  const { password: chosen } = parse(z.object({ password: z.string().max(200).optional() }), req.body ?? {});
  if (chosen !== undefined) {
    const problem = passwordProblem(chosen, { minLength: minPasswordLength(target.role) });
    if (problem) throw new HttpError(400, problem, { fields: [{ field: "password", message: problem }] });
  }

  const password = chosen ?? defaultPassword(target.name);
  await query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [target.id, await hashPassword(password)]);
  await query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
  res.json(chosen === undefined ? { password } : {});
});