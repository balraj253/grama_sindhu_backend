import { createHash, randomBytes } from "node:crypto";
import { env } from "../config/env.js";
import { query } from "../db/pool.js";
import { lapsedSql, TODAY_IST } from "./membership.js";
import type { RoleCode } from "./roles.js";

export const SESSION_COOKIE = "gs_session";

export type AuthUser = {
  id: number;
  name: string;
  /** Agents may have no email; they log in with their mobile number. */
  email: string | null;
  phone: string | null;
  role: RoleCode;
  roleName: string;
  /** Agents: "demo" (free trial, limited) or "real". Staff are always "real". */
  accountType: "demo" | "real";
  trialEndsAt: Date | null;
  /** Demo IDs: whether the application fee is paid (their free trial starts then). */
  feePaid: boolean;
  /** Full accounts: the membership term (2 or 3 years) has ended and must be renewed. */
  membershipExpired: boolean;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** Creates a session and returns the raw token (only its hash is stored). */
export const createSession = async (
  userId: number,
  ip: string | undefined,
  userAgent: string | undefined,
  deviceId: string | null = null,
  deviceKind: "mobile" | "desktop" | null = null,
) => {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + env.sessionTtlHours * 3_600_000);
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent, device_id, device_kind) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, hashToken(token), expiresAt, ip ?? null, userAgent?.slice(0, 300) ?? null, deviceId, deviceKind],
  );
  // Housekeeping: drop expired sessions now and then.
  if (Math.random() < 0.05) await query("DELETE FROM sessions WHERE expires_at < now()");
  return { token, expiresAt };
};

/**
 * The active user for a session token, or null if the token is unknown, expired or the user is disabled
 * (including a full account whose membership ended and was not renewed in time, before the hourly check
 * turns it off).
 */
export const findSessionUser = async (token: string): Promise<AuthUser | null> => {
  const { rows } = await query<AuthUser>(
    `UPDATE sessions s SET last_seen_at = now()
       FROM users u JOIN roles r ON r.id = u.role_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id AND u.is_active AND NOT ${lapsedSql("u")}
      RETURNING u.id, u.name, u.email, u.phone, r.code AS role, r.name AS "roleName",
                u.account_type AS "accountType", u.trial_ends_at AS "trialEndsAt",
                u.application_fee_paid_at IS NOT NULL AS "feePaid",
                (u.account_type = 'real' AND u.membership_valid_till IS NOT NULL
                  AND u.membership_valid_till < ${TODAY_IST}) AS "membershipExpired"`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
};

export const deleteSession = async (token: string) => {
  await query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
};

/** Logs a user out on every other device, keeping the session for `token`. */
export const deleteOtherSessions = async (userId: number, token: string) => {
  await query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [userId, hashToken(token)]);
};

export const cookieOptions = (expires?: Date) => ({
  httpOnly: true,
  secure: env.cookieSecure,
  sameSite: "lax" as const,
  path: "/",
  ...(expires ? { expires } : {}),
});
