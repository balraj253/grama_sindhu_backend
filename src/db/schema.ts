import { requireDbSchema } from "../config/env.js";
import { withTransaction } from "./pool.js";

const KEYWORD: Record<string, string> = { r: "TABLE", p: "TABLE", v: "VIEW", m: "MATERIALIZED VIEW", S: "SEQUENCE" };

/**
 * Creates the app's schema (DB_SCHEMA, default gs_prod) and moves everything the app's database login owns
 * in `public` (tables with their rows, indexes and constraints, views and sequences) into it. All in one
 * transaction: either everything moves or nothing does. Runs at the start of every `npm run db:migrate`;
 * once the move is done there is nothing left in `public` and it does nothing.
 */
export const ensureAppSchema = (): Promise<string[]> => {
  const schema = requireDbSchema();
  return withTransaction(async (client) => {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    // Sequences that belong to a table column (serial/identity) move with their table, so skip them here.
    const { rows } = await client.query<{ name: string; kind: string }>(
      `SELECT c.relname AS name, c.relkind AS kind
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
          AND pg_get_userbyid(c.relowner) = current_user
          AND NOT (c.relkind = 'r' AND c.relispartition)
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                           WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i'))
        ORDER BY c.relkind = 'S', c.relname`,
    );
    if (!rows.length) return [];

    const clash = await client.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2::text[])`,
      [schema, rows.map((r) => r.name)],
    );
    if (clash.rowCount) {
      throw new Error(
        `Cannot move to schema ${schema}: ${clash.rows.map((r) => r.name).join(", ")} exist(s) in both public and ${schema}. Nothing was moved.`,
      );
    }
    for (const r of rows) {
      await client.query(`ALTER ${KEYWORD[r.kind]} public.${client.escapeIdentifier(r.name)} SET SCHEMA ${schema}`);
    }
    return rows.map((r) => r.name);
  });
};
