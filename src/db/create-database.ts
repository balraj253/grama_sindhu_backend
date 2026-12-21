/**
 * One-time local setup: creates the `grama_sindhu` database and a login role for the app, then
 * writes DATABASE_URL into .env. Needs DATABASE_ADMIN_URL (a superuser connection, e.g. the
 * `postgres` user) in .env; you can delete that line afterwards.
 *
 *   npm run db:create
 */
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const APP_DB = "grama_sindhu";
const APP_ROLE = "grama_sindhu";
const ENV_FILE = path.resolve(process.cwd(), ".env");

const setEnvValue = (text: string, key: string, value: string) => {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(text) ? text.replace(re, line) : `${text.replace(/\s*$/, "")}\n${line}\n`;
};

const main = async () => {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    throw new Error(
      "Add DATABASE_ADMIN_URL to .env, e.g. DATABASE_ADMIN_URL=postgres://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/postgres",
    );
  }
  if (process.env.DATABASE_URL) {
    console.log("DATABASE_URL is already set in .env; nothing to do.");
    return;
  }

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    const password = randomBytes(24).toString("base64url");
    const roleExists = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_ROLE])).rowCount;
    await admin.query(
      `${roleExists ? "ALTER" : "CREATE"} ROLE ${APP_ROLE} WITH LOGIN PASSWORD ${admin.escapeLiteral(password)}`,
    );
    console.log(`${roleExists ? "updated" : "created"} role ${APP_ROLE}`);

    const dbExists = (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [APP_DB])).rowCount;
    if (!dbExists) {
      await admin.query(`CREATE DATABASE ${APP_DB} OWNER ${APP_ROLE} ENCODING 'UTF8' TEMPLATE template0`);
      console.log(`created database ${APP_DB}`);
    } else {
      console.log(`database ${APP_DB} already exists`);
    }

    const { host, port } = new URL(adminUrl);
    const url = `postgres://${APP_ROLE}:${password}@${host.split(":")[0] || "localhost"}:${port || 5432}/${APP_DB}`;
    const env = await readFile(ENV_FILE, "utf8").catch(() => "");
    await writeFile(ENV_FILE, setEnvValue(env, "DATABASE_URL", url));
    console.log("wrote DATABASE_URL to .env (you can now remove DATABASE_ADMIN_URL from .env)");
  } finally {
    await admin.end();
  }
};

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
