/**
 * Rebuilds the location snapshot in data/locations/ from public government data.
 * Run it only when you want fresher data; the import uses the committed snapshot.
 *
 *   npm run data:build-locations
 *
 * Sources
 *  - Local Government Directory (LGD), Government of India: states, districts, sub-districts (taluks),
 *    villages, and PIN codes of villages and towns. Mirrored daily as .7z files at
 *    https://github.com/ramSeraph/opendata/releases/tag/lgd-latest (lgdirectory.gov.in itself needs a captcha).
 *  - India Post "All India Pincode Directory" (data.gov.in), via https://github.com/dropdevrahul/pincodes-india,
 *    used only for PIN codes that LGD does not list.
 *
 * Needs a `tar` that can open .7z: built into Windows 10+; on Linux/macOS install bsdtar (libarchive).
 */
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGzip } from "node:zlib";
import { parse } from "csv-parse";

const LGD_LISTING = "https://github.com/ramSeraph/opendata/releases/download/lgd-latest/listing_files.csv";
const INDIA_POST_CSV = "https://raw.githubusercontent.com/dropdevrahul/pincodes-india/main/pincode.csv";
const OUT_DIR = path.resolve(process.cwd(), "data", "locations");
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "bsdtar";

const PIN_RE = /^[1-9][0-9]{5}$/;
const clean = (s: string | undefined) => (s ?? "").replace(/[\t\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
const norm = (s: string) => clean(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const isTestOffice = (name: string) => /^test\b/i.test(name);
const toInt = (s: string | undefined) => {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dateOf = (stamp: string) => {
  const m = /^(\d{2})([A-Za-z]{3})(\d{4})$/.exec(stamp);
  return m ? Date.UTC(Number(m[3]), MONTHS.indexOf(m[2]), Number(m[1])) : 0;
};

const download = async (url: string, file: string) => {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(file));
};

/** Streams the rows of a CSV file as objects keyed by header (BOM removed). */
const rows = (file: string) =>
  createReadStream(file).pipe(parse({ columns: true, bom: true, skip_empty_lines: true, relax_column_count: true, trim: true })) as AsyncIterable<
    Record<string, string>
  >;

/** Writes rows to a gzipped, tab-separated file with a header line. */
const writeTsv = async (name: string, header: string[], data: (string | number | null)[][]) => {
  const lines = [header.join("\t"), ...data.map((r) => r.map((v) => (v === null ? "" : String(v))).join("\t"))];
  await pipeline(Readable.from([lines.join("\n") + "\n"]), createGzip({ level: 9 }), createWriteStream(path.join(OUT_DIR, name)));
  console.log(`wrote ${name}: ${data.length.toLocaleString("en-IN")} rows`);
};

const main = async () => {
  const work = await mkdtemp(path.join(tmpdir(), "gs-locations-"));
  try {
    // 1. Find the newest LGD dump of each file we need.
    const listing = await (await fetch(LGD_LISTING)).text();
    const latest = new Map<string, { stamp: string; url: string }>();
    for (const line of listing.split("\n").slice(1)) {
      const [name, , url] = line.trim().split(",");
      const m = /^([a-z_]+)\.(\d{2}[A-Za-z]{3}\d{4})\.csv\.7z$/.exec(name ?? "");
      if (!m || !url) continue;
      const prev = latest.get(m[1]);
      if (!prev || dateOf(m[2]) > dateOf(prev.stamp)) latest.set(m[1], { stamp: m[2], url });
    }
    const needed = ["states", "districts", "subdistricts", "villages", "pincode_villages", "pincode_urban"];
    const files: Record<string, string> = {};
    for (const base of needed) {
      const entry = latest.get(base);
      if (!entry) throw new Error(`No LGD file found for "${base}" in ${LGD_LISTING}`);
      const archive = path.join(work, `${base}.7z`);
      console.log(`downloading ${base} (${entry.stamp})`);
      await download(entry.url, archive);
      await promisify(execFile)(TAR, ["-xf", archive, "-C", work]);
      const csv = (await readdir(work)).find((f) => f.startsWith(`${base}.`) && f.endsWith(".csv"));
      if (!csv) throw new Error(`Could not extract ${archive}`);
      files[base] = path.join(work, csv);
    }
    console.log("downloading India Post directory");
    files.indiaPost = path.join(work, "india_post.csv");
    await download(INDIA_POST_CSV, files.indiaPost);

    // 2. Read and check the hierarchy.
    const states: [number, string][] = [];
    for await (const r of rows(files.states)) {
      const code = toInt(r["State Code"]);
      if (code) states.push([code, clean(r["State Name (In English)"])]);
    }
    const stateCodes = new Set(states.map((s) => s[0]));

    const districts: [number, number, string][] = [];
    for await (const r of rows(files.districts)) {
      const code = toInt(r["District Code"]);
      const state = toInt(r["State Code"]);
      if (code && state && stateCodes.has(state)) districts.push([code, state, clean(r["District Name(In English)"])]);
    }
    const districtState = new Map(districts.map((d) => [d[0], d[1]]));

    const taluks: [number, number, string][] = [];
    for await (const r of rows(files.subdistricts)) {
      const code = toInt(r["Sub-district Code"]);
      const district = toInt(r["District Code"]);
      if (code && district && districtState.has(district)) taluks.push([code, district, clean(r["Sub-district Name"])]);
    }
    const talukDistrict = new Map(taluks.map((t) => [t[0], t[1]]));

    const villages: [number, number, string][] = [];
    for await (const r of rows(files.villages)) {
      const code = toInt(r["Village Code"]);
      const taluk = toInt(r["Sub-District Code"]);
      const name = clean(r["Village Name (In English)"]);
      if (code && taluk && name && talukDistrict.has(taluk)) villages.push([code, taluk, name]);
    }
    const villageTaluk = new Map(villages.map((v) => [v[0], v[1]]));

    // 3. PIN codes: villages and towns from LGD, then India Post for PIN codes LGD lacks.
    const places: (string | number | null)[][] = [];
    const seen = new Set<string>();
    const add = (row: (string | number | null)[]) => {
      const key = row.slice(0, 3).join("|");
      if (!seen.has(key)) {
        seen.add(key);
        places.push(row);
      }
    };
    for await (const r of rows(files.pincode_villages)) {
      const pin = clean(r["Pincode"]);
      const village = toInt(r["Village Code"]);
      const taluk = village ? villageTaluk.get(village) : undefined;
      if (!PIN_RE.test(pin) || !village || !taluk) continue;
      const district = talukDistrict.get(taluk)!;
      add([pin, "village", clean(r["Village Name"]), districtState.get(district)!, district, taluk, village]);
    }
    for await (const r of rows(files.pincode_urban)) {
      const pin = clean(r["Pincode"]);
      const state = toInt(r["State Code"]);
      if (PIN_RE.test(pin) && state && stateCodes.has(state)) add([pin, "town", clean(r["Localbody Name"]), state, null, null, null]);
    }
    const lgdPins = new Set(places.map((p) => p[0] as string));

    const stateByName = new Map(states.map(([code, name]) => [norm(name), code]));
    const districtByName = new Map(districts.map(([code, state, name]) => [`${state}|${norm(name)}`, code]));
    let postOffices = 0;
    for await (const r of rows(files.indiaPost)) {
      const pin = clean(r["Pincode"]);
      if (!PIN_RE.test(pin) || lgdPins.has(pin)) continue;
      const state = stateByName.get(norm(r["StateName"] ?? ""));
      if (!state) continue;
      const district = districtByName.get(`${state}|${norm(r["District"] ?? "")}`) ?? null;
      const name = clean(r["OfficeName"]).replace(/\s+(B\.?O|S\.?O|H\.?O|G\.?P\.?O)\.?$/i, "");
      if (isTestOffice(name)) continue; // India Post's dummy entries, such as PIN 999999
      const before = places.length;
      add([pin, "post_office", name, state, district, null, null]);
      postOffices += places.length - before;
    }

    // 4. Write the snapshot.
    await mkdir(OUT_DIR, { recursive: true });
    await writeTsv("states.tsv.gz", ["code", "name"], states);
    await writeTsv("districts.tsv.gz", ["code", "state_code", "name"], districts);
    await writeTsv("taluks.tsv.gz", ["code", "district_code", "name"], taluks);
    await writeTsv("villages.tsv.gz", ["code", "taluk_code", "name"], villages);
    await writeTsv(
      "pincode_places.tsv.gz",
      ["pincode", "kind", "name", "state_code", "district_code", "taluk_code", "village_code"],
      places,
    );
    const stamps = needed.map((b) => `${b} ${latest.get(b)!.stamp}`).join(", ");
    await writeFile(
      path.join(OUT_DIR, "SOURCE.md"),
      `# Location data snapshot

Built ${new Date().toISOString().slice(0, 10)} by \`npm run data:build-locations\`.

| | Rows |
|---|---|
| States and union territories | ${states.length.toLocaleString("en-IN")} |
| Districts | ${districts.length.toLocaleString("en-IN")} |
| Taluks (sub-districts) | ${taluks.length.toLocaleString("en-IN")} |
| Villages | ${villages.length.toLocaleString("en-IN")} |
| PIN code places | ${places.length.toLocaleString("en-IN")} (${postOffices.toLocaleString("en-IN")} India Post offices for PIN codes LGD lacks) |

## Sources

- **Local Government Directory (LGD)**, Ministry of Panchayati Raj, Government of India
  (https://lgdirectory.gov.in), via the daily mirror https://github.com/ramSeraph/opendata/releases/tag/lgd-latest.
  Files used: ${stamps}.
- **All India Pincode Directory**, Department of Posts (https://data.gov.in), via
  https://github.com/dropdevrahul/pincodes-india. Used only for PIN codes that LGD does not list.

Both are Government of India open data, published under the Government Open Data License – India (GODL).
`,
    );
    console.log("done");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
