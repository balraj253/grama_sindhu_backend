/** Settings the admin can change on the website (the app_settings table). */
import { env } from "../config/env.js";
import { query } from "../db/pool.js";

/** Default login radius for full accounts, in metres (a single agent may have their own). */
export const getDefaultRadius = async (): Promise<number> => {
  const { rows } = await query<{ value: unknown }>("SELECT value FROM app_settings WHERE key = 'geofence_radius_m'");
  const n = Number(rows[0]?.value);
  return Number.isFinite(n) && n > 0 ? n : env.geofenceRadiusM;
};

export const setDefaultRadius = async (metres: number, userId: number) => {
  await query(
    `INSERT INTO app_settings (key, value, updated_by) VALUES ('geofence_radius_m', to_jsonb($1::int), $2)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [metres, userId],
  );
};
