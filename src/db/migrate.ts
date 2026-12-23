/**
 * Applies the SQL files in /migrations that have not run yet, in name order.
 * Usage: npm run db:migrate
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { requireDbSchema } from "../config/env.js";
import { closePool, withTransaction, query } from "./pool.js";
import { ensureAppSchema } from "./schema.js";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "migrations");

const main = async () => {
  const moved = await ensureAppSchema();
  if (moved.length) console.log(`moved ${moved.length} table(s)/sequence(s) from public to ${requireDbSchema()}: ${moved.join(", ")}`);

  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = new Set((await query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });
    console.log(`applied ${file}`);
    count++;
  }
  console.log(count ? `${count} migration(s) applied.` : "Database is up to date.");
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closePool);
