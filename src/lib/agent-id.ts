import type { PoolClient } from "pg";
import { query } from "../db/pool.js";

/** Agent IDs: GSDID0001, GSDID0002, ... Four digits at least; GSDID10000 after GSDID9999. */
export const formatAgentId = (n: number) => `GSDID${String(n).padStart(4, "0")}`;

/**
 * Takes the next agent ID from the database sequence (inside `db`'s transaction when given).
 * A number is never reused, even if the insert that wanted it fails.
 */
export const nextAgentId = async (db?: PoolClient) => {
  const sql = "SELECT nextval('agent_id_seq') AS n";
  const { rows } = db ? await db.query<{ n: number }>(sql) : await query<{ n: number }>(sql);
  return formatAgentId(Number(rows[0]!.n));
};
