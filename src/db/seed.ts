/**
 * Seeds the data the app needs to run. Safe to run again.
 *  - roles: admin, mini_admin, telecaller
 *  - service areas: the states in SERVICE_STATES (default: Karnataka), once locations are imported
 *  - the first admin login, from ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME in .env
 * Usage: npm run db:seed
 */
import { generatePassword, hashPassword } from "../lib/password.js";
import { ROLES } from "../lib/roles.js";
import { closePool, query } from "./pool.js";

const main = async () => {
  for (const role of ROLES) {
    await query(
      `INSERT INTO roles (id, code, name, description) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, description = EXCLUDED.description`,
      [role.id, role.code, role.name, role.description],
    );
  }
  console.log(`roles: ${ROLES.map((r) => r.code).join(", ")}`);

  const serviceStates = (process.env.SERVICE_STATES ?? "Karnataka").split(",").map((s) => s.trim()).filter(Boolean);
  for (const name of serviceStates) {
    const { rowCount } = await query(
      `INSERT INTO service_areas (state_code)
       SELECT code FROM states WHERE lower(name) = lower($1)
       ON CONFLICT DO NOTHING`,
      [name],
    );
    const { rows } = await query("SELECT 1 FROM states WHERE lower(name) = lower($1)", [name]);
    console.log(
      rows.length
        ? `service area: ${name}${rowCount ? " (added)" : " (already set)"}`
        : `service area: ${name} skipped, import locations first (npm run db:import-locations)`,
    );
  }

  const email = process.env.ADMIN_EMAIL?.trim();
  if (!email) {
    console.log("admin: ADMIN_EMAIL not set in .env, skipped");
    return;
  }
  const { rows: existing } = await query("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
  if (existing.length) {
    console.log(`admin: ${email} already exists (password unchanged)`);
    return;
  }
  const password = process.env.ADMIN_PASSWORD || generatePassword();
  await query(
    `INSERT INTO users (name, email, password_hash, role_id) VALUES ($1, $2, $3, (SELECT id FROM roles WHERE code = 'admin'))`,
    [process.env.ADMIN_NAME?.trim() || "Admin", email, await hashPassword(password)],
  );
  console.log(
    process.env.ADMIN_PASSWORD
      ? `admin: created ${email} with the password from ADMIN_PASSWORD in .env`
      : `admin: created ${email}\n  password (shown once, save it now): ${password}`,
  );
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closePool);
