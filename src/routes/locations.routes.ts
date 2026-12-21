import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { parse } from "../lib/validate.js";
import { lookupLimiter } from "../middleware/rate-limit.js";

/** Dropdown data: State > District > Taluk > Village. Reference data changes rarely, so responses are cached. */
export const locationsRouter = Router();

locationsRouter.use(lookupLimiter, (_req, res, next) => {
  res.set("Cache-Control", "public, max-age=3600");
  next();
});

const code = z.coerce.number().int().positive();

locationsRouter.get("/states", async (_req, res) => {
  const { rows } = await query("SELECT code, name FROM states ORDER BY name");
  res.json({ items: rows });
});

locationsRouter.get("/districts", async (req, res) => {
  const { state } = parse(z.object({ state: code }), req.query);
  const { rows } = await query("SELECT code, name FROM districts WHERE state_code = $1 ORDER BY name", [state]);
  res.json({ items: rows });
});

locationsRouter.get("/taluks", async (req, res) => {
  const { district } = parse(z.object({ district: code }), req.query);
  const { rows } = await query("SELECT code, name FROM taluks WHERE district_code = $1 ORDER BY name", [district]);
  res.json({ items: rows });
});

locationsRouter.get("/villages", async (req, res) => {
  const { taluk } = parse(z.object({ taluk: code }), req.query);
  const { rows } = await query("SELECT code, name FROM villages WHERE taluk_code = $1 ORDER BY name", [taluk]);
  res.json({ items: rows });
});
