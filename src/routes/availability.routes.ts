import { Router } from "express";
import { z } from "zod";
import { lookupPincode } from "../lib/service-area.js";
import { parse } from "../lib/validate.js";
import { lookupLimiter } from "../middleware/rate-limit.js";

/** GET /api/availability/:pincode: is an agent available for this PIN code? */
export const availabilityRouter = Router();

availabilityRouter.get("/:pincode", lookupLimiter, async (req, res) => {
  const { pincode } = parse(
    z.object({ pincode: z.string().regex(/^[1-9][0-9]{5}$/, "Enter a valid 6-digit PIN code.") }),
    req.params,
  );
  res.set("Cache-Control", "public, max-age=600");
  res.json(await lookupPincode(pincode));
});
