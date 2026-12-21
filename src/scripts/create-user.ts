/**
 * Adds a staff login.
 * Usage: npm run user:create -- --name "Priya" --email priya@example.com --role telecaller [--phone 98765 43210]
 *        npm run user:create -- --name "Ravi" --phone 9876543210 --role agent [--email ravi@example.com]
 * Roles: admin, mini_admin, telecaller (need --email), agent (needs --phone). A random password is generated and shown once.
 */
import { parseArgs } from "node:util";
import { closePool, query } from "../db/pool.js";
import { generatePassword, hashPassword } from "../lib/password.js";
import { normalizePhone, PHONE_RE } from "../lib/phone.js";
import { isRoleCode, ROLES } from "../lib/roles.js";

const main = async () => {
  const { values } = parseArgs({
    options: {
      name: { type: "string" },
      email: { type: "string" },
      role: { type: "string" },
      phone: { type: "string" },
    },
  });
  const { name, email, role } = values;
  const phone = values.phone ? normalizePhone(values.phone) : undefined;
  if (!name || !role) {
    throw new Error('Usage: npm run user:create -- --name "Name" --email someone@example.com --role telecaller');
  }
  if (!isRoleCode(role)) {
    throw new Error(`Unknown role "${role}". Use one of: ${ROLES.map((r) => r.code).join(", ")}`);
  }
  // Agents log in with their mobile number (at /agent); office staff with their email (at /admin).
  if (role === "agent" && !phone) throw new Error("Agents need --phone (they log in with their mobile number).");
  if (role !== "agent" && !email) throw new Error("Office staff need --email (they log in with it).");
  if (phone && !PHONE_RE.test(phone)) throw new Error(`"${values.phone}" is not a valid 10-digit mobile number.`);

  const { rows: existing } = await query("SELECT 1 FROM users WHERE lower(email) = lower($1) OR phone = $2", [
    email ?? null,
    phone ?? null,
  ]);
  if (existing.length) throw new Error("A user with this email or mobile number already exists.");

  const password = generatePassword();
  await query(
    `INSERT INTO users (name, email, phone, password_hash, role_id)
     VALUES ($1, $2, $3, $4, (SELECT id FROM roles WHERE code = $5))`,
    [name, email?.toLowerCase() ?? null, phone ?? null, await hashPassword(password), role],
  );
  console.log(`Created ${role} ${email ?? phone}\n  password (shown once, give it to them securely): ${password}`);
};

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  .finally(closePool);
