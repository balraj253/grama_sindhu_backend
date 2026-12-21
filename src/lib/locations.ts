import { query } from "../db/pool.js";

/** Do the chosen state, district, taluk and (optional) village belong together? */
export const locationMatches = async (stateCode: number, districtCode: number, talukCode: number, villageCode?: number | null) => {
  const { rows } = await query(
    `SELECT 1
       FROM taluks t
       JOIN districts d ON d.code = t.district_code
      WHERE t.code = $1 AND d.code = $2 AND d.state_code = $3
        AND ($4::int IS NULL OR EXISTS (SELECT 1 FROM villages v WHERE v.code = $4 AND v.taluk_code = t.code))`,
    [talukCode, districtCode, stateCode, villageCode ?? null],
  );
  return rows.length > 0;
};
