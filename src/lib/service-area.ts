import { query } from "../db/pool.js";

/** True when agents serve this state (whole state) or this district. */
export const isServiced = async (stateCode: number, districtCode: number | null): Promise<boolean> => {
  const { rows } = await query(
    `SELECT 1 FROM service_areas
      WHERE is_active AND state_code = $1 AND (district_code IS NULL OR district_code = $2)
      LIMIT 1`,
    [stateCode, districtCode],
  );
  return rows.length > 0;
};

type Named = { code: number; name: string };

export type PincodeInfo = {
  pincode: string;
  found: boolean;
  available: boolean;
  state: Named | null;
  district: Named | null;
  taluk: Named | null;
  /** Villages, towns or post offices under this PIN code (first 20). */
  localities: string[];
};

/** The value that occurs most often (first one wins a tie), ignoring nulls. */
const mostCommon = <T>(values: (T | null)[]): T | null => {
  const tally = new Map<T, number>();
  for (const v of values) if (v !== null) tally.set(v, (tally.get(v) ?? 0) + 1);
  let best: T | null = null;
  let bestCount = 0;
  for (const [v, n] of tally) if (n > bestCount) [best, bestCount] = [v, n];
  return best;
};

/** Looks a PIN code up and checks whether it is in a service area. */
export const lookupPincode = async (pincode: string): Promise<PincodeInfo> => {
  const { rows } = await query<{
    name: string;
    state_code: number;
    state_name: string;
    district_code: number | null;
    district_name: string | null;
    taluk_code: number | null;
    taluk_name: string | null;
  }>(
    `SELECT p.name, p.state_code, s.name AS state_name, p.district_code, d.name AS district_name,
            p.taluk_code, t.name AS taluk_name
       FROM pincode_places p
       JOIN states s ON s.code = p.state_code
       LEFT JOIN districts d ON d.code = p.district_code
       LEFT JOIN taluks t ON t.code = p.taluk_code
      WHERE p.pincode = $1
      ORDER BY p.kind, p.name`,
    [pincode],
  );
  if (rows.length === 0) {
    return { pincode, found: false, available: false, state: null, district: null, taluk: null, localities: [] };
  }

  // A few PIN codes cross a district or taluk border: use the one most of its places are in.
  const stateCode = mostCommon(rows.map((r) => r.state_code))!;
  const inState = rows.filter((r) => r.state_code === stateCode);
  const districtCode = mostCommon(inState.map((r) => r.district_code));
  const inDistrict = inState.filter((r) => r.district_code === districtCode);
  const talukCode = mostCommon(inDistrict.map((r) => r.taluk_code));

  const stateRow = inState[0];
  const districtRow = inDistrict.find((r) => r.district_name);
  const talukRow = inDistrict.find((r) => r.taluk_code === talukCode && r.taluk_name);

  return {
    pincode,
    found: true,
    available: await isServiced(stateCode, districtCode),
    state: { code: stateCode, name: stateRow.state_name },
    district: districtCode && districtRow ? { code: districtCode, name: districtRow.district_name! } : null,
    taluk: talukCode && talukRow ? { code: talukCode, name: talukRow.taluk_name! } : null,
    localities: [...new Set(rows.map((r) => r.name))].slice(0, 20),
  };
};
