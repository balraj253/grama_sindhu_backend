/**
 * Loads the location snapshot (data/locations/*.tsv.gz) into Postgres. Safe to run again:
 * states, districts, taluks and villages are updated in place (enquiries keep their links),
 * and the PIN code table is replaced.
 *
 *   npm run db:import-locations
 */
import { createReadStream } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import type pg from "pg";
import { closePool, withTransaction } from "../db/pool.js";

const DIR = path.resolve(process.cwd(), "data", "locations");
const BATCH = 5000;

/** Yields batches of rows (arrays of column values) from a gzipped TSV with a header line. */
async function* batches(file: string) {
  const lines = createInterface({ input: createReadStream(path.join(DIR, file)).pipe(createGunzip()), crlfDelay: Infinity });
  let header = true;
  let batch: string[][] = [];
  for await (const line of lines) {
    if (header) {
      header = false;
      continue;
    }
    if (!line) continue;
    batch.push(line.split("\t"));
    if (batch.length === BATCH) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

/** Column i of every row, with "" turned into null. */
const column = (rows: string[][], i: number) => rows.map((r) => (r[i] === "" || r[i] === undefined ? null : r[i]));

const load = async (client: pg.PoolClient, file: string, sql: string, columns: number) => {
  let count = 0;
  for await (const rows of batches(file)) {
    await client.query(sql, Array.from({ length: columns }, (_, i) => column(rows, i)));
    count += rows.length;
  }
  console.log(`${file}: ${count.toLocaleString("en-IN")} rows`);
};

const main = async () => {
  const started = Date.now();
  await withTransaction(async (client) => {
    await load(
      client,
      "states.tsv.gz",
      `INSERT INTO states (code, name) SELECT * FROM unnest($1::int[], $2::text[])
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name`,
      2,
    );
    await load(
      client,
      "districts.tsv.gz",
      `INSERT INTO districts (code, state_code, name) SELECT * FROM unnest($1::int[], $2::int[], $3::text[])
       ON CONFLICT (code) DO UPDATE SET state_code = EXCLUDED.state_code, name = EXCLUDED.name`,
      3,
    );
    await load(
      client,
      "taluks.tsv.gz",
      `INSERT INTO taluks (code, district_code, name) SELECT * FROM unnest($1::int[], $2::int[], $3::text[])
       ON CONFLICT (code) DO UPDATE SET district_code = EXCLUDED.district_code, name = EXCLUDED.name`,
      3,
    );
    await load(
      client,
      "villages.tsv.gz",
      `INSERT INTO villages (code, taluk_code, name) SELECT * FROM unnest($1::int[], $2::int[], $3::text[])
       ON CONFLICT (code) DO UPDATE SET taluk_code = EXCLUDED.taluk_code, name = EXCLUDED.name`,
      3,
    );
    await client.query("TRUNCATE pincode_places");
    await load(
      client,
      "pincode_places.tsv.gz",
      `INSERT INTO pincode_places (pincode, kind, name, state_code, district_code, taluk_code, village_code)
       SELECT * FROM unnest($1::char(6)[], $2::text[], $3::text[], $4::int[], $5::int[], $6::int[], $7::int[])`,
      7,
    );
    // India Post lists dummy "TEST OFFICE" entries (such as PIN 999999); they are not real places.
    // Older snapshots still contain them, so remove them here too.
    await client.query(`DELETE FROM pincode_places WHERE kind = 'post_office' AND name ~* '^test\\M'`);
  });
  console.log(`Locations imported in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closePool);
