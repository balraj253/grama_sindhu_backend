import { Router, type Request } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { MANAGER_ROLES, STAFF_ROLES } from "../lib/roles.js";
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
  e.assigned_to AS "assignedTo", u.name AS "assignedToName"`;

const ENQUIRY_JOINS = `
  JOIN states s ON s.code = e.state_code
  JOIN districts d ON d.code = e.district_code
  JOIN taluks t ON t.code = e.taluk_code
  LEFT JOIN villages v ON v.code = e.village_code
  LEFT JOIN users u ON u.id = e.assigned_to`;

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

/** GET /api/admin/enquiries/:id */
adminRouter.get("/enquiries/:id", async (req, res) => {
  res.json({ enquiry: await findEnquiry(req) });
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
    if (input.assignedTo !== null) {
      const { rows } = await query(
        "SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND u.is_active AND r.code = ANY($2)",
        [input.assignedTo, STAFF_ROLES],
      );
      if (!rows.length) throw new HttpError(400, "That staff member was not found.");
    }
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
