import { Router, type Request } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { query, withTransaction } from "../db/pool.js";
import { nextAgentId } from "../lib/agent-id.js";
import { upgradeDeadlineSql } from "../lib/membership.js";
import { defaultPassword, hashPassword } from "../lib/password.js";
import { MANAGER_ROLES, STAFF_ROLES } from "../lib/roles.js";
import { getDefaultRadius, setDefaultRadius } from "../lib/settings.js";
import { parse } from "../lib/validate.js";
import { requireRole } from "../middleware/auth.js";
import { HttpError } from "../utils/http-error.js";
import { usersRouter } from "./users.routes.js";

export const ENQUIRY_STATUSES = ["new", "contacted", "follow_up", "converted", "not_interested", "closed"] as const;

/** Staff area: admins, mini admins and telecallers (not agents). Telecallers only see enquiries assigned to them. */
export const adminRouter = Router();

adminRouter.use(requireRole(...STAFF_ROLES), (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const isManager = (req: Request) => MANAGER_ROLES.includes(req.user!.role);

const ENQUIRY_COLUMNS = `
  e.id, e.reference, e.applicant_name AS "name", e.phone, e.email, e.profession,
  e.profession_other AS "professionOther", e.pincode, e.area_available AS "areaAvailable",
  e.status, e.notes, e.language, e.created_at AS "createdAt", e.updated_at AS "updatedAt",
  s.name AS "state", d.name AS "district", t.name AS "taluk", v.name AS "village",
  e.assigned_to AS "assignedTo", u.name AS "assignedToName",
  e.demo_user_id AS "demoUserId", du.agent_code AS "demoId", e.demo_created_at AS "demoCreatedAt",
  du.account_type AS "demoAccountType", du.plan AS "demoPlan",
  (SELECT sum(p.amount_paise) / 100.0 FROM payments p
    WHERE p.user_id = e.demo_user_id AND p.purpose = 'upgrade' AND p.status = 'paid')::float8 AS "upgradeInr"`;

const ENQUIRY_JOINS = `
  JOIN states s ON s.code = e.state_code
  JOIN districts d ON d.code = e.district_code
  JOIN taluks t ON t.code = e.taluk_code
  LEFT JOIN villages v ON v.code = e.village_code
  LEFT JOIN users u ON u.id = e.assigned_to
  LEFT JOIN users du ON du.id = e.demo_user_id`;

/** GET /api/admin/enquiries?status=&q=&assigned=all|me|unassigned&page=&pageSize= */
adminRouter.get("/enquiries", async (req, res) => {
  const f = parse(
    z.object({
      status: z.enum(ENQUIRY_STATUSES).optional(),
      q: z.string().trim().max(100).optional(),
      assigned: z.enum(["all", "me", "unassigned"]).default("all"),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(5).max(100).default(20),
    }),
    req.query,
  );

  // Filters shared by the list and the per-status counts.
  const where: string[] = [];
  const params: unknown[] = [];
  /** Adds a query parameter and returns its $n placeholder. */
  const param = (value: unknown) => `$${params.push(value)}`;

  if (!isManager(req) || f.assigned === "me") where.push(`e.assigned_to = ${param(req.user!.id)}`);
  else if (f.assigned === "unassigned") where.push("e.assigned_to IS NULL");
  if (f.q) {
    const like = param(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`);
    const exact = param(f.q);
    where.push(
      `(e.applicant_name ILIKE ${like} OR e.phone LIKE ${like} OR e.reference ILIKE ${like}
        OR e.email ILIKE ${like} OR e.pincode = ${exact})`,
    );
  }
  const baseWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const { rows: counts } = await query<{ status: string; count: number }>(
    `SELECT e.status, count(*) AS count FROM enquiries e ${baseWhere} GROUP BY e.status`,
    params,
  );

  // Status filter applies to the list only, so the counts above still show every status.
  const listWhere = f.status ? `${baseWhere ? `${baseWhere} AND` : "WHERE"} e.status = ${param(f.status)}` : baseWhere;
  const { rows: items } = await query(
    `SELECT ${ENQUIRY_COLUMNS}, count(*) OVER () AS "total"
       FROM enquiries e ${ENQUIRY_JOINS}
       ${listWhere}
      ORDER BY e.created_at DESC
      LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
    params,
  );

  const total = (items[0]?.total as number | undefined) ?? 0;
  res.json({
    items: items.map(({ total: _t, ...rest }) => rest),
    total,
    page: f.page,
    pageSize: f.pageSize,
    counts: Object.fromEntries(counts.map((c) => [c.status, c.count])),
  });
});

const findEnquiry = async (req: Request) => {
  const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
  const { rows } = await query(`SELECT ${ENQUIRY_COLUMNS} FROM enquiries e ${ENQUIRY_JOINS} WHERE e.id = $1`, [id]);
  const enquiry = rows[0];
  if (!enquiry || (!isManager(req) && enquiry.assignedTo !== req.user!.id)) {
    throw new HttpError(404, "Enquiry not found.");
  }
  return enquiry;
};

/** Enquiries can be assigned to active office staff (usually telecallers), never to agents. */
const checkAssignee = async (userId: number) => {
  const { rows } = await query(
    "SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND u.is_active AND r.code = ANY($2)",
    [userId, STAFF_ROLES],
  );
  if (!rows.length) throw new HttpError(400, "That staff member was not found.");
};

/**
 * POST /api/admin/enquiries/assign { ids, assignedTo } → assigns many enquiries to one staff member at once
 * (assignedTo null: back to "not assigned"). Admins and mini admins only.
 */
adminRouter.post("/enquiries/assign", requireRole(...MANAGER_ROLES), async (req, res) => {
  const input = parse(
    z.object({
      ids: z.array(z.number().int().positive()).min(1, "Choose at least one enquiry.").max(500, "Choose at most 500 enquiries at a time."),
      assignedTo: z.number().int().positive().nullable(),
    }),
    req.body,
  );
  if (input.assignedTo !== null) await checkAssignee(input.assignedTo);

  const { rowCount } = await query(
    "UPDATE enquiries SET assigned_to = $2, updated_at = now() WHERE id = ANY($1::bigint[]) AND assigned_to IS DISTINCT FROM $2",
    [[...new Set(input.ids)], input.assignedTo],
  );
  res.json({ updated: rowCount ?? 0 });
});

/** GET /api/admin/enquiries/:id */
adminRouter.get("/enquiries/:id", async (req, res) => {
  res.json({ enquiry: await findEnquiry(req) });
});

/**
 * GET /api/admin/enquiries/:id/account → what happened to the demo ID made from this enquiry: account type,
 * plan, fee / upgrade / membership dates and every paid payment with its breakdown (price, Demo ID amount
 * adjusted, GST, total, invoice). The telecaller it is assigned to sees it too. `account` is null without a demo ID.
 */
adminRouter.get("/enquiries/:id/account", async (req, res) => {
  const enquiry = (await findEnquiry(req)) as { demoUserId: number | null };
  if (!enquiry.demoUserId) return res.json({ account: null });
  const { rows } = await query(
    `SELECT u.agent_code AS "agentId", u.account_type AS "accountType", u.plan, u.is_active AS "isActive",
            u.application_fee_paid_at AS "applicationFeePaidAt", u.trial_ends_at AS "trialEndsAt", u.upgraded_at AS "upgradedAt",
            to_char(u.membership_valid_till, 'YYYY-MM-DD') AS "membershipValidTill",
            u.deactivated_reason AS "deactivatedReason",
            CASE WHEN u.account_type = 'demo' THEN ${upgradeDeadlineSql("u")} END AS "upgradeDeadline"
       FROM users u WHERE u.id = $1`,
    [enquiry.demoUserId],
  );
  if (!rows[0]) return res.json({ account: null });
  const { rows: payments } = await query(
    `SELECT purpose, plan, invoice_no AS "invoiceNo", paid_at AS "paidAt",
            price_paise / 100.0 AS "priceInr", wallet_used_paise / 100.0 AS "walletUsedInr",
            gst_paise / 100.0 AS "gstInr", amount_paise / 100.0 AS "totalInr"
       FROM payments WHERE user_id = $1 AND status = 'paid' ORDER BY paid_at`,
    [enquiry.demoUserId],
  );
  // Amounts come back from Postgres as strings; payments made before 006 have no breakdown (null).
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  res.json({
    account: {
      ...rows[0],
      payments: payments.map((p) => ({ ...p, priceInr: num(p.priceInr), walletUsedInr: num(p.walletUsedInr), gstInr: num(p.gstInr), totalInr: Number(p.totalInr) })),
    },
  });
});

/** PATCH /api/admin/enquiries/:id { status?, notes?, assignedTo? (admins and mini admins only) } */
adminRouter.patch("/enquiries/:id", async (req, res) => {
  const enquiry = await findEnquiry(req);
  const input = parse(
    z.object({
      status: z.enum(ENQUIRY_STATUSES).optional(),
      notes: z.string().max(5000).optional(),
      assignedTo: z.number().int().positive().nullable().optional(),
    }),
    req.body,
  );

  if (input.assignedTo !== undefined) {
    if (!isManager(req)) throw new HttpError(403, "Only admins and mini admins can assign enquiries.");
    if (input.assignedTo !== null) await checkAssignee(input.assignedTo);
  }

  await query(
    `UPDATE enquiries SET
       status = coalesce($2, status),
       notes = coalesce($3, notes),
       assigned_to = CASE WHEN $4 THEN $5::bigint ELSE assigned_to END,
       updated_at = now()
     WHERE id = $1`,
    [enquiry.id, input.status ?? null, input.notes ?? null, input.assignedTo !== undefined, input.assignedTo ?? null],
  );
  req.params.id = String(enquiry.id);
  res.json({ enquiry: await findEnquiry(req) });
});

/*
 * Demo IDs. A telecaller (or an admin) creates the agent's login from the enquiry: the agent logs in with the
 * enquiry's mobile number and a generated password, which is shown once so it can be shared with the agent.
 * The free trial starts at the agent's first login (see /auth/agent-login).
 */

/**
 * Login details to share with the agent. `language` (the enquiry's) and `trialMinutes` are for the message
 * the telecaller copies.
 */
type DemoLogin = { demoId: string; name: string; phone: string; password: string; language: string; trialMinutes: number };

/** POST /api/admin/enquiries/:id/demo-id → { login, enquiry }: creates the demo ID for this enquiry. */
adminRouter.post("/enquiries/:id/demo-id", async (req, res) => {
  const enquiry = await findEnquiry(req);
  // Default password: first name + @123 (e.g. Ramesh@123).
  const password = defaultPassword(enquiry.name);
  const passwordHash = await hashPassword(password);

  let login: DemoLogin;
  try {
    login = await withTransaction(async (db) => {
      // Locked, so two clicks (or two telecallers) cannot create two demo IDs for one enquiry.
      const { rows } = await db.query<{
        id: number;
        name: string;
        phone: string;
        email: string | null;
        district: number;
        taluk: number;
        village: number | null;
        pincode: string;
        language: string;
        demoUserId: number | null;
      }>(
        `SELECT id, applicant_name AS name, phone, email, district_code AS district, taluk_code AS taluk,
                village_code AS village, pincode, language, demo_user_id AS "demoUserId"
           FROM enquiries WHERE id = $1 FOR UPDATE`,
        [enquiry.id],
      );
      const e = rows[0]!;
      if (e.demoUserId) {
        throw new HttpError(409, "A demo ID was already created for this enquiry.", { code: "demo_exists" });
      }

      // Agents log in with their mobile number, so it must not belong to another account.
      const { rows: taken } = await db.query<{ agentCode: string | null }>(
        `SELECT agent_code AS "agentCode" FROM users WHERE phone = $1`,
        [e.phone],
      );
      if (taken[0]) {
        throw new HttpError(
          409,
          taken[0].agentCode
            ? `This mobile number already has an account (${taken[0].agentCode}).`
            : "This mobile number already belongs to another account.",
          { code: "phone_taken", demoId: taken[0].agentCode },
        );
      }
      // The email is optional for agents: keep it only when no other account uses it.
      const { rows: emailTaken } = e.email
        ? await db.query("SELECT 1 FROM users WHERE lower(email) = lower($1)", [e.email])
        : { rows: [] };

      const demoId = await nextAgentId(db);
      const { rows: created } = await db.query<{ id: number }>(
        `INSERT INTO users (
           name, phone, email, password_hash, role_id, account_type, signup_type, agent_code,
           operated_district_code, operated_taluk_code, operated_village_code, pincode)
         VALUES ($1, $2, $3, $4, (SELECT id FROM roles WHERE code = 'agent'), 'demo', 'enquiry', $5, $6, $7, $8, $9)
         RETURNING id`,
        [e.name, e.phone, emailTaken.length ? null : e.email, passwordHash, demoId, e.district, e.taluk, e.village, e.pincode],
      );
      await db.query(
        `UPDATE enquiries SET demo_user_id = $2, demo_created_at = now(), demo_created_by = $3, status = 'converted',
                updated_at = now()
          WHERE id = $1`,
        [e.id, created[0]!.id, req.user!.id],
      );
      return { demoId, name: e.name, phone: e.phone, password, language: e.language, trialMinutes: env.demoTrialMinutes };
    });
  } catch (err) {
    // The same mobile number was registered at the same moment.
    if ((err as { code?: string }).code === "23505") {
      throw new HttpError(409, "This mobile number already belongs to another account.", { code: "phone_taken" });
    }
    throw err;
  }
  res.status(201).json({ login, enquiry: await findEnquiry(req) });
});

/**
 * POST /api/admin/enquiries/:id/demo-id/reset-password → { login }: a new password for this enquiry's demo ID,
 * when the first one was lost. Logs the agent out everywhere. Telecallers can do this only while the account is
 * still a demo; once it is a full (paid) account, only admins and mini admins can (here or on the Users page).
 */
adminRouter.post("/enquiries/:id/demo-id/reset-password", async (req, res) => {
  const enquiry = await findEnquiry(req);
  if (!enquiry.demoUserId) throw new HttpError(404, "No demo ID has been created for this enquiry yet.");

  // Back to the default password: first name (as on the account now) + @123.
  const { rows: current } = await query<{ name: string }>("SELECT name FROM users WHERE id = $1", [enquiry.demoUserId]);
  if (!current[0]) throw new HttpError(404, "This demo ID no longer exists.");
  const password = defaultPassword(current[0].name);
  const { rows } = await query<{ demoId: string; name: string; phone: string }>(
    `UPDATE users SET password_hash = $2, updated_at = now()
      WHERE id = $1 AND role_id = (SELECT id FROM roles WHERE code = 'agent') AND (account_type = 'demo' OR $3)
      RETURNING agent_code AS "demoId", name, phone`,
    [enquiry.demoUserId, await hashPassword(password), isManager(req)],
  );
  if (!rows[0]) throw new HttpError(403, "This is now a full account. Ask an admin to reset its password.");
  await query("DELETE FROM sessions WHERE user_id = $1", [enquiry.demoUserId]);
  res.json({
    login: { ...rows[0], password, language: enquiry.language, trialMinutes: env.demoTrialMinutes } satisfies DemoLogin,
  });
});

/** Users page: admins and mini admins only. */
adminRouter.use("/users", requireRole(...MANAGER_ROLES), usersRouter);

/** GET /api/admin/staff: active office staff (no agents), for the "assign to" dropdown (admins and mini admins). */
adminRouter.get("/staff", requireRole(...MANAGER_ROLES), async (_req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, r.code AS role, r.name AS "roleName"
       FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.is_active AND r.code = ANY($1) ORDER BY r.id, u.name`,
    [STAFF_ROLES],
  );
  res.json({ items: rows });
});

/** GET /api/admin/settings → { geofenceRadiusM }: the default login radius for full accounts (admins and mini admins). */
adminRouter.get("/settings", requireRole(...MANAGER_ROLES), async (_req, res) => {
  res.json({ geofenceRadiusM: await getDefaultRadius() });
});

/** PUT /api/admin/settings { geofenceRadiusM } → changes the default login radius (admins only). */
adminRouter.put("/settings", requireRole("admin"), async (req, res) => {
  const { geofenceRadiusM } = parse(
    z.object({ geofenceRadiusM: z.number().int().min(50, "Use at least 50 metres.").max(100_000, "Use at most 100 km.") }),
    req.body,
  );
  await setDefaultRadius(geofenceRadiusM, req.user!.id);
  res.json({ geofenceRadiusM });
});