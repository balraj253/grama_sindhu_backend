import { query } from "../db/pool.js";

/**
 * Membership of full accounts (2 or 3 years, or permanent). `membership_valid_till` is the last valid day.
 * After it, the agent has GRACE_DAYS more days to renew (services are locked, but they can log in and pay).
 * If they do not, the account is deactivated until the office reactivates it, which gives GRACE_DAYS new days.
 *
 * Demo IDs work the same way: when the free trial ends they have GRACE_DAYS (counted from the moment the
 * trial ended) to upgrade. If they do not, the demo ID is deactivated until the office reactivates it, which
 * gives GRACE_DAYS new days from then.
 */

/** Today's date in India, used for membership dates. */
export const TODAY_IST = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

export const GRACE_DAYS = 2;

/** SQL: the last day to renew before the account is deactivated (null for permanent memberships). */
export const lastRenewDaySql = (u = "u") =>
  `greatest(${u}.membership_valid_till + ${GRACE_DAYS}, coalesce(${u}.membership_grace_until, ${u}.membership_valid_till + ${GRACE_DAYS}))`;

/** SQL: when a demo ID that has not upgraded is deactivated (null while the fee is unpaid, i.e. no trial yet). */
export const upgradeDeadlineSql = (u = "u") =>
  `greatest(${u}.trial_ends_at + interval '${GRACE_DAYS} days', coalesce(${u}.trial_grace_until, ${u}.trial_ends_at + interval '${GRACE_DAYS} days'))`;

/** SQL: a full account whose membership ended and whose days to renew are over. */
export const membershipLapsedSql = (u = "u") =>
  `(${u}.account_type = 'real' AND ${u}.membership_valid_till IS NOT NULL AND ${lastRenewDaySql(u)} < ${TODAY_IST})`;

/** SQL: a demo ID whose trial ended and whose days to upgrade are over. */
export const demoLapsedSql = (u = "u") =>
  `(${u}.account_type = 'demo' AND ${u}.trial_ends_at IS NOT NULL AND ${upgradeDeadlineSql(u)} <= now())`;

/** SQL: either of the above, i.e. the account must be deactivated. */
export const lapsedSql = (u = "u") => `(${membershipLapsedSql(u)} OR ${demoLapsedSql(u)})`;

export type LapseReason = "membership_expired" | "trial_expired";

/** Deactivates every lapsed account (or only `userId`) and logs it out. Returns the accounts deactivated. */
export const deactivateLapsed = async (userId?: number) => {
  const { rows } = await query<{ id: number; reason: LapseReason }>(
    `UPDATE users u SET is_active = false, deactivated_at = now(), updated_at = now(),
            deactivated_reason = CASE WHEN u.account_type = 'demo' THEN 'trial_expired' ELSE 'membership_expired' END
      WHERE u.is_active AND ${lapsedSql("u")} ${userId === undefined ? "" : "AND u.id = $1"}
      RETURNING u.id, u.deactivated_reason AS reason`,
    userId === undefined ? [] : [userId],
  );
  if (rows.length) await query("DELETE FROM sessions WHERE user_id = ANY($1::int[])", [rows.map((r) => r.id)]);
  return rows;
};

/** Checks for lapsed accounts now and every hour, so the Users page shows them as inactive. */
export const startLapseSweep = () => {
  const run = () =>
    deactivateLapsed()
      .then((rows) => {
        const demo = rows.filter((r) => r.reason === "trial_expired").length;
        if (rows.length - demo) console.log(`Deactivated ${rows.length - demo} account(s): membership not renewed in time.`);
        if (demo) console.log(`Deactivated ${demo} demo ID(s): not upgraded within ${GRACE_DAYS} days of the trial.`);
      })
      .catch((err: unknown) => console.error("Membership check failed:", err));
  void run();
  setInterval(run, 60 * 60_000).unref();
};
