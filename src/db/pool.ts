import pg from "pg";
import { requireDatabaseUrl, requireDbSchema } from "../config/env.js";

// Return BIGINT/COUNT(*) as JS numbers (ids and counts here stay far below 2^53).
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));

let pool: pg.Pool | undefined;

/**
 * Shared connection pool, created on first use. Every connection works in the app's own schema
 * (DB_SCHEMA, default gs_prod) and only there, so nothing is read from or created in `public`.
 */
export const getPool = (): pg.Pool => {
  if (!pool) {
    pool = new pg.Pool({ connectionString: requireDatabaseUrl(), max: 10, options: `-c search_path=${requireDbSchema()}` });
    pool.on("error", (err) => console.error("Postgres pool error:", err));
  }
  return pool;
};

export const query = <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []) =>
  getPool().query<R>(text, params);

/** Runs `fn` inside a transaction; rolls back if it throws. */
export const withTransaction = async <T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

export const closePool = async () => {
  await pool?.end();
  pool = undefined;
};
