import { Router, type Request } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { generatePassword, hashPassword } from "../lib/password.js";
import { normalizePhone, PHONE_RE } from "../lib/phone.js";
import { ROLES, type RoleCode } from "../lib/roles.js";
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
  u.id, u.name, u.email, u.phone, r.code AS role, r.name AS "roleName", u.is_active AS "isActive",
  u.account_type AS "accountType", u.latitude IS NOT NULL AS "hasLocation",
  u.last_login_at AS "lastLoginAt", u.created_at AS "createdAt", u.updated_at AS "updatedAt"`;

type UserRow = {
  id: number;
  role: RoleCode;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  accountType: "demo" | "real";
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
    where.push(`(u.name ILIKE ${like} OR u.email ILIKE ${like} OR u.phone LIKE ${like})`);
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

/** POST /api/admin/users { name, email, phone?, role } → { user, password } (the password is shown once). */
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

  const password = generatePassword();
  let id: number;
  try {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO users (name, email, phone, password_hash, role_id)
       VALUES ($1, $2, $3, $4, (SELECT id FROM roles WHERE code = $5))
       RETURNING id`,
      [input.name, input.email ?? null, input.phone ?? null, await hashPassword(password), input.role],
    );
    id = rows[0]!.id;
  } catch (err) {
    throw duplicateError(err);
  }
  res.status(201).json({ user: await findUser(id), password });
});

/**
 * PATCH /api/admin/users/:id { name?, email?, phone?, role?, isActive?, resetLocation? }
 * resetLocation (agents): forgets the registered centre location; the agent's next login saves a new one.
 */
usersRouter.patch("/:id", async (req, res) => {
  const target = await findUser(idParam(req));
  const input = parse(
    z.object({
      name: nameSchema.optional(),
      email: emailSchema.optional(),
      phone: phoneSchema.optional(),
      role: z.enum(ROLE_CODES).optional(),
      isActive: z.boolean().optional(),
      resetLocation: z.boolean().optional(),
    }),
    req.body,
  );
  if (input.resetLocation && target.role !== "agent") throw new HttpError(400, "Only agents have a registered location.");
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

  try {
    await query(
      `UPDATE users SET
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
      ],
    );
  } catch (err) {
    throw duplicateError(err);
  }
  // A deactivated user is logged out everywhere at once.
  if (input.isActive === false) await query("DELETE FROM sessions WHERE user_id = $1", [target.id]);

  res.json({ user: await findUser(target.id) });
});

/** POST /api/admin/users/:id/reset-password → { password } (shown once). Logs the user out everywhere. */
usersRouter.post("/:id/reset-password", async (req, res) => {
  const target = await findUser(idParam(req));
  if (!canManage(req, target.role)) throw new HttpError(403, "You cannot change this user.");
  if (target.id === req.user!.id) throw new HttpError(400, "You cannot reset your own password here.");

  const password = generatePassword();
  await query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [target.id, await hashPassword(password)]);
  await query("DELETE FROM sessions WHERE user_id = $1", [target.id]);
  res.json({ password });
});
